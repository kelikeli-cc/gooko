// Per-repository setup script queue, archive script runner, and mise tool PATH resolution.

import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, type WriteStream } from "node:fs";
import { dirname } from "node:path";
import { clientError } from "../client-errors.ts";
import { canonicalPath, run } from "./common.ts";

/** A setup script to run in a fresh worktree; jobs with the same `repo` run one at a time. */
export interface ScriptJob {
  readonly script: string;
  readonly cwd: string;
  /** The repository the worktree belongs to (the queue key). */
  readonly repo: string;
  /** The full environment (project env, Gooko's variables). */
  readonly env: NodeJS.ProcessEnv;
}

export interface PrepareRunOptions {
  readonly jobId?: string;
  readonly timeoutMs?: number;
  readonly onQueued?: () => void;
  readonly onStarted?: () => void;
}

/**
 * Runs prepare scripts serially per repository (different projects run in parallel). Supports cancelling a queued or
 * active job by id, and stops every active process group on shutdown.
 */
export class PrepareQueue {
  readonly #chains = new Map<string, Promise<unknown>>();
  readonly #active = new Map<string, ReturnType<typeof spawn>>();
  readonly #killTimers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #queued = new Map<string, (err: Error) => void>();
  readonly #cancelled = new Set<string>();
  #closed = false;

