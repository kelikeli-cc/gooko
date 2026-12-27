// Background routine scheduler (docs/architecture.md, "Routines"): 5-field cron (via croner) + one-shot + manual routines,
// scripts (a precheck before the model: exit 2 skips without calling it; or the whole run when there is no prompt),
// missed-run catch-up once on restart, results delivered per routine (conversation, findings only, or record).

import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { setTimeout as sleep } from "node:timers/promises";
import { type ClientLanguage, clientError, localizer, pick } from "../client-errors.ts";
import { slugify } from "../projects.ts";
import type { ScheduleDelivery, ScheduleInfo, ScheduleKind, ScheduleRunStatus } from "../protocol.ts";
import { THINKING_LEVELS } from "../settings.ts";
import type { Store } from "../store.ts";
import { DEFAULT_ROUTINE_TIMEOUT_MINUTES } from "../store-format.ts";
import { validateSecretName } from "../vault/secrets.ts";
import { BUILTIN_SCHEDULES } from "./builtins.ts";
import { computeNextRun, DEFAULT_TIMEZONE, nextWatchCheck, parseCron, validateTimezone, WATCH_DEFAULT_DAYS, WATCH_MAX_DAYS } from "./cron.ts";
import type { ScheduleRow } from "./store.ts";
import { failureStreakAlert } from "./streak.ts";

export { computeNextRun, hasEnded, nextCronTime, nextWatchCheck, parseCron, upcomingRuns, WATCH_DEFAULT_DAYS } from "./cron.ts";
export { clearRoutineFailureStreak } from "./streak.ts";

const MAX_PRECHECK_BYTES = 64 * 1024;
const MAX_PROMPT_CHARS = 20_000;
const VALID_SCHEDULE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface ScheduleInput {
  readonly id?: string;
  readonly name: string;
  readonly description?: string;
  readonly enabled?: boolean;
  readonly kind: ScheduleKind;
  readonly cronExpr?: string;
  readonly runAt?: number;
  /** A follow-up's last day; left out: WATCH_DEFAULT_DAYS after its first check. */
  readonly untilAt?: number;
  readonly timezone?: string;
  readonly project?: string;
  readonly assistant?: string;
  readonly prompt: string;
  readonly precheckScript?: string;
  readonly model?: string;
  readonly thinking?: string;
  readonly delivery?: ScheduleDelivery;
  /** The most notes a day; 0 or left out: no limit. */
  readonly notifyLimit?: number;
  /** Its person asked to hear from it at once (ScheduleInfo.timeSensitive). */
  readonly timeSensitive?: boolean;
  readonly secrets?: readonly string[];
  readonly timeoutMinutes?: number;
  /** Whose routine it is (an existing one keeps its person). */
  readonly userId: string;
}

const DELIVERIES: readonly ScheduleDelivery[] = ["conversation", "findings", "record"];
const MAX_TIMEOUT_MINUTES = 30;
/** A precheck before the model gets this long; a routine that is only its script gets the routine's timeout. */
const PRECHECK_TIMEOUT_MS = 30_000;
const DAY_MS = 24 * 3600_000;
const MAX_NOTIFY_LIMIT = 20;

