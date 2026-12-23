// A bash command that takes long goes on as a job (extensions/bash-to-background.ts, `Jobs.adopt`): the registered tool
// with real processes and a real Jobs; the bridge's answer goes straight to the job methods of the server.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createBashToolDefinition, type ExtensionAPI, type ExtensionContext, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { movingBashOperations } from "../extensions/bash-to-background.ts";
import { registerDescribedBash } from "../extensions/described-bash.ts";
import { wrapperArgs } from "../src/jobs/command.ts";
import { handleJobDialog } from "../src/jobs/dialog.ts";
import { Jobs, jobsDir, MAX_RUNNING_PER_CONVERSATION } from "../src/jobs/jobs.ts";
import { scratch, TEST_USER, testHome, testStore } from "./helpers.ts";

type Handler = (event: Record<string, unknown>) => unknown;
interface Outcome {
  readonly text: string;
  readonly isError: boolean;
}

function setup(
  t: TestContext,
  name: string,
  options: { foregroundMs?: number; steeredMs?: number; maxLogBytes?: number; onHandOver?: () => Promise<void> } = {},
) {
  const root = scratch(name);
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const cwd = join(root, "work");
  mkdirSync(cwd, { recursive: true });
  store.upsertConversation({ id: "s1", kind: "session", cwd, title: "s1", userId: TEST_USER, ownerConversation: `main_${TEST_USER}`, origin: "owner" });
  const row = () => store.conversation("s1")!;
  const dir = jobsDir(home, TEST_USER, "s1");
  const all: Jobs[] = [];
  const server = () => {
    const jobs = new Jobs({
      home,
      store,
      host: { launchEnv: () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }), isRunning: () => true },
      pollMs: 50,
      mergeMs: 1,
    });
    jobs.start();
    all.push(jobs);
    return jobs;
  };
  let jobs = server();
  const asked: string[] = [];
  const handlers = new Map<string, Handler[]>();
  let tool!: ToolDefinition;
  registerDescribedBash(
    {
      registerTool: (each: ToolDefinition) => {
        tool = each;
      },
      on: (event: string, handler: Handler) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
    } as unknown as ExtensionAPI,
    {
      dir,
      foregroundMs: options.foregroundMs ?? 400,
      steeredMs: options.steeredMs ?? 100,
      ...(options.maxLogBytes ? { maxLogBytes: options.maxLogBytes } : {}),
      host: async <T>(_ctx: ExtensionContext, method: string, payload: unknown) => {
        asked.push(method);
        const answer = handleJobDialog(jobs, row(), method, payload as Record<string, unknown>) as T;
        if (method === "adopt_job") await options.onHandOver?.();
        return answer;
      },
    },
  );
  const emit = (event: string, data: Record<string, unknown> = {}) =>
    (handlers.get(event) ?? []).map((handler) => handler(data)).find((answer) => answer !== undefined);
  let queued = 0;
  const steer = () => {
    queued += 1;
    emit("input", { streamingBehavior: "steer" });
  };
  const steerRead = () => {
    queued -= 1;
    emit("message_start", { message: { role: "user" } });
  };
  const ctx = {
    cwd,
    hasPendingMessages: () => queued > 0,
    sessionManager: { getSessionId: () => "pi-1", getSessionFile: () => undefined },
  } as unknown as ExtensionContext;
  const run = async (command: string, extra: { timeout?: number; id?: string; signal?: AbortSignal; tool?: ToolDefinition } = {}): Promise<Outcome> => {
    try {
      const result = await (extra.tool ?? tool).execute(
        extra.id ?? "call-1",
        { command, ...(extra.timeout ? { timeout: extra.timeout } : {}) },
        extra.signal,
        undefined,
        ctx as Parameters<ToolDefinition["execute"]>[4],
      );
      return {
        text: result.content.map((part) => (part.type === "text" ? part.text : "")).join(""),
        isError: (result as { isError?: boolean }).isError === true,
      };
    } catch (error) {
      return { text: (error as Error).message, isError: true };
    }
  };
  t.after(() => {
    for (const each of all) {
      for (const pid of each.pgids()) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {}
      }
      each.stop();
    }
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const restart = () => {
    jobs.stop();
    jobs = server();
  };
  /** Ends told to the conversation from now until `ms` later, each once claimed and delivered. */
  const told = async (ms: number): Promise<string[]> => {
    const out: string[] = [];
    for (const until = Date.now() + ms; Date.now() < until; await sleep(20)) {
      const claim = jobs.claim("s1");
      if (!claim) continue;
      out.push(claim.content);
      jobs.delivered("s1", claim.ids);
    }
    return out;
  };
  return { root, cwd, dir, run, emit, steer, steerRead, asked, told, restart, jobs: () => jobs, list: () => jobs.list(row()) };
}

