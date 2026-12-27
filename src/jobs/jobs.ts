// Background commands (`start_job`, `job_status`, `stop_job`): a conversation's shell command that outlives its turn,
// its Pi process and Gooko's own restarts, and wakes the conversation when it ends.
//
// - The server starts it, detached (a process group of its own), with the environment of the conversation's Pi. Its
//   output goes straight into a log file (no pipe a restart would break), and a thin wrapper writes its exit code to a
//   file next to it. A restarted server finds it by its record, checks the process is still the one it started (its
//   command line names the job's exit file: macOS does not show a system binary's environment to `ps -E`) and goes
//   on watching.
// - It carries GOOKO_CONVERSATION: archiving the conversation stops it (src/reaper.ts); while it runs, the reaper's
//   idle sweep leaves its process group alone (`pgids`).
// - The bash tool runs its commands the same way and hands over one that takes long (`adopt`): from then on it is a job
//   like any other (extensions/bash-to-background.ts).
// - When it ends it wakes the conversation as the system, with its exit code and last lines. Several ending within a
//   few seconds go in one message; a conversation in the middle of a turn gets it once that turn ends.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { BackgroundClaim, BackgroundSource } from "../background/source.ts";
import { clientError } from "../client-errors.ts";
import type { ConversationHost } from "../conversations.ts";
import { conversationMark, type GookoHome } from "../home.ts";
import { personDir } from "../people.ts";
import type { BackgroundJobInfo } from "../protocol.ts";
import { isConversationId } from "../shared/conversation-ids.ts";
import type { ConversationRow, Store } from "../store.ts";
import { commandGroups, exitPath, isAlive, isJobProcess, JOB_ID, logTail, MAX_LOG_BYTES, readExit, recordPath, signalGroup, wrapperArgs } from "./command.ts";
import { buildJobsEndedMessage, formatDuration, jobOutcomeDetail } from "./format.ts";

export type JobState = "running" | "exited" | "stopped" | "timed_out" | "lost";
export type JobNotify = "on_complete" | "on_failure" | "none";

export interface JobRecord {
  readonly id: string;
  readonly userId: string;
  readonly conversationId: string;
  readonly description: string;
  readonly command: string;
  readonly cwd: string;
  readonly logPath: string;
  readonly pid: number;
  readonly startedAt: number;
  readonly timeoutMs: number;
  readonly notify: JobNotify;
  /** Names of the secrets in its environment (its output reaches the log redacted). */
  readonly secrets?: readonly string[];
  state: JobState;
  exitCode?: number;
  endedAt?: number;
  /** Why it was stopped or lost, in words for the model. */
  reason?: string;
  /** Its conversation was told it ended, or needs no telling. */
  told?: boolean;
  /** Claimed by `BackgroundPump` for delivery; turns into `told = true` once its custom message lands in `entries`. */
  claimed?: boolean;
  /** The tool call whose result carries the news instead of a message: told once the model has read that result. */
  claimedCall?: string;
  /** When the message saying it ended landed in its conversation. */
  noticeAt?: number;
}

/** A command the bash tool started and that still runs. */
export interface AdoptJob {
  readonly id: string;
  readonly pid: number;
  readonly command: string;
  readonly description: string;
  readonly cwd: string;
  readonly startedAt: number;
  /** From its start; without one, the default of start_job from now. */
  readonly timeoutMs?: number;
}

export interface StartJob {
  readonly command: string;
  readonly description: string;
  readonly cwd?: string;
  readonly timeoutMinutes?: number;
  readonly notify?: JobNotify;
}

/** A secret the conversation may use, resolved for one command (src/vault/secrets.ts `resolveForExecution`). */
export interface JobSecret {
  readonly name: string;
  readonly value: string;
}

export interface JobsDeps {
  readonly home: GookoHome;
  readonly store: Store;
  readonly host: Pick<ConversationHost, "launchEnv" | "isRunning">;
  readonly now?: () => number;
  /** Whether Gooko holds new work, about to restart. */
  readonly held?: () => boolean;
  readonly pollMs?: number;
  /** How long to wait for others ending too before waking a conversation. */
  readonly mergeMs?: number;
  /** Whether the live process `pid` is the job with this log (after a restart: pids get reused). */
  readonly isJob?: (pid: number, logPath: string) => boolean;
  /** Called whenever a conversation's running or pending job count changes (so clients update header pills). */
  readonly onChange?: (conversationId: string) => void;
  /** Notifies `BackgroundPump` that finished jobs are waiting to be claimed for `conversationId`. */
  readonly onPoke?: (conversationId: string) => void;
}

