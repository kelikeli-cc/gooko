import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DAYS, runDays } from "../apps/desktop/src/views/routines/runDays.ts";
import type { ScheduleInfo } from "../src/protocol.ts";
import { BUILTIN_SCHEDULES } from "../src/routines/builtins.ts";
import { routinePrecheckEnv, saveRoutineSchedule } from "../src/routines/run.ts";
import {
  clearRoutineFailureStreak,
  computeNextRun,
  hasEnded,
  nextCronTime,
  parseCron,
  RoutineScheduler,
  refreshBuiltinPrompts,
  runPrecheckScript,
  upcomingRuns,
  validateScheduleInput,
} from "../src/routines/scheduler.ts";
import { allowRoutineSecrets } from "../src/routines/secrets.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

function tempStore() {
  const dir = mkdtempSync(join(tmpdir(), "gooko-schedules-"));
  const store = testStore(join(dir, "app.sqlite"));
  return {
    dir,
    store,
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("parseCron and nextCronTime compute weekday and timezone schedules accurately", () => {
  const parsed = parseCron("0 10 * * 1-5");
  assert.deepEqual([...parsed.minutes], [0]);
  assert.deepEqual([...parsed.hours], [10]);
  assert.deepEqual([...parsed.dows], [1, 2, 3, 4, 5]);

  // Friday 2026-04-17 10:00 Asia/Shanghai (UTC+8) -> next weekday 10:00 is Monday 2026-04-20 10:00 Asia/Shanghai
  const friAt10 = Date.parse("2026-04-17T02:00:00Z");
  const next = nextCronTime("0 10 * * 1-5", "Asia/Shanghai", friAt10);
  assert.equal(next, Date.parse("2026-04-20T02:00:00Z"));

  // Sunday 7 maps to 0
  const sun = parseCron("30 8 * * 7");
  assert.ok(sun.dows.has(0));

  // Step with starting offset: 5/15 -> 5, 20, 35, 50
  assert.deepEqual([...parseCron("5/15 * * * *").minutes], [5, 20, 35, 50]);

  // DST spring-forward day (2026-03-08 America/New_York is 23h): jumping from Sun 00:00 must not skip Mon 00:00
  const nyDstStart = Date.parse("2026-03-08T05:00:00Z"); // Sun 00:00 EST
  const nextMonMidnight = nextCronTime("0 0 * * 1", "America/New_York", nyDstStart);
  assert.equal(nextMonMidnight, Date.parse("2026-03-09T04:00:00Z")); // Mon 00:00 EDT

  // Named weekdays/months and @nicknames supported via croner
  assert.deepEqual([...parseCron("0 10 * * MON-FRI").dows], [1, 2, 3, 4, 5]);
  assert.deepEqual([...parseCron("0 9 1 JAN,JUL *").months], [1, 7]);
  assert.equal(nextCronTime("0 10 * * MON-FRI", "Asia/Shanghai", friAt10), Date.parse("2026-04-20T02:00:00Z"));
  assert.equal(nextCronTime("@daily", "Asia/Shanghai", friAt10), Date.parse("2026-04-17T16:00:00Z"));
  assert.equal(nextCronTime("@weekly", "Asia/Shanghai", friAt10), Date.parse("2026-04-18T16:00:00Z"));

  // Invalid cron expressions fail clearly (including 6-field second-precision expressions)
  assert.throws(() => parseCron("0 10 * *"), zhError(/5 段/));
  assert.throws(() => parseCron("*/5 * * * * *"), zhError(/5 段/));
  assert.throws(() => parseCron("60 10 * * *"), zhError(/超出范围/));
  assert.throws(() => parseCron("/5 * * * *"), zhError(/无效的 Cron/));
  assert.throws(() => parseCron("0- * * * *"), zhError(/无效的 Cron/));
  assert.throws(() => parseCron("-5 * * * *"), zhError(/无效的 Cron/));
  assert.throws(() => parseCron("0x10 * * * *"), zhError(/无效的 Cron/));
  assert.throws(() => nextCronTime("0 10 * * *", "Invalid/Zone"), zhError(/无效的时区/));
});

test("validateScheduleInput validates cron, once, manual, and disabled schedules", () => {
  const now = Date.parse("2026-04-17T01:00:00Z");
  const cron = validateScheduleInput(
    { userId: TEST_USER, name: "Daily Check", kind: "cron", cronExpr: "0 10 * * *", timezone: "Asia/Shanghai", prompt: "Check status" },
    now,
  );
  assert.equal(cron.enabled, true);
  assert.equal(cron.nextRunAt, Date.parse("2026-04-17T02:00:00Z"));

  const disabled = validateScheduleInput({ userId: TEST_USER, name: "Off", enabled: false, kind: "cron", cronExpr: "0 10 * * *", prompt: "Check" }, now);
  assert.equal(disabled.nextRunAt, null);

  const once = validateScheduleInput({ userId: TEST_USER, name: "One Shot", kind: "once", runAt: now + 60_000, prompt: "Run once" }, now);
  assert.equal(once.nextRunAt, now + 60_000);

  assert.throws(
    () => validateScheduleInput({ userId: TEST_USER, name: "Legacy Interval", kind: "interval" as never, prompt: "x" }, now),
    zhError(/不支持的调度类型/),
  );
  assert.throws(() => validateScheduleInput({ userId: TEST_USER, name: "", kind: "cron", cronExpr: "0 10 * * *", prompt: "x" }, now), zhError(/不能为空/));
  assert.throws(
    () => validateScheduleInput({ userId: TEST_USER, name: "Bad Id", id: "../evil", kind: "cron", cronExpr: "0 10 * * *", prompt: "x" }, now),
    zhError(/不合法/),
  );
  assert.throws(() => validateScheduleInput({ userId: TEST_USER, name: "Past Once", kind: "once", runAt: now - 1000, prompt: "x" }, now), zhError(/未来/));
  assert.throws(
    () => validateScheduleInput({ userId: TEST_USER, name: "Feb 31", kind: "cron", cronExpr: "0 0 31 2 *", prompt: "x" }, now),
    zhError(/未来一年/),
  );
  assert.equal(computeNextRun({ enabled: true, kind: "once", runAt: now - 1000, timezone: "Asia/Shanghai" }, now), null);
});

test("runPrecheckScript handles proceed (0), skip (2), and error (non-zero)", async () => {
  const cwd = tmpdir();
  const proceed = await runPrecheckScript("echo ready; exit 0", cwd, process.env);
  assert.equal(proceed.status, "proceed");
  assert.equal(proceed.output, "ready");

  const skip = await runPrecheckScript("echo nothing new; exit 2", cwd, process.env);
  assert.equal(skip.status, "skip");
  assert.equal(skip.output, "nothing new");

  const fail = await runPrecheckScript("echo broken >&2; exit 1", cwd, process.env);
  assert.equal(fail.status, "error");
  assert.equal(fail.output, "broken");
});

test("RoutineScheduler seeds built-ins once, skips via precheck, catches up missed runs once, and disables once schedules", async () => {
  const { dir, store, cleanup } = tempStore();
  try {
    const executed: string[] = [];
    const scheduler = new RoutineScheduler(store, {
      precheckEnv: async () => ({ cwd: dir, env: process.env }),
      executeRun: async (schedule) => {
        executed.push(schedule.id);
        return {
          status: schedule.id === "notify-job" ? "notified" : "ok",
          summary: `ran ${schedule.id}`,
          conversationId: `run-${schedule.id}`,
          notified: schedule.id === "notify-job",
        };
      },
    });

    scheduler.start();
    await scheduler.stop();
    const seeded = store.listSchedules();
    assert.equal(seeded.length, BUILTIN_SCHEDULES.length);
    assert.ok(seeded.every((s) => !s.enabled));

    // Deleting a built-in does not re-seed it on next start.
    assert.equal(store.deleteSchedule(BUILTIN_SCHEDULES[0]!.id), true);
    const scheduler2 = new RoutineScheduler(store, {
      precheckEnv: async () => ({ cwd: dir, env: process.env }),
      executeRun: async (schedule) => {
        executed.push(schedule.id);
        return {
          status: schedule.id === "notify-job" ? "notified" : "ok",
          summary: `ran ${schedule.id}`,
          conversationId: `run-${schedule.id}`,
          notified: schedule.id === "notify-job",
        };
      },
    });
    scheduler2.start();
    assert.equal(store.listSchedules().length, BUILTIN_SCHEDULES.length - 1);

    // Precheck exit 2 skips without calling executeRun.
    const skipSpec = validateScheduleInput({
      userId: TEST_USER,
      id: "skip-job",
      name: "Skip Job",
      kind: "cron",
      cronExpr: "*/15 * * * *",
      prompt: "Never reached",
      precheckScript: "echo no-changes; exit 2",
    });
    store.upsertSchedule(skipSpec);
    const skipRes = await scheduler2.runNow("skip-job");
    assert.equal(skipRes.status, "skipped");
    assert.equal(skipRes.summary, "no-changes");
    assert.equal(executed.length, 0);

    // Due missed once schedule catches up once and auto-disables.
    const past = Date.now() - 10 * 60_000;
    store.upsertSchedule({
      userId: TEST_USER,
      id: "notify-job",
      name: "Notify Job",
      description: "Missed once run",
      enabled: true,
      kind: "once",
      runAt: past,
      timezone: "Asia/Shanghai",
      prompt: "Check and notify",
      delivery: "findings",
      timeoutMinutes: 10,
      nextRunAt: past,
    });
    await scheduler2.tick(Date.now());
    assert.deepEqual(executed, ["notify-job"]);
    const afterOnce = store.getSchedule("notify-job")!;
    assert.equal(afterOnce.enabled, false);
    assert.equal(afterOnce.nextRunAt, null);
    assert.equal(afterOnce.lastStatus, "notified");
    const runs = store.listScheduleRuns("notify-job", 5);
    assert.equal(runs.length, 1);
    assert.equal(runs[0]!.notified, true);
    assert.equal(runs[0]!.status, "notified");

    // Second tick does not re-run it.
    await scheduler2.tick(Date.now());
    assert.deepEqual(executed, ["notify-job"]);

    // A queued schedule disabled before its turn runs is skipped without reviving enabled/nextRunAt.
    const dueNow = Date.now() - 1_000;
    store.upsertSchedule({
      userId: TEST_USER,
      id: "first-due",
      name: "First",
      description: "",
      enabled: true,
      kind: "cron",
      cronExpr: "0 * * * *",
      timezone: "Asia/Shanghai",
      prompt: "first",
      delivery: "findings",
      timeoutMinutes: 10,
      nextRunAt: dueNow - 10,
    });
    store.upsertSchedule({
      userId: TEST_USER,
      id: "second-due",
      name: "Second",
      description: "",
      enabled: true,
      kind: "cron",
      cronExpr: "0 * * * *",
      timezone: "Asia/Shanghai",
      prompt: "second",
      delivery: "findings",
      timeoutMinutes: 10,
      nextRunAt: dueNow,
    });
    const ranOrder: string[] = [];
    const scheduler3 = new RoutineScheduler(store, {
      precheckEnv: async () => ({ cwd: dir, env: process.env }),
      executeRun: async (schedule) => {
        ranOrder.push(schedule.id);
        if (schedule.id === "first-due") {
          store.upsertSchedule({ ...store.getSchedule("second-due")!, enabled: false, nextRunAt: null });
        }
        return { status: "ok", summary: "ok", conversationId: `run-${schedule.id}`, notified: false };
      },
    });
    await scheduler3.tick(Date.now());
    assert.deepEqual(ranOrder, ["first-due"]);
    assert.equal(store.getSchedule("second-due")?.enabled, false);
    assert.equal(store.getSchedule("second-due")?.nextRunAt, null);

    await scheduler3.stop();
    await scheduler2.stop();
  } finally {
    cleanup();
  }
});

test("RoutineScheduler notifies onFailureStreak once per failure streak and resets after recovery or edit", async () => {
  const { dir, store, cleanup } = tempStore();
  try {
    let failMode = true;
    const alerts: { id: string; summary: string }[] = [];
    const scheduler = new RoutineScheduler(store, {
      precheckEnv: async () => ({ cwd: dir, env: process.env }),
      executeRun: async (schedule) => ({
        status: failMode ? "error" : "ok",
        summary: failMode ? "upstream 502" : "all good",
        conversationId: `run-${schedule.id}`,
        notified: false,
      }),
      onFailureStreak: (schedule, summary) => alerts.push({ id: schedule.id, summary }),
    });

    const past = Date.now() - 10_000;
    const schedule = {
      id: "flaky-job",
      userId: TEST_USER,
      name: "Flaky Job",
      description: "",
      enabled: true,
      kind: "cron" as const,
      cronExpr: "*/15 * * * *",
      timezone: "Asia/Shanghai",
      prompt: "check",
      delivery: "findings" as const,
      timeoutMinutes: 10,
      nextRunAt: past,
    };
    store.upsertSchedule(schedule);

    // Manual failure does not alert Main.
    await scheduler.runNow("flaky-job");
    assert.equal(alerts.length, 0);

    // Scheduled failure #1 alerts once; consecutive scheduled failure #2 is suppressed.
    store.upsertSchedule({ ...schedule, nextRunAt: Date.now() - 1_000 });
    await scheduler.tick(Date.now());
    assert.deepEqual(alerts, [{ id: "flaky-job", summary: "upstream 502" }]);

    store.upsertSchedule({ ...schedule, nextRunAt: Date.now() - 1_000 });
    await scheduler.tick(Date.now());
    assert.equal(alerts.length, 1);

    // Recovery resets the streak so a later new failure alerts again.
    failMode = false;
    store.upsertSchedule({ ...schedule, nextRunAt: Date.now() - 1_000 });
    await scheduler.tick(Date.now());
    failMode = true;
    store.upsertSchedule({ ...schedule, nextRunAt: Date.now() - 1_000 });
    await scheduler.tick(Date.now());
    assert.equal(alerts.length, 2);

    // Explicit clearRoutineFailureStreak also resets the streak marker.
    clearRoutineFailureStreak(store, "flaky-job");
    store.upsertSchedule({ ...schedule, nextRunAt: Date.now() - 1_000 });
    await scheduler.tick(Date.now());
    assert.equal(alerts.length, 3);

    await scheduler.stop();
  } finally {
    cleanup();
  }
});

test("routines can be manual, script-only, and say where results go; bad settings are refused", () => {
  const manual = validateScheduleInput({ userId: TEST_USER, name: "On demand", kind: "manual", prompt: "check" });
  assert.equal(manual.nextRunAt, null);
  assert.equal(manual.enabled, true);
  assert.equal(manual.delivery, "findings");
  assert.equal(manual.timeoutMinutes, 10);
  assert.deepEqual(upcomingRuns({ ...manual, createdAt: 0, updatedAt: 0, lastRunAt: null }), []);

  const scriptOnly = validateScheduleInput({ userId: TEST_USER, name: "Backup", kind: "manual", prompt: "", precheckScript: "echo done", delivery: "record" });
  assert.equal(scriptOnly.prompt, "");
  assert.equal(scriptOnly.delivery, "record");

  assert.throws(() => validateScheduleInput({ userId: TEST_USER, name: "Empty", kind: "manual", prompt: "  " }), zhError(/至少要写一个/));
  assert.throws(() => validateScheduleInput({ userId: TEST_USER, name: "X", kind: "manual", prompt: "p", timeoutMinutes: 45 }), zhError(/超时/));
  assert.throws(
    () => validateScheduleInput({ userId: TEST_USER, name: "X", kind: "manual", prompt: "p", delivery: "email" as never }),
    zhError(/结果发送方式/),
  );
  assert.throws(() => validateScheduleInput({ userId: TEST_USER, name: "X", kind: "manual", prompt: "p", secrets: ["PATH"] }), zhError(/保留/));
  assert.deepEqual(validateScheduleInput({ userId: TEST_USER, name: "X", kind: "manual", prompt: "p", secrets: ["API_KEY", "API_KEY"] }).secrets, ["API_KEY"]);
});

test("a routine can set its runs' thinking level, kept in the store; an unknown one is refused", () => {
  const { store, cleanup } = tempStore();
  try {
    const thinking = validateScheduleInput({ userId: TEST_USER, name: "Deep", kind: "manual", prompt: "p", thinking: "high" });
    assert.equal(thinking.thinking, "high");
    assert.equal(validateScheduleInput({ userId: TEST_USER, name: "Follow", kind: "manual", prompt: "p", thinking: "" }).thinking, undefined);
    assert.throws(() => validateScheduleInput({ userId: TEST_USER, name: "X", kind: "manual", prompt: "p", thinking: "huge" }), zhError(/思考深度/));
    store.upsertSchedule(thinking);
    assert.equal(store.getSchedule(thinking.id)?.thinking, "high");
  } finally {
    cleanup();
  }
});

test("a paused routine still lists when it would run once turned on", () => {
  const now = Date.UTC(2026, 10, 30, 0, 0); // Monday 08:00 in Shanghai
  const paused = validateScheduleInput(
    { userId: TEST_USER, name: "Weekday", kind: "cron", cronExpr: "0 10 * * 1-5", timezone: "Asia/Shanghai", enabled: false, prompt: "p" },
    now,
  );
  const upcoming = upcomingRuns({ ...paused, createdAt: 0, updatedAt: 0, lastRunAt: null }, 3, now);
  assert.deepEqual(upcoming, [Date.UTC(2026, 10, 30, 2, 0), Date.UTC(2026, 11, 1, 2, 0), Date.UTC(2026, 11, 2, 2, 0)]);
});

test("a routine that will not run again by itself says so, and one that was only paused does not", () => {
  const now = Date.UTC(2026, 10, 30);
  const day = 24 * 3_600_000;
  const base = { ...validateScheduleInput({ userId: TEST_USER, name: "One", kind: "manual", enabled: false, prompt: "p" }, now), id: "r1" };
  const ended = (over: Partial<ScheduleInfo>) => hasEnded({ ...base, createdAt: 0, updatedAt: 0, lastRunAt: null, ...over }, now);
  assert.equal(ended({}), false);
  assert.equal(ended({ kind: "once", runAt: now - 1 }), true);
  assert.equal(ended({ kind: "once", runAt: now + day }), false, "turned off before its time");
  assert.equal(ended({ kind: "once", runAt: now - 1, lastStatus: "running" }), false);
  assert.equal(ended({ kind: "watch", untilAt: now - 1 }), true);
  assert.equal(ended({ kind: "watch", untilAt: now + day, lastStatus: "notified" }), true);
  assert.equal(ended({ kind: "watch", untilAt: now + day }), false);
  assert.equal(ended({ kind: "watch", untilAt: now - 1, enabled: true }), false);
});

test("a script-only routine runs no model, keeps its output, and posts it when it delivers to a conversation", async () => {
  const { dir, store, cleanup } = tempStore();
  try {
    const delivered: { runId: number; result: string }[] = [];
    const scheduler = new RoutineScheduler(store, {
      precheckEnv: async () => ({ cwd: dir, env: process.env }),
      executeRun: async () => {
        throw new Error("no model for a script-only routine");
      },
      deliveryTarget: () => "main",
      deliver: (_schedule, runId, result) => delivered.push({ runId, result }),
    });
    store.upsertSchedule(
      validateScheduleInput({
        userId: TEST_USER,
        id: "sync",
        name: "Sync",
        kind: "manual",
        prompt: "",
        precheckScript: "echo synced 3 files",
        delivery: "conversation",
      }),
    );
    const res = await scheduler.runNow("sync");
    assert.equal(res.status, "ok");
    assert.equal(store.getScheduleRun(res.runId)?.result, "synced 3 files");
    assert.deepEqual(delivered, [{ runId: res.runId, result: "synced 3 files" }]);
    await scheduler.stop();
  } finally {
    cleanup();
  }
});

test("a run gets its precheck output and slot, reports its conversation early, and its result is queued as it finishes", async () => {
  const { dir, store, cleanup } = tempStore();
  try {
    const seen: { precheckOutput?: string; manual: boolean }[] = [];
    const delivered: number[] = [];
    const scheduler = new RoutineScheduler(store, {
      precheckEnv: async () => ({
        cwd: dir,
        env: { ...process.env, API_KEY: "sk-fake-123456" },
        redact: (text) => text.replaceAll("sk-fake-123456", "[API_KEY]"),
      }),
      executeRun: async (_schedule, run) => {
        seen.push({ precheckOutput: run.precheckOutput, manual: run.manual });
        run.onConversation("run-abc");
        assert.equal(store.getScheduleRun(run.runId)?.conversationId, "run-abc");
        return { status: "ok", summary: "short", result: "## Full report", conversationId: "run-abc", notified: false };
      },
      deliveryTarget: () => "main",
      deliver: (_schedule, runId) => {
        assert.deepEqual(store.pendingScheduleRunTargets(), ["main"], "queued with the finished run, before the owner hears of it");
        delivered.push(runId);
      },
    });
    store.upsertSchedule(
      validateScheduleInput({
        userId: TEST_USER,
        id: "report",
        name: "Report",
        kind: "manual",
        prompt: "write it",
        precheckScript: 'echo "2 new PRs (key $API_KEY)"',
        delivery: "conversation",
      }),
    );
    const res = await scheduler.runNow("report");
    assert.deepEqual(seen, [{ precheckOutput: "2 new PRs (key [API_KEY])", manual: true }], "a secret the script printed is scrubbed");
    assert.deepEqual(delivered, [res.runId]);
    assert.equal(store.listScheduleRuns("report")[0]?.result, undefined, "lists leave the full result out");

    const now = Date.now();
    assert.deepEqual(
      store.takeScheduleRunDeliveries("main", now).map((run) => [run.id, run.result]),
      [[res.runId, "## Full report"]],
    );
    assert.deepEqual(store.takeScheduleRunDeliveries("main", now + 1000), [], "handed out once while it is being sent");
    assert.equal(store.takeScheduleRunDeliveries("main", now + 180_000).length, 1, "handed out again if it was never stored");
    store.markScheduleRunDelivered(res.runId);
    assert.deepEqual(store.takeScheduleRunDeliveries("main", now + 600_000), []);
    assert.deepEqual(store.pendingScheduleRunTargets(), []);
    await scheduler.stop();
  } finally {
    cleanup();
  }
});

test("restart immediately retries unsent routine results without reposting projected receipts", async () => {
  const { dir, store, cleanup } = tempStore();
  const now = Date.now();
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "main", kind: "main", cwd: dir, title: "Gooko" });
  const posted = store.insertScheduleRun("report", now - 2000);
  const unsent = store.insertScheduleRun("report", now - 1000);
  for (const runId of [posted, unsent]) {
    store.finishScheduleRun(runId, { finishedAt: now, status: "ok", result: "report", deliverTo: "main" });
  }
  assert.equal(store.takeScheduleRunDeliveries("main", now).length, 2);
  const receipt = { id: "receipt", type: "custom_message", customType: "gooko-routine-result", details: { runId: posted } };
  store.appendEntries("main", [receipt]);
  store.close();

  const restarted = testStore(join(dir, "app.sqlite"));
  const scheduler = new RoutineScheduler(restarted, {
    precheckEnv: async () => ({ cwd: dir, env: process.env }),
    executeRun: async () => assert.fail("restart must not execute a finished run again"),
  });
  try {
    scheduler.start();
    assert.deepEqual(restarted.pendingScheduleRunTargets(), ["main"]);
    assert.deepEqual(
      restarted.takeScheduleRunDeliveries("main", now + 1000).map((run) => run.id),
      [unsent],
    );
    assert.deepEqual(
      restarted.takeScheduleRunDeliveries("main", now + 180_000).map((run) => run.id),
      [unsent],
    );
  } finally {
    await scheduler.stop();
    restarted.close();
    cleanup();
  }
});

