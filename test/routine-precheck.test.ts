// What a routine's pre-check script runs with (src/routines/run.ts routinePrecheckEnv), its dry run, and how many
// skipped runs are kept; and the read-only classifier for MCP tools that subagents use (src/shared/mcp-readonly.ts).
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { type GookoHome, prepareHome } from "../src/home.ts";
import { routineDir, routinePrecheckEnv } from "../src/routines/run.ts";
import { RoutineScheduler, validateScheduleInput } from "../src/routines/scheduler.ts";
import { isReadOnlyMcpToolName } from "../src/shared/mcp-readonly.ts";
import { Store } from "../src/store.ts";
import { tmpRoot } from "./helpers.ts";

function makeHome(dir: string, httpProxy?: string): GookoHome {
  const home: GookoHome = { root: dir, piDir: join(dir, "pi"), sessionsDir: join(dir, "sessions"), ...(httpProxy ? { httpProxy } : {}) };
  prepareHome(home);
  return home;
}

test("shared read-only classifier allows read tools and blocks write tools", () => {
  assert.equal(isReadOnlyMcpToolName("search_items", { readOnlyHint: true }), true);
  assert.equal(isReadOnlyMcpToolName("get_post", { readOnlyHint: true }), true);
  assert.equal(isReadOnlyMcpToolName("send_message", { readOnlyHint: false }), false);
  assert.equal(isReadOnlyMcpToolName("send_message_draft", { readOnlyHint: false }), false);
  assert.equal(isReadOnlyMcpToolName("delete_record", { readOnlyHint: true }), false);
  assert.equal(isReadOnlyMcpToolName("post_comment"), false);
});

test("a pre-check runs with Gooko's Pi environment, its routine's id and the proxy flag, and no server bin directory on PATH", async () => {
  const dir = mkdtempSync(join(tmpRoot(), "gooko-precheck-env-"));
  const home = makeHome(dir, "http://127.0.0.1:7890");
  const store = new Store(join(dir, "server", "app.sqlite"));
  try {
    const owner = store.accounts.owner().id;
    const schedule = validateScheduleInput({ id: "inbox-watch", userId: owner, name: "Inbox", kind: "manual", prompt: "Triage", precheckScript: "echo hi" });
    store.upsertSchedule(schedule);
    const preEnv = await routinePrecheckEnv(
      {
        home,
        project: () => assert.fail("unexpected project"),
        secretsFor: () => ({ readPermanent: () => [] }) as never,
      },
      store.getSchedule("inbox-watch")!,
    );
    assert.equal(preEnv.env.PI_CODING_AGENT_DIR, home.piDir);
    assert.equal(preEnv.env.GOOKO_HOME, home.root);
    assert.equal(preEnv.env.GOOKO_ROUTINE_ID, "inbox-watch");
    assert.equal(preEnv.env.GOOKO_MCP_USER, undefined);
    assert.equal(preEnv.env.NODE_USE_ENV_PROXY, "1");
    const serverBin = join(home.root, "server", "bin");
    assert.deepEqual(
      preEnv.env.PATH?.split(":").filter((entry) => entry === serverBin || entry.startsWith(`${serverBin}/`)),
      [],
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a dry run isolates the routine's state and runs one at a time; at most 20 skipped runs are kept", async () => {
  const dir = mkdtempSync(join(tmpRoot(), "gooko-precheck-dry-"));
  const home = makeHome(dir);
  const store = new Store(join(dir, "server", "app.sqlite"));
  try {
    const owner = store.accounts.owner().id;
    // `runPrecheckOnly` isolates `$GOOKO_ROUTINE_DIR` (discards writes to state files), sets `GOOKO_PRECHECK_DRY_RUN=1`, and guards concurrency.
    let executed = 0;
    const runner = new RoutineScheduler(store, {
      precheckEnv: async (schedule) => ({
        cwd: dir,
        env: { ...process.env, GOOKO_ROUTINE_DIR: routineDir(home, schedule) },
      }),
      executeRun: async () => {
        executed += 1;
        return { status: "ok", summary: "ok", notified: false };
      },
    });
    const probeSched = validateScheduleInput({
      id: "dry-run-test",
      userId: owner,
      name: "Dry run",
      kind: "manual",
      prompt: "Handle output",
      precheckScript: 'cat "$GOOKO_ROUTINE_DIR/cursor.txt"; echo "mutated" > "$GOOKO_ROUTINE_DIR/cursor.txt"; echo "dry=$GOOKO_PRECHECK_DRY_RUN"; exit 2',
    });
    store.upsertSchedule(probeSched);
    const liveRoutineDir = routineDir(home, probeSched);
    writeFileSync(join(liveRoutineDir, "cursor.txt"), "initial\n", "utf8");
    const dry = await runner.runPrecheckOnly("dry-run-test");
    assert.equal(dry.status, "skip");
    assert.equal(dry.exitCode, 2);
    assert.match(dry.output, /initial/);
    assert.match(dry.output, /dry=1/);
    assert.equal(readFileSync(join(liveRoutineDir, "cursor.txt"), "utf8"), "initial\n");
    assert.equal(executed, 0);
    assert.equal(store.listScheduleRuns("dry-run-test", 30).length, 0);

    store.upsertSchedule(
      validateScheduleInput({
        id: "slow-dry",
        userId: owner,
        name: "Slow dry",
        kind: "manual",
        prompt: "x",
        precheckScript: "sleep 0.4; echo ok",
      }),
    );
    const firstDry = runner.runPrecheckOnly("slow-dry");
    await assert.rejects(() => runner.runPrecheckOnly("slow-dry"), /running|正在运行/);
    assert.equal((await firstDry).status, "proceed");

    // Pruning keeps at most 20 skipped runs while preserving non-skipped runs.
    const okRun = store.insertScheduleRun("dry-run-test", 1000);
    store.finishScheduleRun(okRun, { finishedAt: 1010, status: "ok", summary: "kept" });
    for (let i = 0; i < 25; i += 1) {
      const id = store.insertScheduleRun("dry-run-test", 2000 + i * 10);
      store.finishScheduleRun(id, { finishedAt: 2005 + i * 10, status: "skipped", summary: `skip-${i}` });
    }
    const runs = store.listScheduleRuns("dry-run-test", 50);
    const skipped = runs.filter((r) => r.status === "skipped");
    const nonSkipped = runs.filter((r) => r.status !== "skipped");
    assert.equal(skipped.length, 20);
    assert.equal(skipped[0]!.summary, "skip-24");
    assert.equal(nonSkipped.length, 1);
    assert.equal(nonSkipped[0]!.summary, "kept");
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
