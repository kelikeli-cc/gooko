// Unit and real-process tests for automatic orphan process reaping (src/reaper.ts).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { userInfo } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { conversationMark, gookoHome, instanceId, isDefaultHome } from "../src/home.ts";
import {
  defaultReaperPorts,
  gookoActivePgids,
  IDLE_ORPHAN_TTL_MS,
  type ListeningSocket,
  type ProcessEntry,
  parseLsofListening,
  parsePsEnvOutput,
  type ReaperSystemPorts,
  reapConversationOrphans,
  sweepOrphanedProcesses,
} from "../src/reaper.ts";
import type { ConversationRow } from "../src/store.ts";

/** The installed Gooko, whose processes these are, and another one of the same account (a demo, a test run). */
const HOME = gookoHome({});
const OTHER = gookoHome({ GOOKO_HOME: "/Users/Shared/gooko-demo/en/gooko" });
const instance = instanceId(HOME);

function fakePorts(
  procs: ProcessEntry[],
  sockets: ListeningSocket[] = [],
): {
  ports: ReaperSystemPorts;
  signals: { pid: number; sig: NodeJS.Signals }[];
} {
  const alive = new Set(procs.map((p) => p.pid));
  const signals: { pid: number; sig: NodeJS.Signals }[] = [];
  const ports: ReaperSystemPorts = {
    selfPid: 99999,
    selfPpid: 99998,
    goesByPort: true,
    async listProcesses() {
      return procs;
    },
    async listListening() {
      return sockets;
    },
    signal(pid, sig) {
      signals.push({ pid, sig });
      if (sig === "SIGTERM" || sig === "SIGKILL") alive.delete(pid);
    },
    isAlive(pid) {
      return alive.has(pid);
    },
    async sleep() {},
  };
  return { ports, signals };
}

test("parsePsEnvOutput extracts GOOKO_CONVERSATION and updater markers", () => {
  const sample = [
    "  3045     1  3045 node astro.mjs preview --port 42200 PATH=/usr/bin GOOKO_CONVERSATION=sess-a GOOKO_INSTANCE=0123abcd HOME=/Users/x",
    " 38127     1 38127 node src/cli.ts update GOOKO_UPDATE_DETACHED=1 GOOKO_CONVERSATION=main_u1",
    " 42295     1 42295 /Applications/AltServer.app/Contents/MacOS/AltServer PATH=/usr/bin",
    "     1     0     1 /sbin/launchd",
  ].join("\n");
  const parsed = parsePsEnvOutput(sample);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0]?.pid, 3045);
  assert.equal(parsed[0]?.conversationId, "sess-a");
  assert.equal(parsed[0]?.instance, "0123abcd");
  assert.equal(parsed[0]?.isUpdater, false);
  assert.equal(parsed[1]?.pid, 38127);
  assert.equal(parsed[1]?.isUpdater, true);
  assert.equal(parsed[2]?.conversationId, undefined);
});

test("parseLsofListening parses -Fpn output and deduplicates pid:port pairs", () => {
  const sample = ["p3045", "n*:42200", "n[::]:42200", "p61400", "n127.0.0.1:42261", "n*:42260"].join("\n");
  assert.deepEqual(parseLsofListening(sample), [
    { pid: 3045, port: 42200 },
    { pid: 61400, port: 42261 },
    { pid: 61400, port: 42260 },
  ]);
});

test("reapConversationOrphans matches env cookie and port block while protecting updaters and excluded pgids", async () => {
  const procs: ProcessEntry[] = [
    { pid: 101, ppid: 1, pgid: 101, conversationId: "sess-1", instance, command: "node astro.mjs preview", isUpdater: false },
    { pid: 102, ppid: 1, pgid: 102, command: "node rspack serve (env stripped)", isUpdater: false },
    { pid: 103, ppid: 1, pgid: 103, conversationId: "sess-1", instance, command: "node src/cli.ts update", isUpdater: true },
    { pid: 104, ppid: 1, pgid: 104, conversationId: "sess-1", instance, command: "live pi child", isUpdater: false },
    { pid: 105, ppid: 1, pgid: 105, conversationId: "sess-other", instance, command: "other session server", isUpdater: false },
  ];
  const sockets: ListeningSocket[] = [
    { pid: 101, port: 42200 },
    { pid: 102, port: 42203 },
    { pid: 105, port: 42210 },
  ];
  const { ports, signals } = fakePorts(procs, sockets);
  const reaped = await reapConversationOrphans(HOME, "sess-1", { port: 42200, excludePgids: [104], ports });
  assert.deepEqual(
    reaped.map((r) => r.pid).sort((a, b) => a - b),
    [101, 102],
  );
  assert.deepEqual(
    signals.map((s) => s.pid).sort((a, b) => a - b),
    [101, 102],
  );
});