const files = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("a command that ends in time answers as Pi's own bash does and leaves nothing behind", async (t) => {
  const { cwd, dir, run, asked } = setup(t, "bash-quick", { foregroundMs: 20_000 });
  const pi = createBashToolDefinition(cwd) as unknown as ToolDefinition;
  assert.deepEqual(await run("echo out; exit 3"), { text: "out\n\n\nCommand exited with code 3", isError: true });
  for (const command of [
    "printf 'no newline'",
    "true",
    "echo before; exit 3",
    "kill -9 $$",
    "cat; echo $0; pwd",
    "seq 1 5000 | tail -2500 | head -3",
    "(sleep 0.05; echo late) & echo first",
    "echo 你好 | sed 's/好/们/'",
    "nosuchcommand",
  ]) {
    assert.deepEqual(await run(command), await run(command, { tool: pi }), command);
  }
  // Both outputs, in the order they were written. Not held against Pi's: it reads two pipes, whose order is chance.
  assert.deepEqual(await run("echo out; echo err >&2; echo end"), { text: "out\nerr\nend\n", isError: false });
  // Linux opens the log anew for these and cuts it off; a Mac, where Gooko runs, writes on.
  if (process.platform === "darwin") assert.deepEqual(await run("echo a > /dev/stderr; echo b > /dev/stdout; echo c"), { text: "a\nb\nc\n", isError: false });
  assert.deepEqual(await run("echo x; sleep 5", { timeout: 0.3 }), await run("echo x; sleep 5", { timeout: 0.3, tool: pi }));
  assert.deepEqual(files(dir), []);
  // What a command leaves running keeps its log: it may still write there.
  assert.deepEqual(await run("sleep 3 & echo started"), { text: "started\n", isError: false });
  assert.equal(files(dir).filter((name) => name.endsWith(".log")).length, 1);
  assert.deepEqual(asked, []);
});

test("a command that takes long goes on as the same process, and its end is told once", async (t) => {
  const { dir, run, told, list } = setup(t, "bash-moves");
  const moved = await run("echo pid=$$; sleep 1; echo done; exit 4");
  assert.equal(moved.isError, false);
  const [job] = list();
  assert.ok(job);
  assert.match(moved.text, new RegExp(`goes on in the background as ${job.id}[\\s\\S]*Log: ${job.logPath}\\nOutput so far:\\npid=\\d+$`));
  assert.ok(alive(Number(/pid=(\d+)/.exec(moved.text)?.[1])), "the command itself goes on");
  const ends = await told(1500);
  assert.equal(ends.length, 1);
  assert.match(ends[0]!, new RegExp(`${job.id}[\\s\\S]*exited with code 4`));
  assert.match(readFileSync(job.logPath, "utf8"), /^pid=\d+\ndone\n$/, "one run, all its output");
  assert.deepEqual(files(dir).sort(), [`${job.id}.exit`, `${job.id}.json`, `${job.id}.log`]);
});

