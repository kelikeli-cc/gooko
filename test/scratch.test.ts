// Pi's search tools and the per-conversation TMPDIR: what every child is started with, and when the scratch files go.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ConversationHost } from "../src/conversations.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import { personGookoDir } from "../src/people.ts";
import type { ScheduleInfo } from "../src/protocol.ts";
import { executeRoutineRun, type RoutineContext } from "../src/routines/run.ts";
import { pruneScratch, removeScratch, SEARCH_TOOL_ARGS, scratchDir, scratchRule, withScratch } from "../src/scratch.ts";
import { scratch, TEST_USER, testHome, testStore } from "./helpers.ts";

const FAKE_PI = fileURLToPath(new URL("./fixtures/fake-pi.mjs", import.meta.url));
const DAY = 86_400_000;

function fakeHost(name: string) {
  const dir = scratch(name);
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = testStore(join(dir, "app.sqlite"));
  const started = new Map<string, { argv: string[]; env: Record<string, string> }>();
  const host = new ConversationHost(home, store, {
    model: "test/mock",
    stopTimeoutMs: 300,
    prepare: async (argv, env) => {
      started.set(env.GOOKO_CONVERSATION!, { argv, env });
      return { argv: [process.execPath, FAKE_PI], env };
    },
  });
  return { dir, home, store, host, started };
}