test("sweepOrphanedProcesses reaps archived/unknown and >=6h idle sessions while sparing active, recent, and managed runners", async () => {
  const now = 1_000_000_000_000;
  const procs: ProcessEntry[] = [
    { pid: 201, ppid: 1, pgid: 201, conversationId: "sess-archived", instance, command: "node astro preview", isUpdater: false },
    { pid: 202, ppid: 1, pgid: 202, conversationId: "sess-deleted", instance, command: "node old server", isUpdater: false },
    { pid: 203, ppid: 1, pgid: 203, conversationId: "sess-idle-old", instance, command: "node astro preview", isUpdater: false },
    { pid: 204, ppid: 1, pgid: 204, conversationId: "sess-recent", instance, command: "node vite preview", isUpdater: false },
    { pid: 205, ppid: 1, pgid: 205, conversationId: "sess-busy", instance, command: "node rspack serve", isUpdater: false },
    { pid: 206, ppid: 1, pgid: 206, conversationId: "sess-managed", instance, command: "start.sh server", isUpdater: false },
    { pid: 207, ppid: 1, pgid: 207, command: "user manual dev server", isUpdater: false },
  ];
  const sockets: ListeningSocket[] = [
    { pid: 203, port: 42220 },
    { pid: 207, port: 3000 },
  ];
  const { ports, signals } = fakePorts(procs, sockets);
  const result = await sweepOrphanedProcesses({
    home: HOME,
    listConversations: () => [
      { id: "sess-archived", kind: "session", status: "archived", port: 42200, lastActivityAt: now - 10_000, createdAt: now - 10_000 },
      {
        id: "sess-idle-old",
        kind: "session",
        status: "ready",
        port: 42220,
        lastActivityAt: now - IDLE_ORPHAN_TTL_MS - 1_000,
        createdAt: now - IDLE_ORPHAN_TTL_MS - 1_000,
      },
      { id: "sess-recent", kind: "session", status: "ready", port: 42230, lastActivityAt: now - 60_000, createdAt: now - 60_000 },
      {
        id: "sess-busy",
        kind: "session",
        status: "ready",
        port: 42240,
        lastActivityAt: now - IDLE_ORPHAN_TTL_MS - 1_000,
        createdAt: now - IDLE_ORPHAN_TTL_MS - 1_000,
      },
      {
        id: "sess-managed",
        kind: "session",
        status: "ready",
        port: 42250,
        lastActivityAt: now - IDLE_ORPHAN_TTL_MS - 1_000,
        createdAt: now - IDLE_ORPHAN_TTL_MS - 1_000,
      },
    ],
    isBusy: (id) => id === "sess-busy",
    isManagedRunnerActive: (id) => id === "sess-managed",
    activePgids: () => [206],
    now: () => now,
    ports,
  });

  assert.deepEqual(
    result.archivedOrUnknown.map((p) => p.pid).sort((a, b) => a - b),
    [201, 202],
  );
  assert.deepEqual(
    [...(result.idleSessions.get("sess-idle-old") ?? [])].map((p) => p.pid),
    [203],
  );
  assert.equal(result.idleSessions.has("sess-recent"), false);
  assert.equal(result.idleSessions.has("sess-busy"), false);
  assert.equal(result.idleSessions.has("sess-managed"), false);
  assert.deepEqual(
    signals.map((s) => s.pid).sort((a, b) => a - b),
    [201, 202, 203],
  );
});

test("a listener on a session's port block started by another conversation is not reaped with that session", async () => {
  const now = 1_000_000_000_000;
  const procs: ProcessEntry[] = [
    { pid: 401, ppid: 1, pgid: 401, conversationId: "sess-new", instance, command: "python serve.py 42250", isUpdater: false },
    { pid: 402, ppid: 1, pgid: 402, conversationId: "main_u2", instance, command: "node astro preview", isUpdater: false },
    { pid: 403, ppid: 1, pgid: 403, command: "node vite (env stripped)", isUpdater: false },
  ];
  const sockets: ListeningSocket[] = [
    { pid: 401, port: 42250 },
    { pid: 402, port: 42251 },
    { pid: 403, port: 42252 },
  ];
  const idle = now - IDLE_ORPHAN_TTL_MS - 1_000;
  const conversations: Pick<ConversationRow, "id" | "kind" | "status" | "port" | "lastActivityAt" | "createdAt">[] = [
    { id: "sess-old", kind: "session", status: "ready", port: 42250, lastActivityAt: idle, createdAt: idle },
    { id: "sess-new", kind: "session", status: "ready", port: 42310, lastActivityAt: now, createdAt: now },
    { id: "main_u2", kind: "main", status: "ready", port: 42320, lastActivityAt: now, createdAt: now },
  ];

  const swept = fakePorts(procs, sockets);
  const result = await sweepOrphanedProcesses({
    home: HOME,
    listConversations: () => conversations,
    isBusy: () => false,
    isManagedRunnerActive: () => false,
    activePgids: () => [],
    now: () => now,
    ports: swept.ports,
  });
  assert.deepEqual(
    [...(result.idleSessions.get("sess-old") ?? [])].map((p) => p.pid),
    [403],
  );
  assert.deepEqual(
    swept.signals.map((s) => s.pid),
    [403],
  );

  const archived = fakePorts(procs, sockets);
  const reaped = await reapConversationOrphans(HOME, "sess-old", { port: 42250, ports: archived.ports });
  assert.deepEqual(
    reaped.map((r) => r.pid),
    [403],
  );
});