test("a command handed over survives the server: the next one tells its end, once", async (t) => {
  const { run, told, list, restart } = setup(t, "bash-restart");
  await run("sleep 1; echo survived");
  restart();
  assert.equal(list()[0]?.state, "running");
  const ends = await told(1500);
  assert.equal(ends.length, 1);
  assert.match(ends[0]!, /exited with code 0[\s\S]*survived/);
});

test("one that ends while the server takes it over is told by the server only", async (t) => {
  const { run, told, list } = setup(t, "bash-race", { onHandOver: () => sleep(500) });
  const moved = await run("sleep 0.6; echo over");
  assert.match(moved.text, /goes on in the background/);
  assert.equal(list().length, 1);
  assert.equal((await told(600)).length, 1);
});

test("its time limit counts from its start and goes with it; one near its limit is left to reach it", async (t) => {
  const { run, told, list } = setup(t, "bash-limit");
  assert.deepEqual(await run("sleep 20", { timeout: 1 }), { text: "Command timed out after 1 seconds", isError: true });
  assert.equal(list().length, 0);
  const started = Date.now();
  await run("sleep 60", { timeout: 11 });
  const [job] = list();
  assert.equal(job?.timeoutMs, 11_000);
  assert.ok(job && Math.abs(job.startedAt - started) < 300);
  assert.deepEqual(await told(300), []);
});

test("Stop ends a command that is still in the foreground, also while it is being handed over", async (t) => {
  const early = setup(t, "bash-stop", { foregroundMs: 20_000 });
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 200);
  const stopped = await early.run("echo pid=$$; sleep 30", { signal: stop.signal });
  assert.match(stopped.text, /Command aborted$/);
  const pid = Number(/pid=(\d+)/.exec(stopped.text)?.[1]);
  // Killed at once; the system may take a moment to clear it away.
  for (const until = Date.now() + 2000; alive(pid) && Date.now() < until; ) await sleep(20);
  assert.equal(alive(pid), false);
  assert.deepEqual(files(early.dir), []);

  // Also what it started in a process group of its own.
  const own = setup(t, "bash-stop-own", { foregroundMs: 20_000 });
  const stopOwn = new AbortController();
  setTimeout(() => stopOwn.abort(), 400);
  const child = Number(/child=(\d+)/.exec((await own.run("set -m; sleep 30 & echo child=$!; wait", { signal: stopOwn.signal })).text)?.[1]);
  assert.ok(child > 0);
  for (const until = Date.now() + 2000; alive(child) && Date.now() < until; ) await sleep(20);
  assert.equal(alive(child), false);

  const during = new AbortController();
  const late = setup(t, "bash-stop-late", { onHandOver: async () => during.abort() });
  assert.match((await late.run("sleep 30", { signal: during.signal })).text, /aborted/);
  assert.notEqual(late.list()[0]?.state, "running");
  assert.deepEqual(await late.told(400), [], "the person stopped it: no news");
});

test("a message to be read now frees the conversation sooner; one to be read later does not", async (t) => {
  const { run, emit, steer, steerRead, list } = setup(t, "bash-steer", { foregroundMs: 1500, steeredMs: 200 });
  emit("input", { streamingBehavior: "followUp" });
  assert.match((await run("sleep 0.6; echo waited")).text, /^waited/);
  const started = Date.now();
  setTimeout(() => {
    steer();
    steer();
  }, 300);
  assert.match((await run("sleep 5")).text, /goes on in the background/);
  assert.ok(Date.now() - started < 1200);
  assert.equal(list().length, 1);
  // Pi hands over one a turn: the other still waits.
  emit("turn_start");
  steerRead();
  assert.match((await run("sleep 6")).text, /goes on in the background/);
  // Both read: the next command has its full time again.
  emit("turn_start");
  steerRead();
  assert.match((await run("sleep 0.6; echo again")).text, /^again/);
});