export function validateScheduleInput(input: ScheduleInput, now = Date.now()): ScheduleRow {
  const name = input.name.trim();
  if (!name || name.length > 80) throw clientError("The scheduled task name cannot be empty or longer than 80 characters", "任务名称不能为空且最多 80 字");
  const prompt = input.prompt.trim();
  if (prompt.length > MAX_PROMPT_CHARS)
    throw clientError(`The instructions can be at most ${MAX_PROMPT_CHARS} characters`, `任务指令最多 ${MAX_PROMPT_CHARS} 字`);
  const precheckScript = input.precheckScript?.trim() || undefined;
  if (!prompt && !precheckScript) throw clientError("Write instructions, a script, or both", "任务指令和脚本至少要写一个");
  if (precheckScript && Buffer.byteLength(precheckScript, "utf8") > MAX_PRECHECK_BYTES)
    throw clientError("The script cannot be larger than 64 KB", "脚本不能超过 64 KB");
  // A follow-up speaks only when it has something: that is what ends it.
  const delivery = input.kind === "watch" ? "findings" : (input.delivery ?? "findings");
  if (!DELIVERIES.includes(delivery)) throw clientError(`Unsupported delivery option: ${String(delivery)}`, `不支持的结果发送方式：${String(delivery)}`);
  const thinking = input.thinking?.trim() || undefined;
  if (thinking && !(THINKING_LEVELS as readonly string[]).includes(thinking))
    throw clientError(`Invalid thinking level: ${thinking}`, `无效的思考深度：${thinking}`, "invalid_params");
  const timeoutMinutes = input.timeoutMinutes ?? DEFAULT_ROUTINE_TIMEOUT_MINUTES;
  if (!Number.isInteger(timeoutMinutes) || timeoutMinutes < 1 || timeoutMinutes > MAX_TIMEOUT_MINUTES)
    throw clientError(`The timeout must be a whole number of minutes from 1 to ${MAX_TIMEOUT_MINUTES}`, `超时需为 1 到 ${MAX_TIMEOUT_MINUTES} 之间的整数分钟`);
  const secrets = [...new Set((input.secrets ?? []).map(validateSecretName))];
  if (secrets.length > 20) throw clientError("A scheduled task can use at most 20 secrets", "一个任务最多用 20 个密钥");
  const timezone = validateTimezone(input.timezone ?? DEFAULT_TIMEZONE);
  const enabled = input.enabled ?? true;

  const notifyLimit = input.notifyLimit || undefined;
  if (notifyLimit !== undefined && (!Number.isInteger(notifyLimit) || notifyLimit < 1 || notifyLimit > MAX_NOTIFY_LIMIT))
    throw clientError(`The daily limit must be a whole number from 1 to ${MAX_NOTIFY_LIMIT}`, `每天通知上限需为 1 到 ${MAX_NOTIFY_LIMIT} 之间的整数`);

  let cronExpr: string | undefined;
  let runAt: number | undefined;
  let untilAt: number | undefined;

  if (input.kind === "cron") {
    cronExpr = input.cronExpr?.trim();
    if (!cronExpr) throw clientError("Enter a cron expression", "请填写 Cron 表达式");
    parseCron(cronExpr);
  } else if (input.kind === "once") {
    const at = Number(input.runAt);
    if (!Number.isFinite(at) || at <= 0) throw clientError("A one-time scheduled task needs a valid time", "一次性任务需要有效的执行时间");
    runAt = Math.round(at);
  } else if (input.kind === "watch") {
    if (!prompt) throw clientError("A follow-up needs instructions: say how to check", "跟进需要任务指令：写明怎么检查");
    const at = Number(input.runAt);
    if (!Number.isFinite(at) || at <= 0) throw clientError("A follow-up needs the time of its first check", "跟进需要第一次检查的时间");
    runAt = Math.round(at);
    untilAt = Math.round(Number(input.untilAt ?? runAt + WATCH_DEFAULT_DAYS * DAY_MS));
    if (!Number.isFinite(untilAt) || untilAt < runAt) throw clientError("A follow-up cannot end before its first check", "跟进的截止时间不能早于第一次检查");
    if (untilAt > runAt + WATCH_MAX_DAYS * DAY_MS) throw clientError(`A follow-up can last at most ${WATCH_MAX_DAYS} days`, `跟进最长 ${WATCH_MAX_DAYS} 天`);
  } else if (input.kind !== "manual") {
    throw clientError(`Unsupported schedule type: ${String(input.kind)}`, `不支持的调度类型：${String(input.kind)}`);
  }

  let id = input.id?.trim();
  if (id) {
    if (!VALID_SCHEDULE_ID.test(id)) throw clientError(`Invalid scheduled task ID: ${id}`, `任务 ID 不合法：${id}`, "invalid_params");
  } else {
    const slug = slugify(name);
    id = `${slug === "session" ? "routine" : slug.slice(0, 32)}-${randomBytes(3).toString("hex")}`;
  }

  const nextRunAt = computeNextRun({ enabled, kind: input.kind, cronExpr, runAt, untilAt, timezone }, now);
  if (enabled && nextRunAt === null && input.kind !== "manual") {
    if (input.kind === "once") throw clientError("A one-time scheduled task must be in the future", "一次性任务的执行时间必须在未来");
    if (input.kind === "watch") throw clientError("This follow-up’s last day has passed. Choose a later one", "这个跟进已过截止时间，请改一个更晚的");
    throw clientError("This cron expression does not match any time in the next year", "当前 Cron 表达式在未来一年内没有匹配的触发时间");
  }
  return {
    id,
    userId: input.userId,
    name,
    description: (input.description ?? "").trim().slice(0, 240),
    enabled,
    kind: input.kind,
    ...(cronExpr ? { cronExpr } : {}),
    ...(runAt !== undefined ? { runAt } : {}),
    ...(untilAt !== undefined ? { untilAt } : {}),
    timezone,
    ...(input.project?.trim() ? { project: input.project.trim() } : {}),
    ...(input.assistant?.trim() ? { assistant: input.assistant.trim() } : {}),
    prompt,
    ...(precheckScript ? { precheckScript } : {}),
    ...(input.model?.trim() ? { model: input.model.trim() } : {}),
    ...(thinking ? { thinking } : {}),
    delivery,
    ...(notifyLimit ? { notifyLimit } : {}),
    ...(input.timeSensitive ? { timeSensitive: true } : {}),
    ...(secrets.length ? { secrets } : {}),
    timeoutMinutes,
    nextRunAt,
  };
}