test("sweepOrphanedProcesses spares a child whose conversation started while the process list was being read", async () => {
  const now = 1_000_000_000_000;
  const procs: ProcessEntry[] = [{ pid: 301, ppid: 1, pgid: 301, conversationId: "run-scout-1", instance, command: "node pi --mode rpc", isUpdater: false }];
  const { ports, signals } = fakePorts(procs);
  const conversations: Pick<ConversationRow, "id" | "kind" | "status" | "port" | "lastActivityAt" | "createdAt">[] = [];
  const pgids: number[] = [];
  // A background run writes its row and starts its child while `ps` is still running.
  const listProcesses = ports.listProcesses;
  const racing: ReaperSystemPorts = {
    ...ports,
    async listProcesses() {
      conversations.push({ id: "run-scout-1", kind: "run", status: "ready", port: null, lastActivityAt: now, createdAt: now });
      pgids.push(301);
      return listProcesses();
    },
  };
  const result = await sweepOrphanedProcesses({
    home: HOME,
    listConversations: () => conversations,
    isBusy: () => false,
    isManagedRunnerActive: () => false,
    activePgids: () => pgids,
    now: () => now,
    ports: racing,
  });
  assert.deepEqual(result.archivedOrUnknown, []);
  assert.deepEqual(signals, []);
});

test("an emulator a session booted carries its cookie and goes with the session; one the person started stays", async () => {
  const procs: ProcessEntry[] = [
    { pid: 301, ppid: 1, pgid: 301, conversationId: "sess-1", instance, command: "qemu-system-aarch64 -avd pixel_api35", isUpdater: false },
    { pid: 303, ppid: 1, pgid: 303, command: "qemu-system-aarch64 -avd manual_dev", isUpdater: false },
  ];
  const { ports, signals } = fakePorts(procs);
  const reaped = await reapConversationOrphans(HOME, "sess-1", { ports, graceMs: 0 });
  assert.deepEqual(
    reaped.map((p) => p.pid),
    [301],
  );
  assert.equal(
    signals.some((s) => s.pid === 303),
    false,
  );
});

test("reapConversationOrphans terminates a real detached child carrying GOOKO_CONVERSATION", async () => {
  const tag = `reaper-live-test-${process.pid}-${Date.now()}`;
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, ...conversationMark(HOME, tag) },
  });
  assert.ok(child.pid);
  try {
    // Let the child initialize so ps sees its environment.
    await new Promise((r) => setTimeout(r, 150));
    const reaped = await reapConversationOrphans(HOME, tag, { graceMs: 1_500 });
    assert.ok(reaped.some((r) => r.pid === child.pid));
    let stillAlive = true;
    try {
      process.kill(child.pid, 0);
    } catch {
      stillAlive = false;
    }
    assert.equal(stillAlive, false);
  } finally {
    try {
      process.kill(child.pid, "SIGKILL");
    } catch {}
  }
});

test("a dev server left on a session's port without its cookie is found by that port and stopped", async () => {
  const env = { ...process.env };
  delete env.GOOKO_CONVERSATION;
  const code = 'require("node:net").createServer().listen(0, "127.0.0.1", function () { console.log(this.address().port); })';
  const child = spawn(process.execPath, ["-e", code], { detached: true, stdio: ["ignore", "pipe", "ignore"], env });
  const ended = new Promise((resolve) => child.once("exit", resolve));
  try {
    const port = await new Promise<number>((resolve) => child.stdout.once("data", (chunk) => resolve(Number(String(chunk).trim()))));
    // The ports beside this one may be another app's on the machine that runs the test: only the child is looked at.
    const real = defaultReaperPorts();
    const listListening = async () => (await real.listListening()).filter((s) => s.pid === child.pid);
    const id = `reaper-port-test-${process.pid}`;
    // Linux gives such a port out to any program, and shows whose a process is: nothing is stopped for its port there.
    if (process.platform === "linux")
      assert.deepEqual(await reapConversationOrphans(HOME, id, { port, graceMs: 1_500, ports: { ...real, listListening } }), []);
    const reaped = await reapConversationOrphans(HOME, id, { port, graceMs: 1_500, ports: { ...real, listListening, goesByPort: true } });
    assert.ok(reaped.some((r) => r.pid === child.pid && r.ports.includes(port)));
    await ended;
  } finally {
    try {
      process.kill(child.pid!, "SIGKILL");
    } catch {}
  }
});

