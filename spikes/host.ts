// Idle reclaim, process cap and running-session cap of the conversation host (small limits, no server).
//   node spikes/host.ts
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConversationHost } from "../src/conversations.ts";
import { ensurePersonPiDir } from "../src/gooko/person.ts";
import { type GookoHome, gookoHome, prepareHome } from "../src/home.ts";
import type { ServerMessage } from "../src/protocol.ts";
import { Store } from "../src/store.ts";
import { check, summary } from "./lib.ts";

// People live in a throwaway root (their Pi folder links to Gooko's login); sessions stay in ~/.gooko/sessions.
const home: GookoHome = { ...gookoHome(), root: mkdtempSync(join(tmpdir(), "gooko-p1-host-root-")) };
prepareHome(home);
const dir = mkdtempSync(join(tmpdir(), "gooko-p1-host-"));
const store = new Store(join(dir, "app.sqlite"));
const host = new ConversationHost(home, store, { model: "anthropic/claude-sonnet-5-5", idleMs: 8000, maxProcesses: 2, maxRunningSessions: 1 });
const owner = store.accounts.owner().id;
ensurePersonPiDir(home, owner);
const run = Date.now().toString(36);
const ids = ["a", "b", "c"].map((n) => `p1-${run}-${n}`);
const cwds = new Map<string, string>();
for (const id of ids) {
  const repo = mkdtempSync(join(tmpdir(), `gooko-p1-${id}-`));
  cwds.set(id, realpathSync(repo));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  host.create(id, "session", repo, id, owner);
}
const [a, b, c] = ids as [string, string, string];

const states = new Map<string, { running: boolean; streaming: boolean }>();
const settledOnce = new Map<string, () => void>();
for (const id of ids) {
  host.subscribe(id, (message: ServerMessage) => {
    if (message.t === "snapshot" || message.t === "state") states.set(id, message.state);
    if (message.t === "live" && (message.event as { type: string }).type === "agent_settled") settledOnce.get(id)?.();
  });
}
const settled = (id: string) => new Promise<void>((resolve) => settledOnce.set(id, resolve));
const running = () => ids.filter((id) => states.get(id)?.running).length;
let key = 0;
const send = (id: string, message: string) => host.command(`k${key++}`, id, { type: "prompt", message });

// 1. One session of a person running at a time (cap 1): a second session's prompt waits, then runs after the first.
const aDone = settled(a);
const first = await send(a, "Write about 150 words on rivers. No tools.");
check("first session accepted", first.t === "ack" && first.status === "accepted");
const bDone = settled(b);
const second = await host.command(`k${key++}`, b, { type: "prompt", message: "Reply OK." }, undefined, undefined, true);
check("second session answered at once and left waiting", second.t === "ack" && second.status === "accepted" && !host.isRunning(b));
await aDone;
await bDone;
check("second session ran after the first finished", store.commandState(`k${key - 1}`)?.state === "sent");

// 2. Process cap 2: starting a third conversation stops the least recently used idle one.
check("two processes alive", running() === 2, `${running()}`);
const cDone = settled(c);
const fourth = await send(c, "Reply OK.");
await cDone;
check("third conversation started", fourth.t === "ack" && fourth.status === "accepted");
check(
  "still at most two processes, the oldest idle one stopped",
  running() <= 2 && !states.get(a)?.running,
  `alive ${running()}, a running ${states.get(a)?.running}`,
);

// 3. Idle reclaim: after the idle time every process is stopped; a new message resumes the conversation.
await new Promise((resolve) => setTimeout(resolve, 10_000));
check("idle processes reclaimed", running() === 0, `${running()} alive`);
const bAgain = settled(b);
const resumed = await send(b, "Without tools: what did I ask you before? One short line.");
await bAgain;
check("a reclaimed conversation resumes on the next message", resumed.t === "ack" && resumed.status === "accepted" && states.get(b)?.running === true);

// 4. Cap of one process: prompts for a cold conversation and the warm idle one at once never leave two children of
// one conversation (the warm one has queued work, so it is not reclaimed; the cold one waits for capacity).
await host.drainAll();
const solo = new ConversationHost(home, store, { model: "anthropic/claude-sonnet-5-5", idleMs: 60_000, maxProcesses: 1, maxRunningSessions: 3 });
// Pi children run in their conversation's directory (Pi renames its process, so the arguments are not visible).
const childPids = (id: string) => {
  const out = execFileSync("lsof", ["-a", "-d", "cwd", "-u", String(process.getuid?.()), "-Fpn"], { encoding: "utf8" });
  const pids = new Set<string>();
  let pid = "";
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) pid = line.slice(1);
    else if (line.startsWith("n") && line.slice(1) === cwds.get(id) && pid !== String(process.pid)) pids.add(pid);
  }
  return [...pids];
};
const parentOf = (pid: string) => {
  try {
    return execFileSync("ps", ["-o", "ppid=", "-p", pid], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
};
// Pi children only: what they start in the same folder (stdio MCP servers, tools) has a Pi child as its parent.
const children = (id: string) => {
  const pids = childPids(id);
  return pids.filter((pid) => !pids.includes(parentOf(pid))).length;
};
/** What runs in a conversation's folder (for the failure detail). */
const described = (id: string) =>
  childPids(id)
    .map((pid) => {
      try {
        return `${pid} ppid=${execFileSync("ps", ["-o", "ppid=,command=", "-p", pid], { encoding: "utf8" }).trim().slice(0, 140)}`;
      } catch {
        return `${pid} (gone)`;
      }
    })
    .join(" | ");
let soloKey = 0;
const soloSend = (id: string, message: string) => solo.command(`s${soloKey++}`, id, { type: "prompt", message });
await soloSend(a, "Reply OK.");
await new Promise((resolve) => setTimeout(resolve, 15_000));
const [cold, warm] = await Promise.all([soloSend(c, "Reply OK."), soloSend(a, "Reply OK again.")]);
await new Promise((resolve) => setTimeout(resolve, 20_000));
check("the warm conversation's prompt was accepted", warm.t === "ack" && warm.status === "accepted", warm.t === "ack" ? warm.error : "");
check(
  "the cold one was refused for capacity or started after the other stopped",
  cold.t === "ack" && (cold.status === "accepted" || /在运行/.test(cold.error ?? "")),
  cold.t === "ack" ? `${cold.status} ${cold.error ?? ""}` : "",
);
check(
  "never two children for one conversation (the warm one alive, once)",
  children(a) === 1 && children(c) <= 1,
  `a ${children(a)}, c ${children(c)}: ${described(a)}`,
);
await solo.drainAll();
summary();
process.exit();