type Timing = Pick<ScheduleInfo, "enabled" | "kind" | "cronExpr" | "runAt" | "untilAt" | "timezone" | "nextRunAt">;

/**
 * The next run of a routine being saved over `existing`: the slot it already had, unless what decides it changed
 * (kind, cron expression, run-at time, timezone) or the routine goes from off to on. `saved` carries the
 * freshly computed time.
 */
export function nextRunOnSave(existing: Timing | undefined, saved: Timing): number | null {
  const same =
    existing?.enabled &&
    saved.enabled &&
    existing.nextRunAt !== null &&
    existing.kind === saved.kind &&
    existing.cronExpr === saved.cronExpr &&
    existing.runAt === saved.runAt &&
    existing.timezone === saved.timezone;
  return same ? existing.nextRunAt : saved.nextRunAt;
}

/** Runs an optional precheck bash script: exit 0 -> proceed, exit 2 -> skip (no model call), other -> error. */
export function runPrecheckScript(
  script: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs = 30_000,
  signal?: AbortSignal,
  language?: ClientLanguage,
): Promise<{ readonly status: "proceed" | "skip" | "error"; readonly exitCode: number | null; readonly output: string }> {
  const say = localizer(language);
  if (signal?.aborted) return Promise.resolve({ status: "error", exitCode: null, output: say("Gooko is stopping", "Gooko 正在停止") });
  return new Promise((resolve) => {
    const child = spawn("/bin/bash", ["-c", script], {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: string[] = [];
    let bytes = 0;
    const outDec = new StringDecoder("utf8");
    const errDec = new StringDecoder("utf8");
    const makeCollector = (dec: StringDecoder) => (buf: Buffer) => {
      if (bytes >= 8192) return;
      const piece = dec.write(buf);
      chunks.push(piece);
      bytes += piece.length;
    };
    child.stdout.on("data", makeCollector(outDec));
    child.stderr.on("data", makeCollector(errDec));
    let timedOut = false;
    let aborted = false;
    const killGroup = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {}
    };
    const onAbort = () => {
      aborted = true;
      killGroup();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, timeoutMs);
    timer.unref();
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    child.on("close", (code, sig) => {
      cleanup();
      const tail = outDec.end() + errDec.end();
      if (tail && bytes < 8192) chunks.push(tail);
      const output = chunks.join("").trim().slice(0, 8000);
      if (aborted) resolve({ status: "error", exitCode: code, output: say("Gooko is stopping", "Gooko 正在停止") });
      else if (timedOut) {
        const seconds = Math.round(timeoutMs / 1000);
        resolve({ status: "error", exitCode: code, output: say(`Pre-check timed out after ${seconds}s`, `前置检查超时（${seconds} 秒）`) });
      } else if (code === 0) resolve({ status: "proceed", exitCode: 0, output });
      else if (code === 2)
        resolve({ status: "skip", exitCode: 2, output: output || say("Pre-check found nothing to process", "前置检查未发现需要处理的事项") });
      else
        resolve({
          status: "error",
          exitCode: code,
          output: output || say(`Pre-check failed (exit code ${sig ?? code})`, `前置检查异常退出（退出码 ${sig ?? code}）`),
        });
    });
    child.on("error", (error) => {
      cleanup();
      resolve({ status: "error", exitCode: null, output: error.message });
    });
  });
}

export interface RoutineRunContext {
  readonly runId: number;
  readonly startedAt: number;
  /** The slot a scheduled run was due at; a catch-up after downtime starts later. */
  readonly scheduledAt?: number;
  readonly manual: boolean;
  /** What the precheck script printed when it let the run go on (data for the run, not instructions). */
  readonly precheckOutput?: string;
  /** Called once the run's conversation exists, so it can be followed live. */
  readonly onConversation: (conversationId: string) => void;
}

export interface RoutineExecutor {
  /** The script's folder and environment; `redact` scrubs the routine's secret values out of what it printed. */
  precheckEnv(schedule: ScheduleInfo): Promise<{ cwd: string; env: NodeJS.ProcessEnv; redact?: (text: string) => string }>;
  executeRun(
    schedule: ScheduleInfo,
    run: RoutineRunContext,
  ): Promise<{
    readonly status: Exclude<ScheduleRunStatus, "running" | "skipped">;
    readonly summary: string;
    /** The run's full final reply. */
    readonly result?: string;
    readonly conversationId?: string;
    readonly notified: boolean;
    /** A `blocked` run: whether the next run may get through without the person doing anything (default true). */
    readonly retryable?: boolean;
  }>;
  /** The conversation a "conversation" routine posts into; its result is queued there as the run finishes. */
  deliveryTarget?(schedule: ScheduleInfo): string;
  /** After a result was queued: tell the owner and post it once the conversation is quiet. */
  deliver?(schedule: ScheduleInfo, runId: number, result: string): void;
  /** Called at most once per consecutive failure streak for scheduled (non-manual) runs; a retryable `blocked` run only
   * counts once it happens twice in a row. */
  onFailureStreak?(schedule: ScheduleInfo, summary: string, status: "blocked" | "error"): void;
  /** A follow-up reached its last day with nothing to tell: its person hears that it stopped looking. */
  onWatchExpired?(schedule: ScheduleInfo): void;
  /** A follow-up told its person what it found (`summary`), which ends it. */
  onWatchResult?(schedule: ScheduleInfo, summary: string): void;
  /** This person put all their scheduled tasks on hold. */
  isPaused?(userId: string): boolean;
  /** This routine cannot run now (its model's login expired): it stays due and catches up once when it can. */
  isHeld?(schedule: ScheduleInfo): boolean;
  /** The language of a person, for the run statuses Gooko writes itself. */
  languageOf?(userId: string): ClientLanguage;
}

interface CursorPaths {
  readonly cursor: string;
  readonly next: string;
}

function cursorPaths(env: NodeJS.ProcessEnv): CursorPaths | undefined {
  const cursor = env.GOOKO_CURSOR || (env.GOOKO_ROUTINE_DIR ? join(env.GOOKO_ROUTINE_DIR, "cursor") : undefined);
  const next = env.GOOKO_CURSOR_NEXT || (env.GOOKO_ROUTINE_DIR ? join(env.GOOKO_ROUTINE_DIR, "cursor.next") : undefined);
  return cursor && next ? { cursor, next } : undefined;
}

/** `cursor.next` becomes `cursor`. A failure is logged, never thrown: the run itself went well, and the next one sees the same change again. */
function commitCursor(paths: CursorPaths | undefined): void {
  if (!paths || !existsSync(paths.next)) return;
  try {
    // Only a file the script wrote: a folder or a link there would replace the cursor with something no script reads.
    if (!lstatSync(paths.next).isFile()) throw new Error("not a regular file");
    mkdirSync(dirname(paths.cursor), { recursive: true });
    renameSync(paths.next, paths.cursor);
  } catch (error) {
    console.error(`committing ${paths.next} failed:`, error);
    discardCursor(paths);
  }
}

function discardCursor(paths: CursorPaths | undefined): void {
  if (!paths) return;
  try {
    rmSync(paths.next, { force: true, recursive: true });
  } catch (error) {
    console.error(`discarding ${paths.next} failed:`, error);
  }
}

/** The ids of the built-in routines this database was given (a JSON list): one deleted since is not given again. */
const SEED_KEY = "schedules_builtin_seeded";

/**
 * A built-in its owner never changed follows the one it comes with now: a copy whose prompt is one the built-in had
 * before (`supersedes`, by hash) gets the new one, and likewise its description (in the language it was in). What the
 * owner edited stays as they wrote it.
 */
export function refreshBuiltinPrompts(
  store: Pick<Store, "getSchedule" | "upsertSchedule">,
  templates: readonly {
    readonly id: string;
    readonly builtin: string;
    readonly prompt?: string;
    readonly description?: { readonly en: string; readonly zh: string };
    readonly supersedes?: readonly string[];
    readonly supersededDescriptions?: Readonly<Record<string, "en" | "zh">>;
  }[] = BUILTIN_SCHEDULES,
): void {
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  for (const tpl of templates) {
    const current = tpl.supersedes?.length || tpl.supersededDescriptions ? store.getSchedule(tpl.id) : undefined;
    if (current?.builtin !== tpl.builtin) continue;
    const prompt = tpl.prompt && current.prompt !== tpl.prompt && tpl.supersedes?.includes(sha(current.prompt)) ? tpl.prompt : undefined;
    const language = Object.hasOwn(tpl.supersededDescriptions ?? {}, sha(current.description ?? ""))
      ? tpl.supersededDescriptions?.[sha(current.description ?? "")]
      : undefined;
    const description = language && tpl.description ? tpl.description[language] : undefined;
    if (prompt || description) store.upsertSchedule({ ...current, ...(prompt ? { prompt } : {}), ...(description ? { description } : {}) });
  }
}

export class RoutineScheduler {
  readonly #store: Store;
  readonly #executor: RoutineExecutor;
  #timer?: NodeJS.Timeout;
  #startupTimer?: NodeJS.Timeout;
  #stopped = false;
  readonly #stopController = new AbortController();
  #chain: Promise<void> = Promise.resolve();
  readonly #activeIds = new Set<string>();
  /** An update is about to restart the server: nothing new starts, what runs finishes. */
  paused = false;

  constructor(store: Store, executor: RoutineExecutor) {
    this.#store = store;
    this.#executor = executor;
  }

  start(): void {
    this.#store.markStaleRunsInterrupted();
    this.#store.recoverScheduleRunDeliveries();
    const seeded = new Set(JSON.parse(this.#store.kvGet(SEED_KEY) ?? "[]") as string[]);
    const missing = BUILTIN_SCHEDULES.filter((tpl) => !seeded.has(tpl.id));
    if (missing.length > 0) {
      const ownerId = this.#store.accounts.owner().id;
      const language = this.#executor.languageOf?.(ownerId);
      for (const tpl of missing) {
        if (!this.#store.getSchedule(tpl.id)) {
          const named = { ...tpl, name: pick(tpl.name, language), description: pick(tpl.description, language) };
          const validated = validateScheduleInput({ ...named, enabled: false, userId: ownerId });
          this.#store.upsertSchedule({ ...validated, builtin: tpl.builtin });
        }
        seeded.add(tpl.id);
      }
      this.#store.kvSet(SEED_KEY, JSON.stringify([...seeded]));
    }
    refreshBuiltinPrompts(this.#store);
    this.#startupTimer = setTimeout(() => void this.tick(), 5_000);
    this.#startupTimer.unref();
    this.#timer = setInterval(() => void this.tick(), 30_000);
    this.#timer.unref();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#stopController.abort();
    if (this.#startupTimer) clearTimeout(this.#startupTimer);
    if (this.#timer) clearInterval(this.#timer);
    await Promise.race([this.#chain, sleep(10_000, undefined, { ref: false })]);
  }

  /** Ids of the routines queued or running. */
  active(): string[] {
    return [...this.#activeIds];
  }

  /** Checks for due schedules and runs them serially (missed runs catch up once). */
  tick(now = Date.now()): Promise<void> {
    if (this.#stopped || this.paused) return Promise.resolve();
    const due = this.#store.dueSchedules(now);
    for (const schedule of due) {
      if (this.#activeIds.has(schedule.id)) continue;
      // On hold for this person: a repeating task lets the slot pass (no pile of late runs when they resume); a
      // one-time task or a follow-up stays due and runs then.
      if (this.#executor.isPaused?.(schedule.userId)) {
        if (schedule.kind === "cron") this.#store.upsertSchedule({ ...schedule, nextRunAt: computeNextRun(schedule, now) });
        continue;
      }
      void this.#enqueue(schedule, false);
    }
    return this.#chain;
  }

  /** Manually runs a schedule right now (even if disabled). */
  runNow(id: string): Promise<{ runId: number; status: ScheduleRunStatus; summary?: string }> {
    if (this.#stopped || this.paused) throw clientError("Gooko is stopping", "Gooko 正在停止", "restarting");
    const schedule = this.#store.getSchedule(id);
    if (!schedule) throw clientError(`Scheduled task not found: ${id}`, `找不到这个定时任务：${id}`, "not_found");
    if (this.#activeIds.has(id)) throw clientError("This scheduled task is already running", "这个定时任务正在运行", "conflict");
    return this.#enqueue(schedule, true);
  }

  /** Dry-runs only a routine's `precheckScript` against a disposable copy of `$GOOKO_ROUTINE_DIR` (0 tokens, no run row). */
  async runPrecheckOnly(
    id: string,
    languageOverride?: ClientLanguage,
  ): Promise<{ readonly status: "proceed" | "skip" | "error"; readonly exitCode: number | null; readonly output: string }> {
    if (this.#stopped || this.paused) throw clientError("Gooko is stopping", "Gooko 正在停止", "restarting");
    const schedule = this.#store.getSchedule(id);
    if (!schedule) throw clientError(`Scheduled task not found: ${id}`, `找不到这个定时任务：${id}`, "not_found");
    if (!schedule.precheckScript) throw clientError("This scheduled task has no pre-check script", "这个定时任务尚未配置前置检查脚本");
    if (this.#activeIds.has(id)) throw clientError("This scheduled task is already running", "这个定时任务正在运行", "conflict");
    this.#activeIds.add(id);
    let dryRoutineDir: string | undefined;
    try {
      const language = languageOverride ?? this.#executor.languageOf?.(schedule.userId);
      const { cwd, env, redact } = await this.#executor.precheckEnv(schedule);
      // Copy `$GOOKO_ROUTINE_DIR` into a disposable folder so dry-runs cannot advance cursors or mutate routine state.
      dryRoutineDir = mkdtempSync(join(tmpdir(), "gooko-precheck-dry-"));
      if (env.GOOKO_ROUTINE_DIR && existsSync(env.GOOKO_ROUTINE_DIR)) {
        cpSync(env.GOOKO_ROUTINE_DIR, dryRoutineDir, { recursive: true });
      }
      rmSync(join(dryRoutineDir, "cursor.next"), { force: true });
      const dryEnv: NodeJS.ProcessEnv = {
        ...env,
        GOOKO_ROUTINE_DIR: dryRoutineDir,
        GOOKO_CURSOR: join(dryRoutineDir, "cursor"),
        GOOKO_CURSOR_NEXT: join(dryRoutineDir, "cursor.next"),
        GOOKO_PRECHECK_DRY_RUN: "1",
      };
      const timeoutMs = schedule.prompt ? PRECHECK_TIMEOUT_MS : schedule.timeoutMinutes * 60_000;
      const raw = await runPrecheckScript(schedule.precheckScript, cwd, dryEnv, timeoutMs, this.#stopController.signal, language);
      return { status: raw.status, exitCode: raw.exitCode, output: redact ? redact(raw.output) : raw.output };
    } finally {
      if (dryRoutineDir) rmSync(dryRoutineDir, { recursive: true, force: true });
      this.#activeIds.delete(id);
    }
  }

  #enqueue(schedule: ScheduleInfo, manual: boolean): Promise<{ runId: number; status: ScheduleRunStatus; summary?: string }> {
    this.#activeIds.add(schedule.id);
    const job = this.#chain.then(() => this.#runOne(schedule, manual));
    this.#chain = job.then(
      () => undefined,
      () => undefined,
    );
    return job;
  }

  /** One run, and what it means for a follow-up: a note to its person ends it, and so does its last check. */
  async #runOne(queuedSchedule: ScheduleInfo, manual: boolean): Promise<{ runId: number; status: ScheduleRunStatus; summary?: string }> {
    const watch: { schedule?: ScheduleInfo; last?: boolean } = {};
    const outcome = await this.#run(queuedSchedule, manual, watch);
    if (watch.schedule && outcome.runId > 0) {
      if (outcome.status === "notified") {
        const lastRunAt = this.#store.getSchedule(watch.schedule.id)?.lastRunAt ?? Date.now();
        this.#store.updateScheduleAfterRun(watch.schedule.id, {
          enabled: false,
          nextRunAt: null,
          lastRunAt,
          lastStatus: "notified",
          lastSummary: outcome.summary,
        });
        this.#executor.onWatchResult?.(watch.schedule, outcome.summary ?? "");
      } else if (watch.last) this.#executor.onWatchExpired?.(watch.schedule);
    }
    return outcome;
  }

  async #run(
    queuedSchedule: ScheduleInfo,
    manual: boolean,
    watch: { schedule?: ScheduleInfo; last?: boolean },
  ): Promise<{ runId: number; status: ScheduleRunStatus; summary?: string }> {
    let schedule = queuedSchedule;
    let startedAt = Date.now();
    let runId = 0;
    const language = this.#executor.languageOf?.(queuedSchedule.userId);
    const say = localizer(language);
    let cursors: CursorPaths | undefined;
    try {
      if (this.#stopped) {
        return { runId: 0, status: "error", summary: say("Gooko is stopping", "Gooko 正在停止") };
      }
      const fresh = this.#store.getSchedule(queuedSchedule.id);
      if (!fresh || (!manual && !fresh.enabled)) {
        return {
          runId: 0,
          status: "skipped",
          summary: !fresh ? say("The scheduled task was deleted", "任务已删除") : say("The scheduled task is paused", "任务已暂停"),
        };
      }
      // Edited while it waited in the queue (moved later, or made manual): its slot is gone.
      if (!manual && (fresh.nextRunAt === null || fresh.nextRunAt > Date.now())) {
        return { runId: 0, status: "skipped", summary: say("The scheduled task was rescheduled", "任务已改期") };
      }
      // Asked here, not in `tick`: the run queued before this one may be what found the login expired.
      if (!manual && fresh.prompt && this.#executor.isHeld?.(fresh)) {
        return { runId: 0, status: "skipped", summary: say("Waiting for a model sign-in", "等待重新登录模型") };
      }
      schedule = fresh;
      startedAt = Date.now();
      // A follow-up looks again later unless this check tells its person something; past its last day it is off.
      const watchNext = schedule.kind === "watch" ? nextWatchCheck(schedule, startedAt) : undefined;
      if (schedule.kind === "watch") Object.assign(watch, { schedule, last: !manual && watchNext === null });
      const nextEnabled = schedule.kind === "once" || watchNext === null ? false : schedule.enabled;
      const nextRunAt = manual ? undefined : watchNext !== undefined ? watchNext : computeNextRun({ ...schedule, enabled: nextEnabled }, startedAt);
      const scheduledAt = manual ? undefined : (fresh.nextRunAt ?? undefined);
      runId = this.#store.insertScheduleRun(schedule.id, startedAt, { scheduledAt, manual });
      // Advance next_run_at immediately for scheduled triggers so a crash or slow run never double-triggers the same slot.
      // Manual runs leave enabled/nextRunAt untouched so they never shift or disable scheduled cadence.
      if (manual) {
        this.#store.updateScheduleAfterRun(schedule.id, {
          lastRunAt: startedAt,
          lastStatus: "running",
        });
      } else {
        this.#store.updateScheduleAfterRun(schedule.id, {
          enabled: nextEnabled,
          nextRunAt: nextRunAt ?? null,
          lastRunAt: startedAt,
          lastStatus: "running",
        });
      }

      let precheckOutput: string | undefined;
      if (schedule.precheckScript) {
        const scriptOnly = !schedule.prompt;
        const { cwd, env, redact } = await this.#executor.precheckEnv(schedule);
        cursors = cursorPaths(env);
        discardCursor(cursors);
        const timeoutMs = scriptOnly ? schedule.timeoutMinutes * 60_000 : PRECHECK_TIMEOUT_MS;
        const raw = await runPrecheckScript(schedule.precheckScript, cwd, env, timeoutMs, this.#stopController.signal, language);
        // Nothing the script printed is kept, shown, pushed or handed to a model before its secrets are scrubbed.
        const check = redact ? { ...raw, output: redact(raw.output) } : raw;
        if (check.status === "skip") {
          commitCursor(cursors);
          const finishedAt = Date.now();
          this.#store.finishScheduleRun(runId, { finishedAt, status: "skipped", summary: check.output });
          this.#store.updateScheduleAfterRun(schedule.id, {
            lastRunAt: startedAt,
            lastStatus: "skipped",
            lastSummary: check.output,
          });
          return { runId, status: "skipped", summary: check.output };
        }
        if (check.status === "error") {
          discardCursor(cursors);
          const finishedAt = Date.now();
          this.#store.finishScheduleRun(runId, { finishedAt, status: "error", summary: check.output });
          this.#store.updateScheduleAfterRun(schedule.id, {
            lastRunAt: startedAt,
            lastStatus: "error",
            lastSummary: check.output,
          });
          this.#recordOutcome(schedule, "error", check.output, manual);
          return { runId, status: "error", summary: check.output };
        }
        if (scriptOnly) {
          commitCursor(cursors);
          const output = check.output || say("The script finished", "脚本已完成");
          const summary = output.length > 500 ? `${output.slice(0, 500)}…` : output;
          const deliverTo = this.#deliveryTarget(schedule);
          this.#store.finishScheduleRun(runId, { finishedAt: Date.now(), status: "ok", summary, result: output, deliverTo });
          this.#store.updateScheduleAfterRun(schedule.id, { lastRunAt: startedAt, lastStatus: "ok", lastSummary: summary });
          this.#recordOutcome(schedule, "ok", summary, manual);
          if (deliverTo) this.#executor.deliver?.(schedule, runId, output);
          return { runId, status: "ok", summary };
        }
        precheckOutput = check.output || undefined;
      }

      const result = await this.#executor.executeRun(schedule, {
        runId,
        startedAt,
        scheduledAt,
        manual,
        precheckOutput,
        onConversation: (conversationId) => this.#store.setScheduleRunConversation(runId, conversationId),
      });
      if (result.status === "ok" || result.status === "notified" || (result.status !== "blocked" && result.notified)) {
        commitCursor(cursors);
      } else {
        discardCursor(cursors);
      }
      const finishedAt = Date.now();
      const deliverTo = result.status !== "error" && result.status !== "blocked" && result.result ? this.#deliveryTarget(schedule) : undefined;
      this.#store.finishScheduleRun(runId, {
        finishedAt,
        status: result.status,
        summary: result.summary,
        result: result.result,
        conversationId: result.conversationId,
        notified: result.notified,
        deliverTo,
      });
      this.#store.updateScheduleAfterRun(schedule.id, {
        lastRunAt: startedAt,
        lastStatus: result.status,
        lastSummary: result.summary,
      });
      this.#recordOutcome(schedule, result.status, result.summary, manual, nextRunAt !== null && result.retryable !== false);
      if (deliverTo && result.result) this.#executor.deliver?.(schedule, runId, result.result);
      return { runId, status: result.status, summary: result.summary };
    } catch (error) {
      discardCursor(cursors);
      const summary = error instanceof Error ? error.message : String(error);
      const finishedAt = Date.now();
      if (runId > 0) {
        try {
          this.#store.finishScheduleRun(runId, { finishedAt, status: "error", summary });
        } catch {}
      }
      try {
        this.#store.updateScheduleAfterRun(schedule.id, {
          lastRunAt: startedAt,
          lastStatus: "error",
          lastSummary: summary,
        });
        this.#recordOutcome(schedule, "error", summary, manual);
      } catch {}
      return { runId, status: "error", summary };
    } finally {
      this.#activeIds.delete(queuedSchedule.id);
    }
  }

  #deliveryTarget(schedule: ScheduleInfo): string | undefined {
    return schedule.delivery === "conversation" ? this.#executor.deliveryTarget?.(schedule) : undefined;
  }

  #recordOutcome(
    schedule: ScheduleInfo,
    status: Exclude<ScheduleRunStatus, "running" | "skipped">,
    summary: string,
    manual: boolean,
    retryable?: boolean,
  ): void {
    // A manual run never sets off an alert; one that went well still clears the marker.
    if ((manual || this.#stopped) && status !== "ok" && status !== "notified") return;
    const alert = failureStreakAlert(this.#store, schedule.id, status, retryable);
    if (alert) this.#executor.onFailureStreak?.(schedule, summary, alert);
  }
}