  run(job: ScriptJob, logFile: string, timeoutOrOpts?: number | PrepareRunOptions): Promise<void> {
    if (this.#closed) return Promise.reject(new Error("Gooko is stopping"));
    const opts: PrepareRunOptions = typeof timeoutOrOpts === "number" ? { timeoutMs: timeoutOrOpts } : (timeoutOrOpts ?? {});
    const timeoutMs = opts.timeoutMs ?? 30 * 60_000;
    const jobId = opts.jobId ?? `${job.repo}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    const key = canonicalPath(job.repo);
    const prev = this.#chains.get(key);
    if (prev !== undefined) opts.onQueued?.();

    let rejectEarly!: (err: Error) => void;
    const earlyCancel = new Promise<never>((_resolve, reject) => {
      rejectEarly = reject;
    });
    // Prevent unhandled rejection if the job completes normally without being cancelled early.
    void earlyCancel.catch(() => undefined);
    this.#queued.set(jobId, rejectEarly);

    const chained = (prev ?? Promise.resolve()).then(() => {
      this.#queued.delete(jobId);
      if (this.#cancelled.delete(jobId)) {
        return Promise.reject(clientError("Setup cancelled", "已取消初始化"));
      }
      if (this.#closed) {
        return Promise.reject(new Error("Gooko is stopping"));
      }
      opts.onStarted?.();
      return this.#run(jobId, job, logFile, timeoutMs);
    });
    const settled = chained.catch(() => undefined);
    this.#chains.set(key, settled);
    void settled.finally(() => {
      if (this.#chains.get(key) === settled) this.#chains.delete(key);
    });
    return Promise.race([chained, earlyCancel]);
  }

  /** Cancels a queued or running setup job by its jobId. Returns true if a tracked job was cancelled. */
  cancel(jobId: string): boolean {
    const queuedReject = this.#queued.get(jobId);
    if (queuedReject) {
      this.#queued.delete(jobId);
      this.#cancelled.add(jobId);
      queuedReject(clientError("Setup cancelled", "已取消初始化"));
      return true;
    }
    const child = this.#active.get(jobId);
    if (child?.pid) {
      this.#cancelled.add(jobId);
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {}
      const existingTimer = this.#killTimers.get(jobId);
      if (existingTimer) clearTimeout(existingTimer);
      const timer = setTimeout(() => {
        this.#killTimers.delete(jobId);
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch {}
      }, 3000);
      timer.unref();
      this.#killTimers.set(jobId, timer);
      return true;
    }
    return false;
  }

  /** Refuses further jobs, stops all running process groups and waits (up to 10 s) for them to exit. */
  async close(): Promise<void> {
    this.#closed = true;
    for (const [id, rejectEarly] of [...this.#queued.entries()]) {
      this.#queued.delete(id);
      this.#cancelled.add(id);
      rejectEarly(new Error("Gooko is stopping"));
    }
    const running = [...this.#active.values()].filter((child) => Boolean(child.pid));
    if (running.length === 0) return;
    const alive = new Set(running);
    const exits = running.map(
      (child) =>
        new Promise<void>((resolve) => {
          child.once("close", () => {
            alive.delete(child);
            resolve();
          });
          try {
            process.kill(-child.pid!, "SIGTERM");
          } catch {}
        }),
    );
    const killTimer = setTimeout(() => {
      for (const child of alive) {
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch {}
      }
    }, 8000);
    killTimer.unref();
    let waitTimer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.all(exits),
        new Promise((resolve) => {
          waitTimer = setTimeout(resolve, 10_000);
          waitTimer.unref();
        }),
      ]);
    } finally {
      clearTimeout(killTimer);
      if (waitTimer) clearTimeout(waitTimer);
    }
  }

  #clearKillTimer(jobId: string): void {
    const t = this.#killTimers.get(jobId);
    if (t) {
      clearTimeout(t);
      this.#killTimers.delete(jobId);
    }
  }

  #run(jobId: string, job: ScriptJob, logFile: string, timeoutMs: number): Promise<void> {
    if (this.#closed) return Promise.reject(new Error("Gooko is stopping"));
    if (!existsSync(job.script)) return Promise.reject(new Error(`setup script missing: ${job.script}`));
    mkdirSync(dirname(logFile), { recursive: true });
    return new Promise((resolvePromise, reject) => {
      const log = createWriteStream(logFile, { flags: "a" });
      log.on("error", () => {});
      const child = spawn("/bin/bash", [job.script], {
        cwd: job.cwd,
        env: job.env,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      this.#active.set(jobId, child);
      child.stdout.pipe(log, { end: false });
      child.stderr.pipe(log, { end: false });
      const timer = setTimeout(() => {
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch {}
      }, timeoutMs);
      timer.unref();
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        this.#clearKillTimer(jobId);
        if (this.#active.get(jobId) === child) this.#active.delete(jobId);
        const wasCancelled = this.#cancelled.delete(jobId);
        endLog(log, () => {
          if (wasCancelled) reject(clientError("Setup cancelled", "已取消初始化"));
          else if (code === 0) resolvePromise();
          else reject(new Error(`setup exited with ${signal ?? code}; log: ${logFile}`));
        });
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        this.#clearKillTimer(jobId);
        if (this.#active.get(jobId) === child) this.#active.delete(jobId);
        this.#cancelled.delete(jobId);
        endLog(log, () => reject(error));
      });
    });
  }
}

/** Ends a script's log and calls `done` once its output is in the file (or the file could not be written). */
function endLog(log: WriteStream, done: () => void): void {
  if (log.closed || log.destroyed) done();
  else log.once("close", done).end();
}

/** Runs a folder's archive script inside its worktree before trash cleanup (120 s timeout, isolated process group). */
export function runArchiveScript(script: string, worktree: string, logFile: string, env: NodeJS.ProcessEnv, timeoutMs = 120_000): Promise<void> {
  if (!existsSync(script)) return Promise.resolve();
  mkdirSync(dirname(logFile), { recursive: true });
  return new Promise((resolvePromise, reject) => {
    const log = createWriteStream(logFile, { flags: "a" });
    log.on("error", () => {});
    const child = spawn("/bin/bash", [script], {
      cwd: worktree,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    let timedOut = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, "SIGTERM");
      } catch {}
      killTimer = setTimeout(
        () => {
          try {
            process.kill(-child.pid!, "SIGKILL");
          } catch {}
        },
        Math.min(5000, Math.max(200, Math.floor(timeoutMs / 2))),
      );
      killTimer.unref();
    }, timeoutMs);
    timer.unref();
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      endLog(log, () => {
        if (code === 0) resolvePromise();
        else if (timedOut) reject(new Error(`archive script timed out after ${Math.round(timeoutMs / 1000)}s; log: ${logFile}`));
        else reject(new Error(`archive script exited with ${signal ?? code}; log: ${logFile}`));
      });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      endLog(log, () => reject(error));
    });
  });
}

const pathCache = new Map<string, { path: string; at: number }>();
const pathPending = new Map<string, Promise<string>>();

/**
 * PATH with the tool versions mise resolves in `cwd` (the server's own Node may differ from a project's). Falls back to
 * the server's PATH when mise is missing or fails.
 */
export async function toolPath(cwd: string): Promise<string> {
  const cached = pathCache.get(cwd);
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached.path;
  const inflight = pathPending.get(cwd);
  if (inflight !== undefined) return inflight;
  const job = (async () => {
    let path = process.env.PATH ?? "/usr/bin:/bin";
    try {
      const { stdout } = await run("mise", ["env", "--json"], { cwd, timeout: 15_000 });
      const resolved = (JSON.parse(stdout) as { PATH?: string }).PATH;
      if (resolved) path = resolved;
    } catch {}
    if (pathCache.size >= 64) {
      const oldest = pathCache.keys().next().value;
      if (oldest !== undefined) pathCache.delete(oldest);
    }
    pathCache.set(cwd, { path, at: Date.now() });
    return path;
  })();
  pathPending.set(cwd, job);
  try {
    return await job;
  } finally {
    pathPending.delete(cwd);
  }
}