test("a scheduled run edited while it waited in the queue does not run on its old slot", async () => {
  const { dir, store, cleanup } = tempStore();
  try {
    const ran: string[] = [];
    const scheduler = new RoutineScheduler(store, {
      precheckEnv: async () => ({ cwd: dir, env: process.env }),
      executeRun: async (schedule) => {
        ran.push(schedule.id);
        // While the first runs, the second is moved to later.
        const second = store.getSchedule("second")!;
        store.upsertSchedule({ ...second, nextRunAt: Date.now() + 3_600_000 });
        return { status: "ok", summary: "done", notified: false };
      },
    });
    const due = Date.now() - 60_000;
    for (const id of ["first", "second"]) {
      store.upsertSchedule({
        ...validateScheduleInput({ userId: TEST_USER, id, name: id, kind: "cron", cronExpr: "0 * * * *", prompt: "p" }),
        nextRunAt: due,
      });
    }
    await scheduler.tick();
    assert.deepEqual(ran, ["first"]);
    await scheduler.stop();
  } finally {
    cleanup();
  }
});

test("saving a routine keeps its next run unless its timing changed or it is turned on again", () => {
  const { dir, store, cleanup } = tempStore();
  try {
    const ctx = { home: testHome(join(dir, "home")), store, project: () => assert.fail("no project") } as never;
    const save = (input: Parameters<typeof saveRoutineSchedule>[1]) => saveRoutineSchedule(ctx, input);
    // A slot the routine already holds, different from anything a save computed now would give.
    const hold = (schedule: ScheduleInfo, nextRunAt: number): ScheduleInfo => {
      store.upsertSchedule({ ...schedule, nextRunAt });
      return store.getSchedule(schedule.id)!;
    };
    const soon = Date.now() + 7 * 60_000;

    const created = save({ userId: TEST_USER, name: "Poll", kind: "cron", cronExpr: "0 10 * * *", prompt: "Use API_TOKEN and report." });
    assert.ok(created.nextRunAt);
    let routine = hold(created, soon);

    // Allowing a secret (the card, the notice, Settings) is this same save.
    const secrets = { knownPermanentNames: () => ["API_TOKEN"], hasPermanent: () => true };
    const host = { broadcastDock: () => undefined };
    routine = allowRoutineSecrets({ store, secrets, host, saveSchedule: save }, routine.id, ["API_TOKEN"]);
    assert.deepEqual(routine.secrets, ["API_TOKEN"]);
    assert.equal(routine.nextRunAt, soon);

    routine = save({ ...routine, prompt: "Report only failures.", name: "Poll quietly", timeoutMinutes: 10, delivery: "record" });
    assert.equal(routine.prompt, "Report only failures.");
    assert.equal(routine.nextRunAt, soon);

    routine = save({ ...routine, cronExpr: "30 11 * * *" });
    assert.ok(routine.nextRunAt && routine.nextRunAt !== soon);

    routine = hold(routine, soon);
    const off = save({ ...routine, enabled: false });
    assert.equal(off.nextRunAt, null);
    // Off keeps no slot, also across an edit.
    assert.equal(save({ ...off, prompt: "Edited while off." }).nextRunAt, null);
    const on = save({ ...off, enabled: true });
    assert.ok(on.nextRunAt && on.nextRunAt !== soon);

    // Cron: an overdue slot the scheduler has not fired yet stays due after an unrelated edit.
    const overdue = Date.now() - 60_000;
    let cron = hold(save({ userId: TEST_USER, name: "Daily", kind: "cron", cronExpr: "0 10 * * *", timezone: "Asia/Shanghai", prompt: "Check." }), overdue);
    cron = save({ ...cron, prompt: "Check twice.", model: "anthropic/some-model" });
    assert.equal(cron.nextRunAt, overdue);
    assert.equal(
      store.dueSchedules(Date.now()).some((due) => due.id === cron.id),
      true,
    );
    cron = save({ ...cron, cronExpr: "0 11 * * *" });
    assert.equal(cron.nextRunAt, nextCronTime("0 11 * * *", "Asia/Shanghai", cron.updatedAt));
    cron = hold(cron, overdue);
    assert.notEqual(save({ ...cron, timezone: "UTC" }).nextRunAt, overdue);

    // Once: an unrelated edit keeps the time, a new time moves it, another kind recomputes.
    const at = Date.now() + 3_600_000;
    let once = save({ userId: TEST_USER, name: "One shot", kind: "once", runAt: at, prompt: "Run." });
    once = save({ ...once, prompt: "Run carefully." });
    assert.equal(once.nextRunAt, at);
    once = save({ ...once, runAt: at + 60_000 });
    assert.equal(once.nextRunAt, at + 60_000);
    assert.equal(save({ ...once, kind: "manual" }).nextRunAt, null);
  } finally {
    cleanup();
  }
});