test("every kind of conversation starts Pi with grep, find and ls added and a TMPDIR of its own", async () => {
  const { dir, home, store, host, started } = fakeHost("scratch-launch");
  try {
    const kinds = ["main", "assistant", "session", "run"] as const;
    for (const kind of kinds) {
      host.create(`c-${kind}`, kind, dir, "", TEST_USER);
      assert.equal((await host.command(`k-${kind}`, `c-${kind}`, { type: "prompt", message: "hi" })).t, "ack");
    }
    for (const kind of kinds) {
      const child = started.get(`c-${kind}`);
      assert.ok(child, `${kind} was started`);
      const flags = child.argv.flatMap((arg, at) => (arg === "--tools" ? [child.argv[at + 1]] : []));
      // Only `+name` entries: Pi keeps read, bash, edit, write and the MCP selection, and adds these.
      assert.deepEqual(flags, ["+grep,+find,+ls"], kind);
      for (const replacing of ["--no-tools", "--no-builtin-tools", "-nbt", "-nt", "-t"]) assert.equal(child.argv.includes(replacing), false, kind);
      const tmp = join(home.sessionsDir, `c-${kind}`, "tmp");
      assert.equal(child.env.TMPDIR, tmp, kind);
      assert.equal(scratchDir(home, `c-${kind}`), tmp);
      assert.ok(existsSync(tmp), `${kind} has its scratch directory before the child starts`);
      const prompt = readFileSync(child.argv[child.argv.indexOf("--append-system-prompt") + 1]!, "utf8");
      assert.ok(prompt.endsWith(scratchRule(tmp)), kind);
      assert.ok(prompt.includes(`(this conversation's own scratch directory, ${tmp};`), kind);
      // As a shell gives them: xcodebuild and others ask who the user is.
      assert.equal(child.env.USER, userInfo().username, kind);
      assert.equal(child.env.LOGNAME, userInfo().username, kind);
    }
    assert.equal(new Set(kinds.map((kind) => started.get(`c-${kind}`)!.env.TMPDIR)).size, kinds.length);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a launch without tools stays without them, and one that names its tools keeps exactly those", () => {
  const home = testHome(scratch("scratch-toolless"));
  const brief = "You have no tools; read only what is given.";
  // The memory capture: `--tools +grep,+find,+ls` after `--no-tools` gave it the three search tools back.
  const capture = withScratch(home, "run-capture-1", { args: ["--no-approve", "--no-tools"], appendSystemPrompt: brief });
  assert.deepEqual(capture.args, ["--no-approve", "--no-tools"]);
  assert.equal(capture.appendSystemPrompt, brief, "no rule about scratch files for a model that cannot write one");
  assert.equal(capture.env.TMPDIR, scratchDir(home, "run-capture-1"));
  assert.ok(existsSync(capture.env.TMPDIR));

  const tidy = withScratch(home, "run-dream-1", { args: ["--no-approve", "--tools", "read,edit,write,ls"], appendSystemPrompt: brief });
  assert.deepEqual(tidy.args, ["--no-approve", "--tools", "read,edit,write,ls"]);
  assert.ok(tidy.appendSystemPrompt.endsWith(scratchRule(scratchDir(home, "run-dream-1"))));

  const other = withScratch(home, "main_u1", { args: ["--no-approve"], appendSystemPrompt: brief });
  assert.deepEqual(other.args, ["--no-approve", ...SEARCH_TOOL_ARGS]);
});

test("the scratch rule sends throwaway files to $TMPDIR, by its path too, and does not forbid bash for reading", () => {
  const rule = scratchRule("/Users/me/.gooko/sessions/main_u1/tmp");
  assert.match(rule, /\$TMPDIR \(this conversation's own scratch directory, \/Users\/me\/\.gooko\/sessions\/main_u1\/tmp;/);
  assert.match(rule, /not in the working directory or a repository/);
  assert.doesNotMatch(rule, /bash|grep|cat\b/);
});

test("a routine run's scratch directory goes when the run ends", async () => {
  const { dir, home, store, host } = fakeHost("scratch-run");
  const activeRuns: RoutineContext["activeRuns"] = new Map();
  host.setHooks({ settled: (row, run) => activeRuns.get(row.id)?.resolve?.({ aborted: run.aborted }) });
  const ctx = {
    home,
    dir,
    store,
    host,
    activeRuns,
    leases: { releaseAll: () => undefined },
    computer: { releaseConversation: () => undefined },
    secretsFor: () => ({ authorizePermanentForConversation: () => undefined, revokeConversation: () => undefined }),
    project: () => {
      throw new Error("no project");
    },
    syncKeepAwake: () => undefined,
  } as unknown as RoutineContext;
  mkdirSync(personGookoDir(home, TEST_USER), { recursive: true });
  const schedule = { id: "daily", userId: TEST_USER, name: "Daily", prompt: "report", timezone: "UTC", timeoutMinutes: 1, delivery: "record" } as ScheduleInfo;
  let runId = "";
  let scratchWhileRunning = false;
  try {
    const result = await executeRoutineRun(ctx, schedule, {
      runId: 1,
      startedAt: Date.now(),
      onConversation: (id) => {
        runId = id;
      },
    } as Parameters<typeof executeRoutineRun>[2]);
    scratchWhileRunning = result.status === "ok";
    assert.equal(result.status, "ok", result.summary);
    assert.ok(runId.startsWith("run-daily-"));
    assert.equal(existsSync(scratchDir(home, runId)), false, "the run's scratch directory is still there");
    // The run's stored conversation (Pi's session files) stays.
    assert.ok(existsSync(join(home.sessionsDir, runId)));
    assert.equal(store.conversation(runId)?.status, "archived");
  } finally {
    await host.drainAll(1000);
    store.close();
  }
  assert.ok(scratchWhileRunning);
});

test("pruning drops files a long-lived conversation left 7 days ago, keeps its directory, and clears conversations that are over", () => {
  const home = testHome(scratch("scratch-prune"));
  const now = Date.parse("2026-11-30T00:00:00Z");
  const file = (id: string, name: string, ageDays: number) => {
    const path = join(scratchDir(home, id), name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "x");
    const at = new Date(now - ageDays * DAY);
    utimesSync(path, at, at);
    return path;
  };
  const rows: Record<string, { kind: string; status: string }> = {
    main: { kind: "main", status: "ready" },
    assistant_a: { kind: "assistant", status: "ready" },
    "sess-open": { kind: "session", status: "ready" },
    "sess-archived": { kind: "session", status: "archived" },
    "run-cut": { kind: "run", status: "archived" },
  };
  const oldMain = file("main", "old.mjs", 8);
  const freshMain = file("main", "fresh.mjs", 6);
  const oldNested = file("main", "shots/old.png", 30);
  const freshNested = file("main", "keep/fresh.png", 1);
  const oldAssistant = file("assistant_a", "old.txt", 7.5);
  const _oldSession = file("sess-open", "old.txt", 90);
  file("sess-archived", "x.txt", 0);
  file("run-cut", "x.txt", 0);
  file("unknown", "x.txt", 0);
  for (const dir of ["shots", "keep"]) utimesSync(join(scratchDir(home, "main"), dir), new Date(now - 30 * DAY), new Date(now - 30 * DAY));
  // A conversation with no scratch directory yet, and one whose directory is a plain session folder.
  mkdirSync(join(home.sessionsDir, "no-scratch"), { recursive: true });

  // A scratch directory replaced by a link to the owner's files, and a linked session folder: nothing behind them goes.
  const owned = join(home.root, "owned");
  mkdirSync(join(owned, "tmp"), { recursive: true });
  const ownedOld = join(owned, "old.txt");
  const ownedNested = join(owned, "tmp", "old.txt");
  for (const path of [ownedOld, ownedNested]) {
    writeFileSync(path, "x");
    utimesSync(path, new Date(now - 30 * DAY), new Date(now - 30 * DAY));
  }
  rows.assistant_linked = { kind: "assistant", status: "ready" };
  mkdirSync(join(home.sessionsDir, "assistant_linked"));
  symlinkSync(owned, scratchDir(home, "assistant_linked"));
  symlinkSync(owned, join(home.sessionsDir, "linked-unknown"));
  // A folder that cannot be emptied does not make removal throw (a routine's result must survive its cleanup).
  const locked = join(scratchDir(home, "sess-open"), "locked");
  mkdirSync(locked);
  writeFileSync(join(locked, "x"), "");
  chmodSync(locked, 0o555);
  assert.doesNotThrow(() => removeScratch(home, "sess-open"));
  chmodSync(locked, 0o755);

  pruneScratch(home, (id) => rows[id], now);

  assert.ok(existsSync(ownedOld));
  assert.ok(existsSync(ownedNested));

  assert.equal(existsSync(oldMain), false);
  assert.ok(existsSync(freshMain));
  assert.equal(existsSync(oldNested), false);
  assert.equal(existsSync(join(scratchDir(home, "main"), "shots")), false, "an emptied old folder goes too");
  assert.ok(existsSync(freshNested));
  assert.equal(existsSync(oldAssistant), false);
  assert.ok(existsSync(scratchDir(home, "assistant_a")), "the directory stays: its child may be running");
  for (const id of ["sess-archived", "run-cut", "unknown"]) {
    assert.equal(existsSync(scratchDir(home, id)), false, id);
    assert.ok(existsSync(join(home.sessionsDir, id)), `${id}: only the scratch directory goes`);
  }

  // One day later the 6-day-old file is 7 days old.
  pruneScratch(home, (id) => rows[id], now + 1.5 * DAY);
  assert.equal(existsSync(freshMain), false);
  assert.ok(existsSync(scratchDir(home, "main")));
});
