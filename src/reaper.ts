// Automatic orphan process reaper for Gooko (`ps` and `lsof` on a Mac, /proc on Linux), by env cookie and session port-block ownership:
//   - Only this Gooko's: another one of the same account (a demo, a test run, a second GOOKO_HOME) has conversations
//     this database does not know. What a conversation starts carries the instance too (`conversationMark`), and a
//     process with a conversation but another instance, or none (from before the mark), is left alone.
//   - Reaps escaped background children (nohup/setsid dev servers, watchers, emulators) carrying `GOOKO_CONVERSATION=<id>`
//     or listening on a session's port range (`port .. port + PORT_SPAN - 1`) without another conversation's cookie. Every
//     Gooko hands out the same ports, so only the installed one (`isDefaultHome`) goes by the port alone, and only on a
//     Mac, which hides the environment of some programs. Linux shows it, and gives these ports out to any program.
//   - Triggered immediately on session archive, once on server startup (for archived/unknown sessions), and periodically
//     after 6 hours of session inactivity (never interrupting active turns, live Pi children, or managed `start.sh` runs).

import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { type GookoHome, instanceId, isDefaultHome } from "./home.ts";
import { linuxListening, linuxProcesses } from "./proc-linux.ts";
import { PORT_SPAN } from "./projects.ts";
import type { ConversationRow } from "./store.ts";

const execFileAsync = promisify(execFile);

export const IDLE_ORPHAN_TTL_MS = 6 * 60 * 60 * 1000;
export const REAP_INTERVAL_MS = 10 * 60 * 1000;
export const STARTUP_SWEEP_DELAY_MS = 15_000;

export interface ProcessEntry {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
  readonly conversationId?: string;
  /** The Gooko that started it (`instanceId`). */
  readonly instance?: string;
  readonly command: string;
  readonly isUpdater: boolean;
}

export interface ListeningSocket {
  readonly pid: number;
  readonly port: number;
}

export interface ReapedProcess {
  readonly pid: number;
  readonly conversationId?: string;
  readonly ports: readonly number[];
  readonly command: string;
}

export interface ReaperSystemPorts {
  /** Whether a listener on a session's port, with no cookie at all, is taken for the session's. */
  readonly goesByPort: boolean;
  readonly selfPid: number;
  readonly selfPpid: number;
  readonly listProcesses: () => Promise<ProcessEntry[]>;
  readonly listListening: () => Promise<ListeningSocket[]>;
  readonly signal: (pid: number, sig: NodeJS.Signals) => void;
  readonly isAlive: (pid: number) => boolean;
  readonly sleep: (ms: number) => Promise<void>;
}

const ENV_CONV_RE = /(?:^|\s)GOOKO_CONVERSATION=([^\s]+)/;
const ENV_INSTANCE_RE = /(?:^|\s)GOOKO_INSTANCE=([^\s]+)/;
const ENV_UPDATER_RE = /(?:^|\s)GOOKO_UPDATE_DETACHED=1(?:\s|$)/;
const PS_LINE_RE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/;
const LSOF_PORT_RE = /:(\d+)$/;

/** Parses `ps -xEww -u <uid> -o pid=,ppid=,pgid=,command=` output into process records with env markers. */
export function parsePsEnvOutput(stdout: string): ProcessEntry[] {
  const out: ProcessEntry[] = [];
  for (const line of stdout.split("\n")) {
    const match = PS_LINE_RE.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const pgid = Number(match[3]);
    const rest = match[4] ?? "";
    if (!Number.isSafeInteger(pid) || pid <= 1) continue;
    const convMatch = ENV_CONV_RE.exec(rest);
    const conversationId = convMatch?.[1] || undefined;
    const instance = ENV_INSTANCE_RE.exec(rest)?.[1];
    const isUpdater = ENV_UPDATER_RE.test(rest);
    // Keep only the leading command slice (env vars follow at the end of `ps -Eww` lines).
    const command = rest.slice(0, 160).trim();
    out.push({ pid, ppid, pgid, ...(conversationId ? { conversationId } : {}), ...(instance ? { instance } : {}), command, isUpdater });
  }
  return out;
}