test("precheck cursors ($GOOKO_CURSOR / $GOOKO_CURSOR_NEXT) follow two-phase commit and discard rules", async () => {
  const { dir, store, cleanup } = tempStore();
  try {
    const routineDir = join(dir, "routine");
    mkdirSync(routineDir, { recursive: true });
    const cursor = join(routineDir, "cursor");
    const cursorNext = join(routineDir, "cursor.next");
    let modelOutcome: { status: "ok" | "notified" | "error"; notified: boolean; throwErr?: boolean } = {
      status: "ok",
      notified: false,
    };

    const scheduler = new RoutineScheduler(store, {
      precheckEnv: async () => ({
        cwd: dir,
        env: { ...process.env, GOOKO_ROUTINE_DIR: routineDir, GOOKO_CURSOR: cursor, GOOKO_CURSOR_NEXT: cursorNext },
      }),
      executeRun: async () => {
        if (modelOutcome.throwErr) throw new Error("unexpected boom");
        return {
          status: modelOutcome.status,
          summary: modelOutcome.status,
          notified: modelOutcome.notified,
        };
      },
    });

    // 1. Precheck exit 2 (skip): commits cursor.next -> cursor.
    store.upsertSchedule(
      validateScheduleInput({
        userId: TEST_USER,
        id: "c-skip",
        name: "Skip",
        kind: "manual",
        prompt: "p",
        precheckScript: 'printf "v1" > "$GOOKO_CURSOR_NEXT"; exit 2',
      }),
    );
    assert.equal((await scheduler.runNow("c-skip")).status, "skipped");
    assert.equal(readFileSync(cursor, "utf8"), "v1");
    assert.equal(existsSync(cursorNext), false);

    // 2. Precheck error (exit 1): discards cursor.next; cursor keeps v1.
    store.upsertSchedule(
      validateScheduleInput({
        userId: TEST_USER,
        id: "c-precheck-err",
        name: "PrecheckErr",
        kind: "manual",
        prompt: "p",
        precheckScript: 'printf "bad" > "$GOOKO_CURSOR_NEXT"; exit 1',
      }),
    );
    assert.equal((await scheduler.runNow("c-precheck-err")).status, "error");
    assert.equal(readFileSync(cursor, "utf8"), "v1");
    assert.equal(existsSync(cursorNext), false);

    // 3. Script-only exit 0: commits cursor.next -> cursor.
    store.upsertSchedule(
      validateScheduleInput({
        userId: TEST_USER,
        id: "c-script-only",
        name: "ScriptOnly",
        kind: "manual",
        prompt: "",
        precheckScript: 'printf "v2" > "$GOOKO_CURSOR_NEXT"; echo ok',
      }),
    );
    assert.equal((await scheduler.runNow("c-script-only")).status, "ok");
    assert.equal(readFileSync(cursor, "utf8"), "v2");
    assert.equal(existsSync(cursorNext), false);

    // 4. Model run fails without notifying: discards cursor.next so next run sees the same baseline.
    store.upsertSchedule(
      validateScheduleInput({
        userId: TEST_USER,
        id: "c-model",
        name: "Model",
        kind: "manual",
        prompt: "Analyze diff",
        precheckScript:
          '[ -f "$GOOKO_CURSOR" ] && cur=$(cat "$GOOKO_CURSOR") || cur=""; [ "$cur" = "v3" ] && exit 2; printf "v3" > "$GOOKO_CURSOR_NEXT"; echo "diff: $cur->v3"',
      }),
    );
    modelOutcome = { status: "error", notified: false };
    assert.equal((await scheduler.runNow("c-model")).status, "error");
    assert.equal(readFileSync(cursor, "utf8"), "v2");
    assert.equal(existsSync(cursorNext), false);

    // Next run still proceeds because cursor remained at v2; throwing also discards cursor.next.
    modelOutcome = { status: "error", notified: false, throwErr: true };
    assert.equal((await scheduler.runNow("c-model")).status, "error");
    assert.equal(readFileSync(cursor, "utf8"), "v2");
    assert.equal(existsSync(cursorNext), false);

    // 5. Model run errors AFTER calling notify_owner: commits cursor.next so we do not notify again.
    modelOutcome = { status: "error", notified: true };
    assert.equal((await scheduler.runNow("c-model")).status, "error");
    assert.equal(readFileSync(cursor, "utf8"), "v3");
    assert.equal(existsSync(cursorNext), false);
    assert.equal((await scheduler.runNow("c-model")).status, "skipped");

    // 6. Model run succeeds (ok or notified): commits cursor.next; stale cursor.next from a crash is cleared first.
    writeFileSync(cursorNext, "stale-crash-cursor");
    store.upsertSchedule(
      validateScheduleInput({
        userId: TEST_USER,
        id: "c-stale",
        name: "Stale",
        kind: "manual",
        prompt: "p",
        // If stale cursor.next was not cleared before precheck, exiting 0 without writing would wrongly commit "stale-crash-cursor".
        precheckScript: '[ -f "$GOOKO_CURSOR_NEXT" ] && exit 1; printf "v4" > "$GOOKO_CURSOR_NEXT"; echo ok',
      }),
    );
    modelOutcome = { status: "notified", notified: true };
    assert.equal((await scheduler.runNow("c-stale")).status, "notified");
    assert.equal(readFileSync(cursor, "utf8"), "v4");
    assert.equal(existsSync(cursorNext), false);

    // 7. Dry-run (precheck_only) runs in a disposable copy and never mutates real cursor or leaves cursor.next.
    const dry = await scheduler.runPrecheckOnly("c-script-only");
    assert.equal(dry.status, "proceed");
    assert.equal(readFileSync(cursor, "utf8"), "v4");
    assert.equal(existsSync(cursorNext), false);

    // 8. routinePrecheckEnv populates GOOKO_CURSOR and GOOKO_CURSOR_NEXT inside GOOKO_ROUTINE_DIR.
    const home = testHome(join(dir, "home"));
    const envRes = await routinePrecheckEnv(
      { home, project: () => assert.fail("no project"), secretsFor: () => assert.fail("no secrets") },
      store.getSchedule("c-model")!,
    );
    assert.equal(envRes.env.GOOKO_CURSOR, join(envRes.env.GOOKO_ROUTINE_DIR!, "cursor"));
    assert.equal(envRes.env.GOOKO_CURSOR_NEXT, join(envRes.env.GOOKO_ROUTINE_DIR!, "cursor.next"));

    // 9. Routine without cursor variables continues to behave unchanged.
    store.upsertSchedule(
      validateScheduleInput({
        userId: TEST_USER,
        id: "c-plain",
        name: "Plain",
        kind: "manual",
        prompt: "p",
        precheckScript: "echo plain",
      }),
    );
    modelOutcome = { status: "ok", notified: false };
    assert.equal((await scheduler.runNow("c-plain")).status, "ok");

    // 10. A cursor.next that cannot be committed (a folder) does not fail a run that went well, and is cleared.
    store.upsertSchedule(
      validateScheduleInput({
        userId: TEST_USER,
        id: "c-folder",
        name: "Folder",
        kind: "manual",
        prompt: "p",
        precheckScript: 'mkdir -p "$GOOKO_CURSOR_NEXT"; touch "$GOOKO_CURSOR_NEXT/x"',
      }),
    );
    assert.equal((await scheduler.runNow("c-folder")).status, "ok");
    assert.equal(readFileSync(cursor, "utf8"), "v4");
    assert.equal(existsSync(cursorNext), false);

    await scheduler.stop();
  } finally {
    cleanup();
  }
});