test("Gooko's own process groups are left alone: Pi children, start.sh runners and background commands", () => {
  const rows = [{ id: "a" }, { id: "b" }] as ConversationRow[];
  const pgids = gookoActivePgids({
    store: { listConversations: () => rows },
    host: { isBusy: () => false, pgid: (id) => (id === "a" ? 101 : undefined) },
    runner: { isRunning: () => false, pgid: (id) => (id === "b" ? 202 : undefined) },
    jobs: { pgids: () => [303, 304] },
  });
  assert.deepEqual(pgids.sort(), [101, 202, 303, 304]);
});

test("a listener that the process list does not have is not stopped for its port", async () => {
  // It started, or ended, between the two reads: its number says nothing of what it is now.
  const { ports, signals } = fakePorts([], [{ pid: 601, port: 42200 }]);
  assert.deepEqual(await reapConversationOrphans(HOME, "sess-1", { port: 42200, ports }), []);
  assert.deepEqual(signals, []);
});

test("a server run with a HOME of its own is not taken for the installed one", () => {
  const before = process.env.HOME;
  try {
    process.env.HOME = "/tmp/smoke";
    assert.equal(isDefaultHome(gookoHome({})), false);
  } finally {
    process.env.HOME = before;
  }
  assert.equal(isDefaultHome(gookoHome({ GOOKO_HOME: `${join(userInfo().homedir, ".gooko")}/` })), true);
});

test("a second Gooko leaves the first one's processes alone, at its startup sweep and when it archives a conversation of the same name", async () => {
  const first = { instance, isUpdater: false, ppid: 1 };
  const procs: ProcessEntry[] = [
    { ...first, pid: 501, pgid: 501, conversationId: "main_u1", command: "node pi --mode rpc" },
    { ...first, pid: 502, pgid: 502, conversationId: "s1", command: "/bin/bash gooko-job" },
    // Started by a Gooko from before the mark: nobody can say whose it is.
    { pid: 503, ppid: 1, pgid: 503, conversationId: "main_u1", command: "node pi --mode rpc", isUpdater: false },
    { pid: 504, ppid: 1, pgid: 504, conversationId: "s1", command: "node vite", isUpdater: false },
    // A dev server that shows no environment, on a port both hand out.
    { pid: 505, ppid: 1, pgid: 505, command: "python3 -m http.server", isUpdater: false },
    { pid: 506, ppid: 1, pgid: 506, conversationId: "gone", instance: instanceId(OTHER), command: "node left-over", isUpdater: false },
  ];
  const sockets: ListeningSocket[] = [
    { pid: 502, port: 42000 },
    { pid: 504, port: 42001 },
    { pid: 505, port: 42002 },
  ];
  const swept = fakePorts(procs, sockets);
  await sweepOrphanedProcesses({
    home: OTHER,
    listConversations: () => [{ id: "s1", kind: "session", status: "ready", port: 42000, lastActivityAt: 0, createdAt: 0 }],
    isBusy: () => false,
    isManagedRunnerActive: () => false,
    activePgids: () => [],
    ports: swept.ports,
  });
  assert.deepEqual(
    swept.signals.map((s) => s.pid),
    [506],
    "only what it started itself",
  );

  const archived = fakePorts(procs, sockets);
  assert.deepEqual(await reapConversationOrphans(OTHER, "s1", { port: 42000, ports: archived.ports }), []);
  assert.deepEqual(archived.signals, []);
});

test("a real command of another Gooko outlives the archiving of a conversation with the same id", async () => {
  const id = `reaper-two-homes-${process.pid}`;
  const child = spawn(process.execPath, ["-e", "console.log(1); setInterval(() => {}, 1000)"], {
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, ...conversationMark(OTHER, id) },
  });
  const ended = new Promise((resolve) => child.once("exit", resolve));
  try {
    await new Promise((resolve) => child.stdout.once("data", resolve));
    assert.deepEqual(await reapConversationOrphans(HOME, id, { graceMs: 1_500 }), []);
    const reaped = await reapConversationOrphans(OTHER, id, { graceMs: 1_500 });
    assert.deepEqual(
      reaped.map((r) => r.pid),
      [child.pid],
    );
    await ended;
  } finally {
    try {
      process.kill(child.pid!, "SIGKILL");
    } catch {}
  }
});
