// A bash command that takes long goes on in the background, so the conversation is free: the same process, now a job of
// the server (src/jobs/jobs.ts `adopt`), whose end wakes the conversation. Everything else about bash stays Pi's: this
// is only how it runs a command (`BashOperations`).
//
// The command runs from its start the way a job does, its output in a log file and its exit code beside it, so handing
// it over moves no process and breaks no pipe. One that ends before that leaves nothing behind.
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { BashOperations } from "@earendil-works/pi-coding-agent";
import { exitPath, isAlive, logTail, readExit, signalGroup, wrapperArgs } from "../src/jobs/command.ts";

/** How long a command may hold the conversation. */
const FOREGROUND_MS = 60_000;
/** The same once its person has written to be read now. */
const STEERED_MS = 5_000;
/** One about to reach its own time limit is left to: a result now is worth more than a message in a moment. */
const LIMIT_NEAR_MS = 10_000;
/** After the server left it here (too many run already), it is asked again this much later. */
const ASK_AGAIN_MS = 30_000;
const TICK_MS = 100;

export interface HandOver {
  readonly id: string;
  readonly pid: number;
  readonly command: string;
  readonly cwd: string;
  readonly startedAt: number;
  readonly timeoutMs?: number;
}

export interface MoveOptions {
  /** The conversation's folder for logs, the server's too. */
  readonly dir: string;
  readonly foregroundMs?: number;
  readonly steeredMs?: number;
}

export interface MoveCall {
  /** Whether its person has written something the model is to read before it goes on. */
  readonly steered: () => boolean;
  /** Asks the server to take the command over. Once it said yes, the end is the server's to tell. */
  readonly handOver: (command: HandOver) => Promise<{ readonly adopted?: boolean; readonly stopsAfter?: string } | undefined>;
  /** Stops a command the server took over. */
  readonly stop: (id: string) => Promise<unknown>;
}

/** Thrown out of Pi's bash, which has no word for a command that goes on. */
export class MovedToBackground extends Error {
  readonly id: string;
  readonly text: string;
  constructor(id: string, logPath: string, ranMs: number, stopsAfter: string | undefined) {
    super("moved to the background");
    this.id = id;
    const soFar = logTail(logPath, 40, 4000);
    this.text = [
      `Still running after ${Math.round(ranMs / 1000)} seconds, so it goes on in the background as ${id}: the same process, not started again. It has no result yet.`,
      `You get a message with its exit code and last lines when it ends${stopsAfter ? ` (it is stopped after ${stopsAfter})` : ""}. Do not run it again or wait for it in bash: go on with work that does not depend on it, or end your turn and say what you are waiting for.`,
      `Log: ${logPath}`,
      soFar ? `Output so far:\n${soFar}` : "No output so far.",
    ].join("\n");
  }
}

// Pi ends the commands of its own bash when it is stopped; these are ours to end. One handed over is off the list.
const ours = new Set<number>();
let endsWithPi = false;
function endWithPi(pid: number): void {
  ours.add(pid);
  if (endsWithPi) return;
  endsWithPi = true;
  process.on("exit", () => {
    for (const each of ours) signalGroup(each, "SIGKILL");
  });
}