test("what follows it in the same message waits for the next turn", async (t) => {
  const { run, emit } = setup(t, "bash-batch");
  assert.equal(emit("tool_call", { toolName: "bash" }), undefined);
  await run("sleep 5");
  assert.equal((emit("tool_call", { toolName: "read" }) as { block?: boolean }).block, true);
  emit("turn_start");
  assert.equal(emit("tool_call", { toolName: "read" }), undefined);
});

test("the same command is not started twice in a folder while it runs", async (t) => {
  const { run, list, jobs, root } = setup(t, "bash-twin");
  await run("sleep 5");
  const [job] = list();
  const again = await run("sleep 5 ");
  assert.equal(again.isError, true);
  assert.match(again.text, new RegExp(`Not started: .*${job?.id}`));
  assert.equal(list().length, 1);
  jobs().halt({ id: "s1", userId: TEST_USER, cwd: root } as Parameters<Jobs["halt"]>[0], job!.id);
  assert.match((await run("sleep 5")).text, /goes on in the background/);
});

test("with no room for another it stays in the foreground, to its own end", async (t) => {
  const { run, jobs, root } = setup(t, "bash-full");
  const row = { id: "s1", userId: TEST_USER, cwd: root } as Parameters<Jobs["run"]>[0];
  for (let i = 0; i < MAX_RUNNING_PER_CONVERSATION; i += 1) jobs().run(row, { command: `sleep 3${i}`, description: `Job ${i}` });
  assert.equal(jobs().listForClient(row).length, MAX_RUNNING_PER_CONVERSATION, "the apps show every running one");
  assert.deepEqual(await run("sleep 1; echo here"), { text: "here\n", isError: false });
});

test("a codemode script's command keeps its exit code for the script", async (t) => {
  const { run, asked } = setup(t, "bash-nested");
  assert.match((await run("sleep 0.8; echo result", { id: "call-1/2" })).text, /^result/);
  assert.deepEqual(asked, []);
});

test("the server takes over only a process that writes to that log, and clears logs a crash left", async (t) => {
  const { dir, jobs, root, restart } = setup(t, "bash-adopt");
  const row = { id: "s1", userId: TEST_USER, cwd: root, status: "idle" } as unknown as Parameters<Jobs["adopt"]>[0];
  const claim = { pid: process.pid, command: "x", description: "", cwd: root, startedAt: Date.now() };
  assert.equal(jobs().adopt(row, { ...claim, id: "job_00000001" }), undefined);
  assert.equal(jobs().adopt(row, { ...claim, id: "../../x" }), undefined);
  mkdirSync(dir, { recursive: true });
  for (const name of ["job_0000000a.log", "job_0000000b.log"]) writeFileSync(join(dir, name), "x");
  const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  utimesSync(join(dir, "job_0000000a.log"), old, old);
  restart();
  assert.deepEqual(files(dir), ["job_0000000b.log"]);
});

test("a command that prints without end does not hold Pi: its time limit, the size limit and Stop still end it", async (t) => {
  const limit = setup(t, "bash-flood", { foregroundMs: 20_000 });
  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
  }, 10);
  t.after(() => clearInterval(timer));
  // At most 50 MB in that time, however fast the disk: the size limit is not what ends this one.
  const paced = "while :; do head -c 2000000 /dev/zero | tr '\\0' 'x'; sleep 0.02; done";
  assert.match((await limit.run(paced, { timeout: 0.5 })).text, /timed out after 0\.5 seconds$/);
  assert.ok(ticks >= 10, `Pi went on (${ticks} ticks)`);
  assert.deepEqual(files(limit.dir), []);
  const size = setup(t, "bash-flood-size", { foregroundMs: 20_000, maxLogBytes: 3 * 1024 * 1024 });
  const big = await size.run("yes");
  assert.equal(big.isError, true);
  assert.match(big.text, /\[Stopped: it printed more than 3 MB\][\s\S]*exited with code 137$/);
});