/** Counts those started with start_job and those the bash tool handed over. */
export const MAX_RUNNING_PER_CONVERSATION = 10;
export const DEFAULT_TIMEOUT_MINUTES = 30;
export const MAX_TIMEOUT_MINUTES = 8 * 60;
const POLL_MS = 2000;
const KILL_AFTER_MS = 5000;
const MERGE_MS = 5000;
/** Ended jobs, their logs too, are kept this long, and at most this many per conversation. */
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const KEEP_PER_CONVERSATION = 30;
/** A log with no record is of a command the bash tool ran, whose Pi died before it could remove it. */
const KEEP_UNRECORDED_MS = 24 * 60 * 60 * 1000;
/** The wrapper of `wrapperArgs`, its output through the filter that redacts its secrets (src/jobs/redact-log.ts): node and the filter's path
 * come before the exit file, still the last argument (what a restarted server knows it by). */
const REDACTED_WRAPPER =
  '/bin/bash -c "$1" 2>&1 | /usr/bin/env -u NODE_OPTIONS -u NODE_PATH "$2" "$3"; code=${PIPESTATUS[0]}; printf "%s\\n" "$code" > "$4.tmp" && mv -f "$4.tmp" "$4"';
const REDACT_LOG = fileURLToPath(new URL("./redact-log.ts", import.meta.url));
const STOPPED_BY_REQUEST = "stopped with stop_job";
const STOPPED_BY_ARCHIVE = "its conversation was archived";

export class Jobs implements BackgroundSource {
  readonly intent = "job" as const;
  readonly #deps: JobsDeps;
  readonly #now: () => number;
  readonly #jobs = new Map<string, JobRecord>();
  readonly #mergeDueAt = new Map<string, number>();
  /** Process groups asked to end that get SIGKILL if still there (at once when the server stops). */
  readonly #ending = new Set<number>();
  #poll: NodeJS.Timeout | undefined;
  #stopped = false;

  constructor(deps: JobsDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
  }

  /** Picks up the jobs of the server before this one and starts watching, until `signal` (the server stopping). */
  start(signal?: AbortSignal, options?: { readonly deferInitialPoke?: boolean }): void {
    signal?.addEventListener("abort", () => this.stop(), { once: true });
    this.#load(options?.deferInitialPoke === true);
    this.#poll = setInterval(() => this.check(), this.#deps.pollMs ?? POLL_MS);
    this.#poll.unref();
    if (!options?.deferInitialPoke) this.check();
  }

