// Routine blocked status + report_routine_issue bridge channel: cursor protection, notifyLimit isolation, and streak alerts.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import type { ActiveRoutineRun } from "../src/gooko/helpers.ts";
import { gookoHome } from "../src/home.ts";
import { mainOf } from "../src/people.ts";
import { RoutineScheduler, validateScheduleInput } from "../src/routines/scheduler.ts";
import { classifyRunningToolActivity, describeToolStep } from "../src/shared/tool-step.ts";
import { Store } from "../src/store.ts";

function makeTempStore() {
  const root = mkdtempSync(join(tmpdir(), "gooko-routine-issue-"));
  const home = gookoHome({ GOOKO_HOME: root });
  const store = new Store(join(home.root, "app.sqlite"));
  const owner = store.accounts.owner();
  return {
    root,
    home,
    store,
    owner,
    cleanup: () => {
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("report_routine_issue records active.blocked without consuming notifyLimit or sending push", async () => {
  const { root, home, store, owner, cleanup } = makeTempStore();
  try {
    const schedule = validateScheduleInput({
      id: "check-api",
      userId: owner.id,
      name: "Check API",
      kind: "cron",
      cronExpr: "0 9 * * *",
      prompt: "Check upstream API.",
      delivery: "findings",
      notifyLimit: 1,
    });
    store.upsertSchedule(schedule);
    const runConvId = "run-check-api-1";
    store.upsertConversation({
      id: runConvId,
      kind: "run",
      cwd: root,
      title: schedule.name,
      userId: owner.id,
      ownerConversation: mainOf(owner.id),
      origin: "gooko",
      status: "ready",
    });

    const active: ActiveRoutineRun = { schedule: store.getSchedule(schedule.id)!, notified: false, deadline: Date.now() + 600_000 };
    const activeRuns = new Map<string, ActiveRoutineRun>([[runConvId, active]]);
    const notes: unknown[] = [];
    const pushes: unknown[] = [];

    const ctx = {
      home,
      store,
      activeRuns,
      noteTo: (...args: unknown[]) => notes.push(args),
      push: { notify: async (msg: unknown) => pushes.push(msg) },
      host: { listChanged: () => undefined },
      routineTargetConversation: () => mainOf(owner.id),
    } as never;

    const reply = (await handleGookoDialog(ctx, store.conversation(runConvId)!, "report_routine_issue", {
      category: "auth",
      summary: "GitHub token expired",
      evidence: "HTTP 401 Bad credentials",
      retryable: false,
    })) as Record<string, unknown>;

    assert.equal(reply.recorded, true);
    assert.equal(reply.status, "blocked");
    assert.equal(reply.category, "auth");
    assert.equal(reply.retryable, false);
    assert.equal(reply.cursorCommitted, false);
    assert.equal(active.notified, false);
    assert.deepEqual(active.blocked, {
      category: "auth",
      summary: "GitHub token expired",
      evidence: "HTTP 401 Bad credentials",
      retryable: false,
    });
    assert.equal(notes.length, 0);
    assert.equal(pushes.length, 0);
    assert.equal(store.countScheduleNotified(schedule.id, 0), 0);

    // A run that has already ended is not marked
    activeRuns.delete(runConvId);
    const late = (await handleGookoDialog(ctx, store.conversation(runConvId)!, "report_routine_issue", {
      category: "env",
      summary: "too late",
    })) as Record<string, unknown>;
    assert.equal(late.recorded, false);
    assert.equal(active.blocked?.summary, "GitHub token expired");

    // Rejects invalid category
    await assert.rejects(
      () =>
        handleGookoDialog(ctx, store.conversation(runConvId)!, "report_routine_issue", {
          category: "invalid",
          summary: "bad",
        }),
      /category must be one of/,
    );
  } finally {
    cleanup();
  }
});

test("RoutineScheduler discards cursor.next, skips conversation delivery, and deduplicates streak alerts on blocked runs", async () => {
  const { root, store, owner, cleanup } = makeTempStore();
  try {
    const routineFolder = join(root, "routine-state");
    const cursorPath = join(routineFolder, "cursor");
    const cursorNextPath = join(routineFolder, "cursor.next");

    const now = Date.now();
    const base = validateScheduleInput(
      {
        id: "sync-inbox",
        userId: owner.id,
        name: "Sync inbox",
        kind: "cron",
        cronExpr: "*/5 * * * *",
        prompt: "Check inbox",
        precheckScript: 'echo "new-cursor" > "$GOOKO_CURSOR_NEXT"; echo "item-1"',
        delivery: "conversation",
      },
      now - 600_000,
    );
    store.upsertSchedule({ ...base, nextRunAt: now - 1_000 });

    const delivered: unknown[] = [];
    const streakAlerts: string[] = [];
    let nextStatus: "blocked" | "ok" | "error" = "blocked";
    let nextRetryable: boolean | undefined;

    const scheduler = new RoutineScheduler(store, {
      precheckEnv: async () => {
        const fs = await import("node:fs");
        fs.mkdirSync(routineFolder, { recursive: true });
        if (!existsSync(cursorPath)) writeFileSync(cursorPath, "old-cursor");
        return {
          cwd: root,
          env: {
            ...process.env,
            GOOKO_ROUTINE_DIR: routineFolder,
            GOOKO_CURSOR: cursorPath,
            GOOKO_CURSOR_NEXT: cursorNextPath,
          },
        };
      },
      executeRun: async () => ({
        status: nextStatus,
        summary: nextStatus === "blocked" ? "[auth] OAuth sign-in required" : nextStatus === "error" ? "crashed" : "Processed 1 item",
        result: nextStatus === "blocked" ? "401 Unauthorized" : "Summary report",
        notified: false,
        ...(nextRetryable === undefined ? {} : { retryable: nextRetryable }),
      }),
      deliveryTarget: () => mainOf(owner.id),
      deliver: (_schedule, runId, result) => delivered.push({ runId, result }),
      onFailureStreak: (_schedule, summary, status) => streakAlerts.push(`${status}: ${summary}`),
    });
    const runAgain = async (offset: number) => {
      store.upsertSchedule({ ...store.getSchedule("sync-inbox")!, nextRunAt: now - offset });
      await scheduler.tick(now);
    };

    // 1st scheduled run: blocked (retryable) -> cursor not advanced, no conversation delivery, no alert yet
    await scheduler.tick(now);
    assert.equal(readFileSync(cursorPath, "utf8"), "old-cursor");
    assert.equal(existsSync(cursorNextPath), false);
    assert.equal(delivered.length, 0);
    assert.deepEqual(streakAlerts, []);
    assert.equal(store.getSchedule("sync-inbox")?.lastStatus, "blocked");

    // 2nd scheduled run: blocked again -> one alert, as blocked
    await runAgain(500);
    assert.equal(readFileSync(cursorPath, "utf8"), "old-cursor");
    assert.deepEqual(streakAlerts, ["blocked: [auth] OAuth sign-in required"]);

    // 3rd scheduled run: still blocked -> deduplicated
    await runAgain(400);
    assert.equal(streakAlerts.length, 1);

    // 4th scheduled run: recovers to ok -> cursor advances, report delivered, streak cleared
    nextStatus = "ok";
    await runAgain(300);
    assert.equal(readFileSync(cursorPath, "utf8").trim(), "new-cursor");
    assert.equal(delivered.length, 1);
    assert.equal(store.getSchedule("sync-inbox")?.lastStatus, "ok");
    const runs = store.listScheduleRuns("sync-inbox", 10);
    assert.deepEqual(
      runs.map((r) => r.status),
      ["ok", "blocked", "blocked", "blocked"],
    );

    // Not retryable: the first blocked run already alerts
    nextStatus = "blocked";
    nextRetryable = false;
    await runAgain(200);
    assert.equal(streakAlerts.length, 2);
    assert.equal(streakAlerts[1], "blocked: [auth] OAuth sign-in required");

    // A retryable blocked run, then an error: the error alerts right away
    nextStatus = "ok";
    nextRetryable = undefined;
    await runAgain(150);
    nextStatus = "blocked";
    await runAgain(100);
    assert.equal(streakAlerts.length, 2);
    nextStatus = "error";
    await runAgain(50);
    assert.deepEqual(streakAlerts.slice(2), ["error: crashed"]);
  } finally {
    cleanup();
  }
});

test("a retryable block on a run with no next one (a one-off) is told at once", async () => {
  const { root, store, owner, cleanup } = makeTempStore();
  try {
    const now = Date.now();
    const base = validateScheduleInput({ id: "one-off", userId: owner.id, name: "One-off", kind: "once", runAt: now + 60_000, prompt: "Check once" }, now);
    store.upsertSchedule({ ...base, nextRunAt: now - 1_000 });
    const streakAlerts: string[] = [];
    const scheduler = new RoutineScheduler(store, {
      precheckEnv: async () => ({ cwd: root, env: { ...process.env } }),
      executeRun: async () => ({ status: "blocked", summary: "[upstream] API is down", notified: false }),
      onFailureStreak: (_schedule, summary, status) => streakAlerts.push(`${status}: ${summary}`),
    });
    await scheduler.tick(now);
    assert.equal(store.getSchedule("one-off")?.lastStatus, "blocked");
    assert.equal(store.getSchedule("one-off")?.enabled, false);
    assert.deepEqual(streakAlerts, ["blocked: [upstream] API is down"]);
  } finally {
    cleanup();
  }
});

test("Desktop tool step helpers recognize report_routine_issue", () => {
  assert.equal(classifyRunningToolActivity("report_routine_issue", { summary: "Missing token" }), "notify");
  const step = describeToolStep("report_routine_issue", { category: "auth", summary: "Missing token" });
  assert.equal(step.verb, "notify");
  assert.equal(step.target, "Missing token");
});