/** Parses `lsof -nP -iTCP -sTCP:LISTEN -Fpn` output into `{ pid, port }` records. */
export function parseLsofListening(stdout: string): ListeningSocket[] {
  const out: ListeningSocket[] = [];
  const seen = new Set<string>();
  let currentPid: number | undefined;
  for (const line of stdout.split("\n")) {
    if (!line) continue;
    const tag = line[0];
    const value = line.slice(1);
    if (tag === "p") {
      const parsed = Number(value);
      currentPid = Number.isSafeInteger(parsed) && parsed > 1 ? parsed : undefined;
    } else if (tag === "n" && currentPid !== undefined) {
      const m = LSOF_PORT_RE.exec(value.trim());
      if (!m) continue;
      const port = Number(m[1]);
      if (!Number.isSafeInteger(port) || port <= 0) continue;
      const key = `${currentPid}:${port}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ pid: currentPid, port });
      }
    }
  }
  return out;
}

type ProcessReaders = Pick<ReaperSystemPorts, "goesByPort" | "listProcesses" | "listListening">;

const macReaders = (uid: string): ProcessReaders => ({
  goesByPort: true,
  async listProcesses() {
    try {
      const { stdout } = await execFileAsync("ps", ["-xEww", "-u", uid, "-o", "pid=,ppid=,pgid=,command="], {
        timeout: 10_000,
        maxBuffer: 32 << 20,
      });
      return parsePsEnvOutput(stdout);
    } catch {
      return [];
    }
  },
  async listListening() {
    try {
      const { stdout } = await execFileAsync("lsof", ["-a", "-u", uid, "-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"], {
        timeout: 10_000,
        maxBuffer: 16 << 20,
      });
      return parseLsofListening(stdout);
    } catch (error) {
      // lsof exits 1 when no sockets match, often still with empty stdout.
      const out = (error as { stdout?: unknown }).stdout;
      return typeof out === "string" && out ? parseLsofListening(out) : [];
    }
  },
});

/** Reads nothing, so reaps nothing, on any other system. */
function processReaders(): ProcessReaders {
  if (process.platform === "darwin") return macReaders(String(process.getuid?.() ?? ""));
  if (process.platform === "linux") return { goesByPort: false, listProcesses: async () => linuxProcesses(), listListening: async () => linuxListening() };
  return { goesByPort: false, listProcesses: async () => [], listListening: async () => [] };
}

export function defaultReaperPorts(): ReaperSystemPorts {
  return {
    selfPid: process.pid,
    selfPpid: process.ppid,
    ...processReaders(),
    signal(pid, sig) {
      try {
        process.kill(pid, sig);
      } catch {}
    },
    isAlive(pid) {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    },
    sleep,
  };
}

function isProtected(proc: ProcessEntry, ports: Pick<ReaperSystemPorts, "selfPid" | "selfPpid">, excludePgids: ReadonlySet<number>): boolean {
  if (proc.pid === ports.selfPid || proc.pid === ports.selfPpid) return true;
  if (proc.isUpdater) return true;
  if (excludePgids.has(proc.pgid) || excludePgids.has(proc.pid)) return true;
  return false;
}

/** Started by this conversation of the Gooko `instance`: the same id in another Gooko is another conversation. */
function startedBy(proc: ProcessEntry, conversationId: string, instance: string): boolean {
  return proc.conversationId === conversationId && proc.instance === instance;
}

/**
 * A listener on a conversation's port block is left alone when it carries the cookie of another conversation, or of
 * another Gooko: someone else started it there, and its own conversation's lifecycle stops it.
 */
function startedElsewhere(proc: ProcessEntry, conversationId: string, instance: string): boolean {
  return proc.conversationId !== undefined && !startedBy(proc, conversationId, instance);
}

/** Sends SIGTERM to `pids`, waits up to `graceMs` for clean exit, then escalates remaining survivors to SIGKILL. */
async function terminatePids(pids: readonly number[], ports: ReaperSystemPorts, graceMs = 3_000): Promise<void> {
  const targets = [...new Set(pids)].filter((pid) => pid > 1 && pid !== ports.selfPid && pid !== ports.selfPpid);
  if (targets.length === 0) return;
  for (const pid of targets) ports.signal(pid, "SIGTERM");
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    if (targets.every((pid) => !ports.isAlive(pid))) return;
    await ports.sleep(100);
  }
  for (const pid of targets) {
    if (ports.isAlive(pid)) ports.signal(pid, "SIGKILL");
  }
}

export interface ReapConversationOptions {
  readonly port?: number;
  readonly excludePgids?: readonly number[];
  readonly graceMs?: number;
  readonly ports?: ReaperSystemPorts;
}

/**
 * Reaps escaped background processes belonging to one conversation: anything carrying `GOOKO_CONVERSATION=<id>`
 * or listening on the session's port block (`port .. port + PORT_SPAN - 1`) without another conversation's cookie.
 */
export async function reapConversationOrphans(home: GookoHome, conversationId: string, options: ReapConversationOptions = {}): Promise<ReapedProcess[]> {
  const instance = instanceId(home);
  const ports = options.ports ?? defaultReaperPorts();
  const excluded = new Set(options.excludePgids ?? []);
  const [procs, sockets] = await Promise.all([ports.listProcesses(), options.port ? ports.listListening() : Promise.resolve([])]);
  const procByPid = new Map(procs.map((p) => [p.pid, p]));
  const portsByPid = new Map<number, number[]>();
  for (const s of sockets) {
    const list = portsByPid.get(s.pid) ?? [];
    list.push(s.port);
    portsByPid.set(s.pid, list);
  }

  const matched = new Map<number, ReapedProcess>();
  for (const proc of procs) {
    if (isProtected(proc, ports, excluded)) continue;
    if (startedBy(proc, conversationId, instance)) {
      matched.set(proc.pid, { pid: proc.pid, conversationId, ports: portsByPid.get(proc.pid) ?? [], command: proc.command });
    }
  }
  if (options.port && ports.goesByPort && isDefaultHome(home)) {
    const minPort = options.port;
    const maxPort = options.port + PORT_SPAN - 1;
    for (const s of sockets) {
      if (s.port < minPort || s.port > maxPort) continue;
      const proc = procByPid.get(s.pid);
      if (!proc || isProtected(proc, ports, excluded)) continue; // one the list has no line for could be anything
      if (startedElsewhere(proc, conversationId, instance)) continue;
      if (!matched.has(s.pid)) {
        matched.set(s.pid, { pid: s.pid, conversationId, ports: portsByPid.get(s.pid) ?? [s.port], command: proc.command });
      }
    }
  }

  const targets = [...matched.values()];
  if (targets.length === 0) return [];
  await terminatePids(
    targets.map((t) => t.pid),
    ports,
    options.graceMs ?? 3_000,
  );
  return targets;
}

export interface SweepDeps {
  readonly home: GookoHome;
  readonly listConversations: () => readonly Pick<ConversationRow, "id" | "kind" | "status" | "port" | "lastActivityAt" | "createdAt">[];
  readonly isBusy: (id: string) => boolean;
  readonly isManagedRunnerActive: (id: string) => boolean;
  readonly activePgids: () => readonly number[];
  readonly idleTtlMs?: number;
  readonly now?: () => number;
  readonly ports?: ReaperSystemPorts;
}

export interface SweepResult {
  readonly archivedOrUnknown: readonly ReapedProcess[];
  readonly idleSessions: ReadonlyMap<string, readonly ReapedProcess[]>;
}

/**
 * Sweeps two classes of orphaned processes in one cheap `ps` + `lsof` pass:
 * 1. Env-tagged processes (`GOOKO_CONVERSATION=<id>`) whose conversation is archived or unknown.
 * 2. Escaped processes of unarchived sessions idle for >= `idleTtlMs` (default 6 h) with no active turn or `start.sh`:
 *    their own cookie, or a listener on their port block that carries no other conversation's cookie.
 */
export async function sweepOrphanedProcesses(deps: SweepDeps): Promise<SweepResult> {
  const ports = deps.ports ?? defaultReaperPorts();
  const instance = instanceId(deps.home);
  const now = (deps.now ?? Date.now)();
  const idleTtlMs = deps.idleTtlMs ?? IDLE_ORPHAN_TTL_MS;
  const [procs, sockets] = await Promise.all([ports.listProcesses(), ports.listListening()]);
  // Conversations and live children are read after the process list: a conversation's row is written before its
  // child starts, so whatever `ps` saw belongs to a conversation known here (read first, a run started while `ps`
  // ran looked unknown and was stopped as it began).
  const conversations = deps.listConversations();
  const byId = new Map(conversations.map((c) => [c.id, c]));
  const excluded = new Set(deps.activePgids());
  const procByPid = new Map(procs.map((p) => [p.pid, p]));
  const portsByPid = new Map<number, number[]>();
  for (const s of sockets) {
    const list = portsByPid.get(s.pid) ?? [];
    list.push(s.port);
    portsByPid.set(s.pid, list);
  }

  const archivedOrUnknown: ReapedProcess[] = [];
  const idleMap = new Map<string, Map<number, ReapedProcess>>();

  // Pass 1: archived or unknown conversations carrying GOOKO_CONVERSATION=<id>.
  for (const proc of procs) {
    if (!proc.conversationId || proc.instance !== instance || isProtected(proc, ports, excluded)) continue;
    const conv = byId.get(proc.conversationId);
    if (!conv || conv.status === "archived") {
      archivedOrUnknown.push({ pid: proc.pid, conversationId: proc.conversationId, ports: portsByPid.get(proc.pid) ?? [], command: proc.command });
    }
  }

  // Pass 2: unarchived sessions idle for >= idleTtlMs without a busy turn or managed start.sh runner.
  for (const conv of conversations) {
    if (conv.kind !== "session" || conv.status === "archived") continue;
    if (deps.isBusy(conv.id) || deps.isManagedRunnerActive(conv.id)) continue;
    const lastActive = conv.lastActivityAt ?? conv.createdAt;
    if (now - lastActive < idleTtlMs) continue;

    const hit = new Map<number, ReapedProcess>();
    for (const proc of procs) {
      if (isProtected(proc, ports, excluded)) continue;
      if (startedBy(proc, conv.id, instance)) {
        hit.set(proc.pid, { pid: proc.pid, conversationId: conv.id, ports: portsByPid.get(proc.pid) ?? [], command: proc.command });
      }
    }
    if (conv.port && ports.goesByPort && isDefaultHome(deps.home)) {
      const minPort = conv.port;
      const maxPort = conv.port + PORT_SPAN - 1;
      for (const s of sockets) {
        if (s.port < minPort || s.port > maxPort) continue;
        const proc = procByPid.get(s.pid);
        if (!proc || isProtected(proc, ports, excluded)) continue;
        if (startedElsewhere(proc, conv.id, instance)) continue;
        if (!hit.has(s.pid)) {
          hit.set(s.pid, { pid: s.pid, conversationId: conv.id, ports: portsByPid.get(s.pid) ?? [s.port], command: proc.command });
        }
      }
    }
    if (hit.size > 0) idleMap.set(conv.id, hit);
  }

  const allPids = [...archivedOrUnknown.map((p) => p.pid), ...[...idleMap.values()].flatMap((m) => [...m.keys()])];
  if (allPids.length > 0) await terminatePids(allPids, ports);

  const idleSessions = new Map<string, readonly ReapedProcess[]>();
  for (const [id, map] of idleMap) idleSessions.set(id, [...map.values()]);

  return { archivedOrUnknown, idleSessions };
}

export interface ProcessReaperOptions extends SweepDeps {
  readonly draining: () => boolean;
  readonly signal: AbortSignal;
  readonly startupDelayMs?: number;
  readonly intervalMs?: number;
}

/** Starts the startup orphan sweep and the periodic 6h idle port reaper. */
export function startProcessReaper(options: ProcessReaperOptions): void {
  let running = false;
  const runTick = async () => {
    if (running || options.signal.aborted || options.draining()) return;
    running = true;
    try {
      await sweepOrphanedProcesses(options);
    } catch {
      // Best-effort maintenance: never crash the server.
    } finally {
      running = false;
    }
  };

  const startupTimer = setTimeout(() => void runTick(), options.startupDelayMs ?? STARTUP_SWEEP_DELAY_MS);
  startupTimer.unref();
  const interval = setInterval(() => void runTick(), options.intervalMs ?? REAP_INTERVAL_MS);
  interval.unref();
  options.signal.addEventListener(
    "abort",
    () => {
      clearTimeout(startupTimer);
      clearInterval(interval);
    },
    { once: true },
  );
}

interface GookoReaperContext {
  readonly store: { listConversations(includeArchived?: boolean): readonly ConversationRow[] };
  readonly host: { isBusy(id: string): boolean; pgid(id: string): number | undefined };
  readonly runner: { isRunning(id: string): boolean; pgid(id: string): number | undefined };
  /** Background commands (src/jobs/jobs.ts): theirs while they run, not orphans. */
  readonly jobs?: { pgids(): readonly number[] };
}

/** Process groups Gooko runs on purpose: conversations' Pi children, `start.sh` runners and background commands. */
export function gookoActivePgids(ctx: GookoReaperContext): number[] {
  const pgids: number[] = [...(ctx.jobs?.pgids() ?? [])];
  for (const conv of ctx.store.listConversations(true)) {
    const piPgid = ctx.host.pgid(conv.id);
    if (piPgid) pgids.push(piPgid);
    const runPgid = ctx.runner.pgid(conv.id);
    if (runPgid) pgids.push(runPgid);
  }
  return pgids;
}

/** Convenience wiring for Gooko's server lifecycle (startup sweep + 6 h idle port reaper). */
export function startGookoReaper(
  ctx: GookoReaperContext & { readonly home: GookoHome; readonly isDraining: () => boolean; readonly stopSignal: AbortSignal },
): void {
  startProcessReaper({
    home: ctx.home,
    listConversations: () => ctx.store.listConversations(true),
    isBusy: (id) => ctx.host.isBusy(id),
    isManagedRunnerActive: (id) => ctx.runner.isRunning(id),
    activePgids: () => gookoActivePgids(ctx),
    draining: ctx.isDraining,
    signal: ctx.stopSignal,
  });
}