test("a built-in whose prompt was never changed follows the one it comes with now; an edited one is left alone", () => {
  const store = testStore(join(scratch("schedules-builtin-prompts"), "app.sqlite"));
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  const make = (id: string, prompt: string, builtin: string | undefined = id) =>
    store.upsertSchedule({
      ...validateScheduleInput({ id, name: id, kind: "manual", prompt, enabled: false, userId: TEST_USER }),
      ...(builtin ? { builtin } : {}),
    });
  make("check", "the first words");
  make("edited", "words of the owner's own");
  make("lookalike", "the first words", "");
  const templates = [
    { id: "check", builtin: "check", prompt: "the words of now", supersedes: [sha("words before the first"), sha("the first words")] },
    { id: "edited", builtin: "edited", prompt: "the words of now", supersedes: [sha("the first words")] },
    // A routine of the owner's that only shares the id is not the built-in.
    { id: "lookalike", builtin: "lookalike", prompt: "the words of now", supersedes: [sha("the first words")] },
    { id: "gone", builtin: "gone", prompt: "the words of now", supersedes: [sha("the first words")] },
  ];
  refreshBuiltinPrompts(store, templates);
  assert.deepEqual(
    ["check", "edited", "lookalike", "gone"].map((id) => store.getSchedule(id)?.prompt),
    ["the words of now", "words of the owner's own", "the first words", undefined],
  );
  // Nothing else about it changed, and a second pass changes nothing.
  assert.deepEqual([store.getSchedule("check")?.enabled, store.getSchedule("check")?.kind, store.getSchedule("check")?.builtin], [false, "manual", "check"]);
  refreshBuiltinPrompts(store, templates);
  assert.equal(store.getSchedule("check")?.prompt, "the words of now");
  // The built-ins that changed name the prompts they had: the hash of each is 64 hex characters.
  for (const tpl of BUILTIN_SCHEDULES) for (const hash of tpl.supersedes ?? []) assert.match(hash, /^[0-9a-f]{64}$/, tpl.id);

  // Its description follows the same way, in the language the copy was in; one the owner reworded stays.
  const described = (id: string, description: string) =>
    store.upsertSchedule({
      ...validateScheduleInput({ id, name: id, description, kind: "manual", prompt: "p", enabled: false, userId: TEST_USER }),
      builtin: id,
    });
  described("brief-zh", "旧的说明");
  described("brief-en", "The old words");
  described("brief-own", "我自己写的说明");
  const worded = ["brief-zh", "brief-en", "brief-own"].map((id) => ({
    id,
    builtin: id,
    prompt: "p",
    description: { en: "The new words", zh: "新的说明" },
    supersededDescriptions: { [sha("旧的说明")]: "zh" as const, [sha("The old words")]: "en" as const },
  }));
  refreshBuiltinPrompts(store, worded);
  assert.deepEqual(
    ["brief-zh", "brief-en", "brief-own"].map((id) => store.getSchedule(id)?.description),
    ["新的说明", "The new words", "我自己写的说明"],
  );
  // The two built-ins reworded for suggestions: the description each had, in both languages, is one they supersede
  // (so a copy made before reads the new words, and is still shown in the app's language).
  for (const id of ["morning-brief", "daytime-check"]) {
    const tpl = BUILTIN_SCHEDULES.find((item) => item.id === id);
    assert.deepEqual([...new Set(Object.values(tpl?.supersededDescriptions ?? {}))].sort(), ["en", "zh"], id);
    assert.equal(Object.hasOwn(tpl?.supersededDescriptions ?? {}, sha(tpl?.description.en ?? "")), false, id);
  }
});