  /** Stops watching. The commands go on: the next server picks them up. */
  stop(): void {
    this.#stopped = true;
    this.#mergeDueAt.clear();
    if (this.#poll) clearInterval(this.#poll);
    for (const group of this.#ending) signalGroup(group, "SIGKILL");
    this.#ending.clear();
  }

  /** Whether a turn's wait for a command is to end (`waitForEnd`): Gooko restarts, or the turn is over. */
  waitOver(conversationId: string): boolean {
    return this.#stopped || this.#deps.held?.() === true || !this.#deps.host.isRunning(conversationId);
  }

  /** Process groups of the commands running now (the reaper leaves them alone). */
  pgids(conversationId?: string): number[] {
    return [...this.#jobs.values()]
      .filter((job) => job.state === "running" && (conversationId === undefined || job.conversationId === conversationId))
      .map((job) => job.pid);
  }

  run(row: ConversationRow, input: StartJob, secrets: readonly JobSecret[] = []): JobRecord {
    const command = input.command.trim();
    const description = input.description.trim().replace(/\s+/g, " ").slice(0, 120);
    if (!command) throw clientError("command is empty", "命令为空");
    if (!description) throw clientError("description is empty: say in a few words what the command does", "缺少 description：用几个字说明命令做什么");
    if (this.#ofConversation(row.id).filter((job) => job.state === "running").length >= MAX_RUNNING_PER_CONVERSATION)
      throw clientError(
        `${MAX_RUNNING_PER_CONVERSATION} background commands already run here: wait for one or stop one first`,
        `这里已有 ${MAX_RUNNING_PER_CONVERSATION} 个后台命令在运行，请等一个结束或先停掉一个`,
        "conflict",
      );
    const env = this.#deps.host.launchEnv(row.id);
    if (!env) throw clientError("This conversation is not running", "这个对话没有在运行", "conflict");
    const base = row.cwd ?? env.HOME ?? "/";
    const cwd = input.cwd?.trim() ? (isAbsolute(input.cwd.trim()) ? input.cwd.trim() : resolve(base, input.cwd.trim())) : base;
    if (!isDirectory(cwd)) throw clientError(`Not a folder: ${cwd}`, `不是文件夹：${cwd}`);
    const minutes = Math.min(MAX_TIMEOUT_MINUTES, Math.max(1, Math.round(input.timeoutMinutes ?? DEFAULT_TIMEOUT_MINUTES)));
    const dir = jobsDir(this.#deps.home, row.userId, row.id);
    mkdirSync(dir, { recursive: true });
    const id = `job_${randomBytes(4).toString("hex")}`;
    const logPath = join(dir, `${id}.log`);
    const out = openSync(logPath, "a");
    let pid: number | undefined;
    try {
      const argv = secrets.length
        ? ["-c", REDACTED_WRAPPER, "gooko-job", command, process.execPath, REDACT_LOG, exitPath(logPath)]
        : wrapperArgs(command, logPath);
      const named = secrets.length
        ? { ...Object.fromEntries(secrets.map((s) => [s.name, s.value])), GOOKO_JOB_SECRETS: secrets.map((s) => s.name).join(",") }
        : {};
      const child = spawn("/bin/bash", argv, {
        cwd,
        // Its conversation's mark, whatever the environment had: archiving and the reaper find it by it.
        env: { ...env, ...named, ...conversationMark(this.#deps.home, row.id), GOOKO_JOB_ID: id },
        detached: true,
        stdio: ["ignore", out, out],
      });
      child.on("error", () => undefined);
      child.unref();
      pid = child.pid;
    } finally {
      closeSync(out);
    }
    if (!pid) {
      rmSync(logPath, { force: true });
      throw clientError("The command could not be started", "命令没能启动");
    }
    const job: JobRecord = {
      id,
      userId: row.userId,
      conversationId: row.id,
      description,
      command,
      cwd,
      logPath,
      pid,
      startedAt: this.#now(),
      timeoutMs: minutes * 60_000,
      notify: input.notify ?? "on_complete",
      ...(secrets.length ? { secrets: secrets.map((s) => s.name) } : {}),
      state: "running",
    };
    this.#jobs.set(id, job);
    this.#save(job);
    this.#prune(row.id);
    this.#deps.onChange?.(row.id);
    return job;
  }

  /**
   * Takes over a command the bash tool of this conversation's Pi started, as it runs. Undefined when it stays there: too
   * many run already, it has just ended, or it is not one of this conversation's. Once this returned the job, its end
   * is told here and nowhere else.
   */
  adopt(row: ConversationRow, input: AdoptJob): JobRecord | undefined {
    if (this.#stopped || row.status === "archived" || !JOB_ID.test(input.id) || this.#jobs.has(input.id)) return undefined;
    if (!Number.isInteger(input.pid) || input.pid <= 1) return undefined;
    if (this.#ofConversation(row.id).filter((job) => job.state === "running").length >= MAX_RUNNING_PER_CONVERSATION) return undefined;
    const logPath = join(jobsDir(this.#deps.home, row.userId, row.id), `${input.id}.log`);
    if (readExit(logPath) !== undefined || !(this.#deps.isJob ?? isJobProcess)(input.pid, logPath)) return undefined;
    const now = this.#now();
    const startedAt = Math.min(now, input.startedAt);
    const command = input.command.trim();
    const job: JobRecord = {
      id: input.id,
      userId: row.userId,
      conversationId: row.id,
      description: (input.description.trim() || command).replace(/\s+/g, " ").slice(0, 120),
      command,
      cwd: input.cwd,
      logPath,
      pid: input.pid,
      startedAt,
      timeoutMs: Math.min(MAX_TIMEOUT_MINUTES * 60_000, input.timeoutMs ?? now - startedAt + DEFAULT_TIMEOUT_MINUTES * 60_000),
      notify: "on_complete",
      state: "running",
    };
    this.#save(job);
    this.#jobs.set(job.id, job);
    this.#prune(row.id);
    this.#deps.onChange?.(row.id);
    return job;
  }

  /** Number of currently running background commands owned by this conversation's person. */
  runningCount(row: ConversationRow): number {
    let count = 0;
    for (const job of this.#jobs.values()) {
      if (job.conversationId === row.id && job.userId === row.userId && job.state === "running") count += 1;
    }
    return count;
  }

  /** Number of finished background commands waiting to be handed to the model (deferred while busy or awaiting input). */
  pendingCount(row: ConversationRow): number {
    let count = 0;
    for (const job of this.#jobs.values()) {
      if (job.conversationId === row.id && job.userId === row.userId && job.state !== "running" && !job.told) count += 1;
    }
    return count;
  }

  /** Whether the end of a command is sure to start this conversation's next turn (a server kept with `on_failure` is not waited for). */
  awaited(row: ConversationRow): boolean {
    return this.list(row).some((job) => (job.state === "running" ? job.notify === "on_complete" : !job.told));
  }

  /** Every running job, then up to six in all with those pending delivery and those that ended in the last 10 min. */
  listForClient(row: ConversationRow): BackgroundJobInfo[] {
    const now = this.#now();
    const recentCutoff = now - 10 * 60_000;
    const mine = this.list(row).filter((job) => job.state === "running" || !job.told || (job.endedAt ?? job.startedAt) >= recentCutoff);
    const rank = (j: JobRecord) => (j.state === "running" ? 0 : !j.told ? 1 : 2);
    mine.sort((a, b) => rank(a) - rank(b) || b.startedAt - a.startedAt);
    return mine.slice(0, Math.max(6, mine.filter((job) => job.state === "running").length)).map((job) => {
      const tail = logTail(job.logPath, 10, 1200);
      return {
        id: job.id,
        description: job.description,
        command: job.command,
        state: job.state,
        startedAt: job.startedAt,
        ...(job.endedAt !== undefined ? { endedAt: job.endedAt } : {}),
        timeoutMs: job.timeoutMs,
        ...(job.exitCode !== undefined ? { exitCode: job.exitCode } : {}),
        ...(job.reason ? { reason: job.reason } : {}),
        logPath: job.logPath,
        ...(tail ? { tail } : {}),
        ...(job.state !== "running" && !job.told ? { pendingDelivery: true } : {}),
      };
    });
  }

  /** This conversation's jobs, newest first. */
  list(row: ConversationRow): JobRecord[] {
    // A session given to another person keeps its id: the jobs of the one before are not theirs.
    return this.#ofConversation(row.id)
      .filter((job) => job.userId === row.userId)
      .sort((a, b) => b.startedAt - a.startedAt);
  }

  /** One of this conversation's jobs: another's is not there for it. */
  find(row: ConversationRow, id: string): JobRecord {
    const job = this.#jobs.get(id);
    if (!job || job.conversationId !== row.id || job.userId !== row.userId)
      throw clientError(`No such background command: ${id}`, `没有这个后台命令：${id}`, "not_found");
    return job;
  }

  halt(row: ConversationRow, id: string): JobRecord {
    const job = this.find(row, id);
    if (job.state !== "running") return job;
    // It may have ended since the last look.
    const code = readExit(job.logPath);
    if (code !== undefined) this.#end(job, "exited", code);
    else this.#end(job, "stopped", undefined, STOPPED_BY_REQUEST, true);
    return job;
  }

  /** Its conversation is being archived: running jobs end quietly, and deferred/claimed untold jobs are voided. */
  async stopConversation(conversationId: string): Promise<void> {
    const mine = this.#ofConversation(conversationId);
    const running = mine.filter((job) => job.state === "running");
    const groups = running.length ? commandGroups(running.map((job) => job.pid)) : [];
    for (const job of running) this.#end(job, "stopped", undefined, STOPPED_BY_ARCHIVE, true);
    let clearedDeferred = false;
    for (const job of mine) {
      if (job.state !== "running" && (!job.told || job.claimed)) {
        job.told = true;
        delete job.claimed;
        this.#save(job);
        clearedDeferred = true;
      }
    }
    if (clearedDeferred) this.#deps.onChange?.(conversationId);
    this.#mergeDueAt.delete(conversationId);
    const end = Date.now() + KILL_AFTER_MS + 1000;
    while (groups.some((group) => isAlive(-group)) && Date.now() < end) await sleep(100);
  }

  /** Refreshes a single job on-demand so `job_status` sees an exit immediately without waiting for the 2 s poll. */
  refresh(job: JobRecord): JobRecord {
    if (!this.#stopped && job.state === "running") {
      try {
        this.#look(job, this.#now());
      } catch (error) {
        console.error(`background command ${job.id}: ${error instanceof Error ? error.message : error}`);
      }
    }
    return job;
  }

  /** Refreshes all running jobs of one conversation on-demand. */
  refreshConversation(conversationId: string): void {
    if (this.#stopped) return;
    for (const job of this.#ofConversation(conversationId)) {
      if (job.state === "running") this.refresh(job);
    }
  }

  /** Marks finished jobs as already observed by the conversation (via `job_status` or reading their finished log). */
  acknowledge(conversationId: string, jobIds: readonly string[]): number {
    if (!jobIds.length) return 0;
    const wanted = new Set(jobIds);
    let count = 0;
    for (const job of this.#ofConversation(conversationId)) {
      if (!wanted.has(job.id) || job.state === "running" || job.told || job.claimed) continue;
      job.told = true;
      this.#save(job);
      count += 1;
    }
    if (count > 0) {
      if (this.#unclaimedEnded(conversationId).length === 0) this.#mergeDueAt.delete(conversationId);
      this.#deps.onChange?.(conversationId);
    }
    return count;
  }

  /** Marks any finished job of `userId` in `conversationId` whose `logPath` was read after completion as already observed. */
  acknowledgeLogRead(conversationId: string, userId: string, logPath: string, readAt?: number): number {
    this.refreshConversation(conversationId);
    const resolved = resolve(logPath);
    const matched = this.#ofConversation(conversationId)
      .filter((job) => {
        if (job.userId !== userId || job.state === "running" || job.told || job.claimed || resolve(job.logPath) !== resolved) return false;
        if (readAt === undefined) return true;
        const exitMtime = exitMtimeMs(job.logPath);
        return exitMtime !== undefined ? exitMtime <= readAt : (job.endedAt ?? 0) <= readAt;
      })
      .map((job) => job.id);
    return this.acknowledge(conversationId, matched);
  }

  #unclaimedEnded(conversationId: string): JobRecord[] {
    const owner = this.#deps.store.conversation(conversationId)?.userId;
    return this.#ofConversation(conversationId).filter((job) => (!owner || job.userId === owner) && job.state !== "running" && !job.told && !job.claimed);
  }

  /** Real wall-clock merge window (matches `setTimeout` even when `deps.now` is a manual test clock for timeouts). */
  #mergeWaitMs(conversationId: string): number {
    const dueAt = this.#mergeDueAt.get(conversationId);
    if (dueAt === undefined) return 0;
    const remaining = dueAt - Date.now();
    if (remaining <= 2) {
      this.#mergeDueAt.delete(conversationId);
      return 0;
    }
    return remaining;
  }

  #voidIfArchived(conversationId: string, ended: readonly JobRecord[]): boolean {
    const row = this.#deps.store.conversation(conversationId);
    if (row && row.status !== "archived") return false;
    this.#mergeDueAt.delete(conversationId);
    for (const job of ended) {
      job.told = true;
      delete job.claimed;
      this.#save(job);
    }
    this.#deps.onChange?.(conversationId);
    return true;
  }

  /** `BackgroundSource.pending`: true once unclaimed finished jobs exist past the merge window. */
  pending(conversationId: string): boolean {
    if (this.#stopped) return false;
    const ended = this.#unclaimedEnded(conversationId);
    if (ended.length === 0) return false;
    if (this.#voidIfArchived(conversationId, ended)) return false;
    return this.#mergeWaitMs(conversationId) === 0;
  }

  /** `BackgroundSource.readyInMs`: remaining merge window before finished jobs can be claimed. */
  readyInMs(conversationId: string): number | undefined {
    if (this.#stopped) return undefined;
    const ended = this.#unclaimedEnded(conversationId);
    if (ended.length === 0) return undefined;
    const row = this.#deps.store.conversation(conversationId);
    if (!row || row.status === "archived") return undefined;
    return this.#mergeWaitMs(conversationId);
  }

  /** `BackgroundSource.claim`: marks all finished untold jobs of `conversationId` as claimed and builds the wake payload. */
  claim(conversationId: string): BackgroundClaim | undefined {
    if (!this.pending(conversationId)) return undefined;
    const ended = this.#claimEnded(conversationId);
    if (ended.length === 0) return undefined;
    const outcomes = ended.map((job) => jobOutcomeDetail(job, logTail));
    return {
      intent: "job",
      customType: "gooko-job",
      content: buildJobsEndedMessage(outcomes),
      display: true,
      commandDetails: { kind: "job", jobs: outcomes, failed: outcomes.some((j) => j.failed) },
      ids: ended.map((job) => job.id),
    };
  }

  #claimEnded(conversationId: string, callId?: string, id?: string): JobRecord[] {
    const ended = this.#unclaimedEnded(conversationId).filter((job) => id === undefined || job.id === id);
    if (id === undefined) this.#mergeDueAt.delete(conversationId);
    for (const job of ended) {
      job.claimed = true;
      if (callId) job.claimedCall = callId;
      else delete job.claimedCall;
      this.#save(job);
    }
    return ended;
  }

  /** What ended while a turn runs (only `id`, if given), to go with the result of its call `callId`: the turn need not be over to hear of it. */
  claimForCall(conversationId: string, callId: string, id?: string): string | undefined {
    if (this.#stopped || this.#deps.store.conversation(conversationId)?.status === "archived") return undefined;
    this.refreshConversation(conversationId);
    const ended = this.#claimEnded(conversationId, callId, id);
    if (ended.length === 0) return undefined;
    return buildJobsEndedMessage(
      ended.map((job) => jobOutcomeDetail(job, logTail)),
      true,
    );
  }

  /** `BackgroundSource.replyStored`: also those let go before a later turn read the result after all. */
  replyStored(conversationId: string): void {
    const carried = this.#ofConversation(conversationId).filter((job) => !job.told && this.#read(job));
    if (carried.length > 0)
      this.delivered(
        conversationId,
        carried.map((job) => job.id),
      );
  }

  /** Stored is not read: a result that ends the turn (`wrap_up`), or that Stop cut off, is stored as well. */
  #read(job: JobRecord): boolean {
    return job.claimedCall !== undefined && this.#deps.store.toolResultRead(job.conversationId, job.claimedCall);
  }

  /** `BackgroundSource.releaseCalls`: those whose result the model did not read are to be told again. */
  releaseCalls(conversationId: string): number {
    const lost = this.#ofConversation(conversationId).filter((job) => job.claimed && job.claimedCall !== undefined);
    if (lost.length > 0)
      this.release(
        conversationId,
        lost.map((job) => job.id),
      );
    return lost.length;
  }

  /** `BackgroundSource.delivered`: marks claimed jobs as `told` once their `gooko-job` entry lands in `entries`. */
  delivered(conversationId: string, ids: readonly string[]): void {
    const wanted = new Set(ids);
    let changed = false;
    for (const job of this.#ofConversation(conversationId)) {
      if (!wanted.has(job.id) || (job.told && !job.claimed)) continue;
      job.told = true;
      job.noticeAt = this.#now();
      delete job.claimed;
      this.#save(job);
      changed = true;
    }
    if (changed) this.#deps.onChange?.(conversationId);
  }

  /** `BackgroundSource.release`: returns claimed-but-unpersisted jobs back to pending (never on a fixed timer). */
  release(conversationId: string, ids: readonly string[]): void {
    const wanted = new Set(ids);
    let changed = false;
    for (const job of this.#ofConversation(conversationId)) {
      if (!wanted.has(job.id) || job.told || !job.claimed) continue;
      delete job.claimed;
      this.#save(job);
      changed = true;
    }
    this.#mergeDueAt.delete(conversationId);
    if (changed) this.#deps.onChange?.(conversationId);
  }

  /** `BackgroundSource.pendingConversations`: conversations holding finished untold unclaimed jobs. */
  pendingConversations(): readonly string[] {
    const out = new Set<string>();
    for (const job of this.#jobs.values()) {
      if (job.state !== "running" && !job.told && !job.claimed) out.add(job.conversationId);
    }
    return [...out];
  }

  /** Boot reconciliation: mark already-persisted claimed jobs `told`, release the rest to pending. */
  reconcileOnBoot(): void {
    const byConv = new Map<string, JobRecord[]>();
    for (const job of this.#jobs.values()) {
      if (job.state !== "running" && !job.told && job.claimed) {
        const list = byConv.get(job.conversationId) ?? [];
        list.push(job);
        byConv.set(job.conversationId, list);
      }
    }
    for (const [convId, claimedJobs] of byConv) {
      const persisted = this.#deps.store.persistedBackgroundIds(convId, "gooko-job");
      for (const job of claimedJobs) {
        delete job.claimed;
        if (persisted.has(job.id) || this.#read(job)) job.told = true;
        this.#save(job);
      }
      this.#deps.onChange?.(convId);
    }
  }

  /** One look at every running job: ended, over its time, its conversation gone, its log too big, or gone. */
  check(): void {
    if (this.#stopped) return;
    const now = this.#now();
    const pendingConvs = new Set<string>();
    for (const job of this.#jobs.values()) {
      if (job.state !== "running") {
        if (!job.told && !job.claimed) pendingConvs.add(job.conversationId);
        continue;
      }
      try {
        this.#look(job, now);
      } catch (error) {
        // A full disk or a folder gone: the next look tries again; the server goes on.
        console.error(`background command ${job.id}: ${error instanceof Error ? error.message : error}`);
      }
    }
    for (const convId of pendingConvs) {
      const ended = this.#unclaimedEnded(convId);
      if (ended.length === 0) continue;
      this.#voidIfArchived(convId, ended);
    }
  }

  #look(job: JobRecord, now: number): void {
    const code = readExit(job.logPath);
    if (code !== undefined) {
      this.#end(job, "exited", code);
      return;
    }
    const row = this.#deps.store.conversation(job.conversationId);
    if (!row || row.status === "archived") this.#end(job, "stopped", undefined, STOPPED_BY_ARCHIVE, true);
    else if (now - job.startedAt >= job.timeoutMs)
      this.#end(job, "timed_out", undefined, `stopped at its time limit of ${formatDuration(job.timeoutMs)}`, true);
    else if (fileSize(job.logPath) > MAX_LOG_BYTES) this.#end(job, "stopped", undefined, "stopped: its log passed 200 MB", true);
    else if (!isAlive(job.pid)) {
      // It may have written its code just now.
      const late = readExit(job.logPath);
      if (late !== undefined) this.#end(job, "exited", late);
      else this.#end(job, "lost", undefined, "ended without leaving its exit code (stopped from outside, or the computer restarted)");
    }
  }

  #end(job: JobRecord, state: JobState, exitCode: number | undefined, reason?: string, kill = false): void {
    job.state = state;
    job.endedAt = this.#now();
    if (exitCode !== undefined) job.exitCode = exitCode;
    if (reason) job.reason = reason;
    if (kill) this.#kill(job.pid);
    job.told = !worthTelling(job);
    delete job.claimed;
    this.#save(job);
    this.#deps.onChange?.(job.conversationId);
    if (!job.told) {
      const mergeMs = Math.max(0, this.#deps.mergeMs ?? MERGE_MS);
      const existingDue = this.#mergeDueAt.get(job.conversationId);
      if (mergeMs > 0 && (existingDue === undefined || existingDue <= Date.now())) {
        this.#mergeDueAt.set(job.conversationId, Date.now() + mergeMs);
      }
      this.#deps.onPoke?.(job.conversationId);
    }
  }

  /** Ends a job and what it started: asked first, then made to. */
  #kill(pid: number): void {
    const groups = commandGroups([pid]).filter((group) => signalGroup(group, "SIGTERM"));
    for (const group of groups) this.#ending.add(group);
    setTimeout(() => {
      for (const group of groups) if (this.#ending.delete(group)) signalGroup(group, "SIGKILL");
    }, KILL_AFTER_MS).unref();
  }

  #ofConversation(conversationId: string): JobRecord[] {
    return [...this.#jobs.values()].filter((job) => job.conversationId === conversationId);
  }

  #load(deferInitialPoke = false): void {
    const users = join(this.#deps.home.root, "users");
    for (const userId of safeList(users)) {
      for (const conversation of safeList(join(users, userId, "jobs"))) {
        const dir = join(users, userId, "jobs", conversation);
        for (const name of safeList(dir)) {
          if (!name.endsWith(".json")) continue;
          try {
            const job = JSON.parse(readFileSync(join(dir, name), "utf8")) as JobRecord;
            // Only what this server would have written there: its own paths are made again, not taken from the file.
            const fits =
              JOB_ID.test(job.id) &&
              name === `${job.id}.json` &&
              job.userId === userId &&
              job.conversationId === conversation &&
              job.logPath === join(dir, `${job.id}.log`) &&
              Number.isInteger(job.pid) &&
              job.pid > 1;
            if (fits) this.#jobs.set(job.id, job);
          } catch {
            // a record cut short by a crash: its command is lost to Gooko
          }
        }
        this.#prune(conversation);
        this.#dropUnrecorded(dir);
      }
    }
    this.reconcileOnBoot();
    for (const job of this.#jobs.values()) {
      try {
        // A pid of another process now (reused after a restart) is not this job; one that just ended is checked below.
        const other =
          job.state === "running" &&
          readExit(job.logPath) === undefined &&
          isAlive(job.pid) &&
          !(this.#deps.isJob ?? isJobProcess)(job.pid, job.logPath) &&
          readExit(job.logPath) === undefined;
        if (other) this.#end(job, "lost", undefined, "ended while Gooko restarted, without leaving its exit code");
        else if (!deferInitialPoke && job.state !== "running" && !job.told && !job.claimed) this.#deps.onPoke?.(job.conversationId);
      } catch (error) {
        console.error(`background command ${job.id}: ${error instanceof Error ? error.message : error}`);
      }
    }
  }

  /** Ended jobs older than a week, and past the newest few, go with their logs. */
  #prune(conversationId: string): void {
    const now = this.#now();
    const ended = this.#ofConversation(conversationId)
      .filter((job) => job.state !== "running" && job.told)
      .sort((a, b) => b.startedAt - a.startedAt);
    for (const [index, job] of ended.entries()) {
      if (index < KEEP_PER_CONVERSATION && now - (job.endedAt ?? job.startedAt) < KEEP_MS) continue;
      this.#jobs.delete(job.id);
      for (const path of [job.logPath, exitPath(job.logPath), recordPath(job.logPath)]) rmSync(path, { force: true });
    }
  }

  #dropUnrecorded(dir: string): void {
    const names = new Set(safeList(dir));
    for (const name of names) {
      const id = /^(job_[0-9a-f]{8})\.(?:log|exit)$/.exec(name)?.[1];
      if (!id || names.has(`${id}.json`)) continue;
      const path = join(dir, name);
      try {
        if (Date.now() - statSync(path).mtimeMs > KEEP_UNRECORDED_MS) rmSync(path, { force: true });
      } catch {
        // gone in the meantime
      }
    }
  }

  #save(job: JobRecord): void {
    const path = recordPath(job.logPath);
    writeFileSync(`${path}.tmp`, `${JSON.stringify(job)}\n`);
    renameSync(`${path}.tmp`, path);
  }
}

/** Whether the job's end is news for its conversation. */
function worthTelling(job: JobRecord): boolean {
  if (job.notify === "none" || job.reason === STOPPED_BY_REQUEST || job.reason === STOPPED_BY_ARCHIVE) return false;
  return job.notify === "on_complete" || job.state !== "exited" || job.exitCode !== 0;
}

/** Where a conversation's commands leave their logs, exit codes and records. */
export const jobsDir = (home: GookoHome, userId: string, conversationId: string) => {
  if (!isConversationId(conversationId)) throw clientError("Invalid conversation folder", "无效的对话目录", "invalid_params");
  return join(personDir(home, userId), "jobs", conversationId);
};
function exitMtimeMs(logPath: string): number | undefined {
  try {
    return statSync(exitPath(logPath)).mtimeMs;
  } catch {
    return undefined;
  }
}

function fileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function safeList(dir: string): string[] {
  try {
    return existsSync(dir) ? readdirSync(dir) : [];
  } catch {
    return [];
  }
}