test("what a command leaves printing is ended at the size limit; output written before its shell ended is no reason to wait", async (t) => {
  const { dir, run } = setup(t, "bash-left-flood", { foregroundMs: 20_000, maxLogBytes: 30 * 1024 * 1024 });
  const started = Date.now();
  assert.match((await run("yes &")).text, /\[Stopped: it printed more than 30 MB\]/);
  assert.ok(Date.now() - started < 10_000);
  assert.deepEqual(files(dir), []);
  // 25 MB, then a quiet child: done well before the limit.
  assert.equal((await run("sleep 5 & head -c 25000000 /dev/zero | tr '\\0' 'x'", { timeout: 2 })).isError, false);
});

test("a flood is not read to its end: what its shell left printing writes faster than Pi takes it in", async (t) => {
  const { cwd, dir } = setup(t, "bash-fast-flood");
  const MB = 1024 * 1024;
  const operations = movingBashOperations({ dir, maxLogBytes: 5 * MB }, { steered: () => false, handOver: async () => undefined, stop: async () => undefined });
  const slow = new Int32Array(new SharedArrayBuffer(4));
  let passedOn = 0;
  const onData = (data: Buffer) => {
    passedOn += data.length;
    Atomics.wait(slow, 0, 0, 2); // about 30 MB a second
    if (passedOn > 50 * MB) throw new Error("read on through the flood");
  };
  assert.equal((await operations.exec("yes &", cwd, { onData })).exitCode, 137);
  assert.ok(passedOn < 10 * MB, `${Math.round(passedOn / MB)} MB`);
});

test("a hand-over whose answer is lost is one all the same: the server tells, the call does not", async (t) => {
  const { run, told, list } = setup(t, "bash-answer-lost", { onHandOver: () => Promise.reject(new Error("bridge gone")) });
  assert.match((await run("sleep 1; echo once")).text, /goes on in the background/);
  assert.equal(list().length, 1);
  assert.equal((await told(1500)).length, 1);
});

test("its time limit also ends what its shell left printing", async (t) => {
  const { cwd, run } = setup(t, "bash-left-printing", { foregroundMs: 20_000 });
  const out = await run("(while true; do echo tick; sleep 0.02; done) & echo $! > pid", { timeout: 0.6 });
  assert.equal(out.isError, true);
  assert.match(out.text, /timed out after 0\.6 seconds/);
  const pid = Number(readFileSync(join(cwd, "pid"), "utf8"));
  for (const until = Date.now() + 2000; alive(pid) && Date.now() < until; ) await sleep(20);
  assert.equal(alive(pid), false);
});

test("a command that signals its own group keeps its exit code; one that cannot be started leaves nothing", async (t) => {
  const { dir, run } = setup(t, "bash-own-group", { foregroundMs: 20_000 });
  assert.match((await run("trap 'exit 5' TERM; kill 0; sleep 1")).text, /exited with code 5$/);
  assert.match((await run("kill 0; sleep 1")).text, /exited with code 143$/);
  assert.match((await run("kill -9 0")).text, /exited with code 137$/);
  assert.equal((await run("echo a\0b")).isError, true);
  assert.deepEqual(files(dir), []);
});

test("one that waited in the foreground for room gets the default time from when it is taken over", async (t) => {
  const { dir, jobs, root } = setup(t, "bash-late-adopt");
  const row = { id: "s1", userId: TEST_USER, cwd: root, status: "ready" } as unknown as Parameters<Jobs["adopt"]>[0];
  mkdirSync(dir, { recursive: true });
  const logPath = join(dir, "job_0000000c.log");
  const child = spawn("/bin/bash", wrapperArgs("sleep 20", logPath), { detached: true, stdio: "ignore" });
  const ranFor = 35 * 60_000;
  const job = jobs().adopt(row, { id: "job_0000000c", pid: child.pid!, command: "sleep 20", description: "", cwd: root, startedAt: Date.now() - ranFor });
  assert.ok(job && job.timeoutMs >= ranFor + 30 * 60_000);
  jobs().check();
  assert.equal(job.state, "running");
});