test("every built-in routine carries supersedes hashes without colliding with its current prompt", () => {
  const digest = (text: string) => createHash("sha256").update(text).digest("hex");
  for (const tpl of BUILTIN_SCHEDULES) {
    assert.ok((tpl.supersedes?.length ?? 0) > 0, `${tpl.id} should list superseded prompt hashes`);
    assert.equal(tpl.supersedes?.includes(digest(tpl.prompt)), false, `${tpl.id} must not supersede its current prompt`);
  }
});

test("a routine held after it was queued stays due, and runs once when it is let go", async () => {
  const { dir, store, cleanup } = tempStore();
  try {
    const ran: string[] = [];
    let held = false;
    const scheduler = new RoutineScheduler(store, {
      precheckEnv: async () => ({ cwd: dir, env: process.env }),
      executeRun: async (schedule) => {
        ran.push(schedule.id);
        held = ran.length === 1;
        return { status: "ok", summary: "ok", conversationId: `run-${schedule.id}`, notified: false };
      },
      isHeld: () => held,
    });
    const due = Date.now() - 10_000;
    for (const [index, id] of ["first-held", "second-held"].entries()) {
      const saved = validateScheduleInput({ userId: TEST_USER, id, name: id, kind: "cron", cronExpr: "0 0 1 1 *", prompt: "check" });
      store.upsertSchedule({ ...saved, enabled: true, nextRunAt: due + index });
    }
    await scheduler.tick();
    await scheduler.tick();
    assert.deepEqual(ran, ["first-held"]);
    assert.equal(store.getSchedule("second-held")?.nextRunAt, due + 1);
    assert.equal(store.listScheduleRuns("second-held", 5).length, 0);
    held = false;
    await scheduler.tick();
    await scheduler.tick();
    assert.deepEqual(ran, ["first-held", "second-held"]);
    await scheduler.stop();
  } finally {
    cleanup();
  }
});