export function movingBashOperations(options: MoveOptions, call: MoveCall): BashOperations {
  const foregroundMs = options.foregroundMs ?? FOREGROUND_MS;
  const steeredMs = options.steeredMs ?? STEERED_MS;
  return {
    async exec(command, cwd, { onData, signal, timeout, env }) {
      if (timeout !== undefined && (!Number.isFinite(timeout) || timeout <= 0)) throw new Error("Invalid timeout: must be a finite number of seconds");
      if (signal?.aborted) throw new Error("aborted");
      if (!existsSync(cwd)) throw new Error(`Working directory does not exist: ${cwd}\nCannot execute bash commands.`);
      const timeoutMs = timeout === undefined ? undefined : timeout * 1000;
      mkdirSync(options.dir, { recursive: true });
      const id = `job_${randomBytes(4).toString("hex")}`;
      const logPath = join(options.dir, `${id}.log`);
      const out = openSync(logPath, "a");
      const log = openSync(logPath, "r");
      const buffer = Buffer.alloc(64 * 1024);
      /** Passes on what the log has that was not read yet; whether there was any. */
      const read = (): boolean => {
        let any = false;
        for (let n = readSync(log, buffer, 0, buffer.length, null); n > 0; n = readSync(log, buffer, 0, buffer.length, null)) {
          any = true;
          onData(Buffer.from(buffer.subarray(0, n)));
        }
        return any;
      };
      const startedAt = Date.now();
      const ran = () => Date.now() - startedAt;
      let child: ChildProcess;
      try {
        child = spawn("/bin/bash", wrapperArgs(command, logPath), { cwd, env, detached: true, stdio: ["ignore", out, out] });
      } finally {
        closeSync(out);
      }
      let ended = false;
      const end = new Promise<void>((resolve, reject) => {
        child.once("exit", () => {
          ended = true;
          resolve();
        });
        child.once("error", reject);
      });
      const pid = child.pid;
      const kill = () => {
        if (pid) signalGroup(pid, "SIGKILL");
      };
      signal?.addEventListener("abort", kill, { once: true });
      let moved = false;
      let timedOut = false;
      let askAt = 0;
      try {
        if (!pid)
          await end; // could not be started: rejects with why
        else endWithPi(pid);
        while (!ended) {
          await Promise.race([end, sleep(TICK_MS)]);
          read();
          if (ended || !pid || signal?.aborted || timedOut) continue;
          const at = ran();
          if (timeoutMs !== undefined && at >= timeoutMs) {
            timedOut = true;
            kill();
            continue;
          }
          const due = at >= foregroundMs || (at >= steeredMs && call.steered());
          if (!due || at < askAt || (timeoutMs !== undefined && timeoutMs - at < LIMIT_NEAR_MS)) continue;
          // From here to the answer the command may end or be stopped: when the server took it, the server tells.
          const answer = await call.handOver({ id, pid, command, cwd, startedAt, ...(timeoutMs !== undefined ? { timeoutMs } : {}) }).catch(() => undefined);
          if (!answer?.adopted) {
            askAt = ran() + ASK_AGAIN_MS;
            continue;
          }
          moved = true;
          if (signal?.aborted) await call.stop(id).catch(() => undefined);
          else throw new MovedToBackground(id, logPath, ran(), answer.stopsAfter);
        }
        // As Pi: what the command left running may still have something to say, until it falls quiet.
        while (!signal?.aborted && !timedOut && ran() < foregroundMs && pid && isAlive(-pid)) {
          await sleep(TICK_MS);
          if (!read()) break;
        }
        read();
        if (signal?.aborted) throw new Error("aborted");
        if (timedOut) throw new Error(`timeout:${timeout}`);
        return { exitCode: readExit(logPath) ?? child.exitCode ?? 1 };
      } finally {
        signal?.removeEventListener("abort", kill);
        closeSync(log);
        if (pid) ours.delete(pid);
        if (moved) child.unref();
        else for (const path of [logPath, exitPath(logPath)]) rmSync(path, { force: true });
      }
    },
  };
}

/** The job of this conversation that runs this very command in this folder, if one does. */
export function runningTwin(dir: string, command: string, cwd: string): string | undefined {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return undefined;
  }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      const job = JSON.parse(readFileSync(join(dir, name), "utf8")) as { id: string; state: string; command: string; cwd: string; pid: number };
      if (job.state !== "running" || job.command !== command.trim() || job.cwd !== cwd) continue;
      if (readExit(join(dir, `${job.id}.log`)) === undefined && isAlive(job.pid)) return job.id;
    } catch {
      // being written, or gone in the meantime
    }
  }
  return undefined;
}