test("the history of routines is a person's own, without what a precheck skipped, and falls on the days it ran", () => {
  const { store, cleanup } = tempStore();
  try {
    const now = new Date(2026, 3, 17, 12).getTime();
    const at = (day: number, hour: number) => new Date(2026, 3, day, hour).getTime();
    const other = store.accounts.createMember("Alice").id;
    const routine = (id: string, userId: string) =>
      store.upsertSchedule(validateScheduleInput({ id, name: id, kind: "cron", cronExpr: "0 9 * * *", prompt: "Look", userId }, now));
    routine("mine", TEST_USER);
    routine("theirs", other);
    const ran = (id: string, startedAt: number, status: "ok" | "error" | "blocked" | "skipped") =>
      store.finishScheduleRun(store.insertScheduleRun(id, startedAt), { status, finishedAt: startedAt + 1 });
    ran("mine", at(1, 9), "ok");
    ran("mine", at(16, 0), "ok");
    ran("mine", at(16, 23), "error");
    ran("mine", at(17, 9), "blocked");
    ran("mine", at(17, 10), "skipped");
    ran("theirs", at(17, 9), "ok");

    const runs = store.scheduleHistory(TEST_USER, at(4, 0));
    assert.deepEqual(runs, [
      { schedule: "mine", at: at(16, 0) },
      { schedule: "mine", at: at(16, 23), amiss: true },
      { schedule: "mine", at: at(17, 9), amiss: true },
    ]);
    const days = runDays(runs, now);
    assert.equal(days.length, DAYS);
    assert.deepEqual(
      days.slice(-3).map((day) => [day.start, day.runs, day.amiss.length]),
      [
        [at(15, 0), 0, 0],
        [at(16, 0), 2, 1],
        [at(17, 0), 1, 1],
      ],
    );
  } finally {
    cleanup();
  }
});
