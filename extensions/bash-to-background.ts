// A bash command that takes long goes on in the background, so the conversation is free: the same process, now a job of
// the server (src/jobs/jobs.ts `adopt`), whose end wakes the conversation. Everything else about bash stays Pi's: this
// is only how it runs a command (`BashOperations`).
//
// The command runs from its start the way a job does, its output in a log file and its exit code beside it, so handing
// it over moves no process and breaks no pipe. One that ends before that leaves nothing behind.
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { setImmediate as nextLoop, setTimeout as sleep } from "node:timers/promises";
import type { BashOperations } from "@earendil-works/pi-coding-agent";
import { exitPath, isAlive, killCommand, logTail, MAX_LOG_BYTES, readExit, recordPath, wrapperArgs } from "../src/jobs/command.ts";

/** How long a command may hold the conversation. */
const FOREGROUND_MS = 60_000;
/** The same once its person has written to be read now. */
const STEERED_MS = 5_000;
/** One about to reach its own time limit is left to: a result now is worth more than a message in a moment. */
const LIMIT_NEAR_MS = 10_000;
/** After the server left it here (too many run already), it is asked again this much later. */
const ASK_AGAIN_MS = 30_000;
const TICK_MS = 100;
/** Read of the log in one go. */
const READ_BYTES = 1024 * 1024;
const LEFTOVER_MS = 2_000;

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
  readonly maxLogBytes?: number;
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
      `You are told its exit code and last lines when it ends${stopsAfter ? ` (it is stopped after ${stopsAfter})` : ""}. Do not run it again or wait for it in bash: go on with work that does not depend on it; with none left, wait with job_status (wait_seconds) if it should end within minutes, or end your turn and say what you are waiting for.`,
      `Log: ${logPath}`,
      soFar ? `Output so far:\n${soFar}` : "No output so far.",
    ].join("\n");
  }
}

/** Whether the server has the command: its record is there before it answers, and stays when the answer is lost. */
const taken = (logPath: string): boolean => existsSync(recordPath(logPath));

// Pi ends the commands of its own bash when it is stopped; these are ours to end. One handed over is off the list.
const ours = new Map<number, string>();
let endsWithPi = false;
function endWithPi(pid: number, logPath: string): void {
  ours.set(pid, logPath);
  if (endsWithPi) return;
  endsWithPi = true;
  process.on("exit", () => {
    for (const [each, log] of ours) if (!taken(log)) killCommand(each);
  });
}

export function movingBashOperations(options: MoveOptions, call: MoveCall): BashOperations {
  const foregroundMs = options.foregroundMs ?? FOREGROUND_MS;
  const steeredMs = options.steeredMs ?? STEERED_MS;
  const maxLogBytes = options.maxLogBytes ?? MAX_LOG_BYTES;
  return {
    async exec(command, cwd, { onData, signal, timeout, env }) {
      if (timeout !== undefined && (!Number.isFinite(timeout) || timeout <= 0)) throw new Error("Invalid timeout: must be a finite number of seconds");
      if (signal?.aborted) throw new Error("aborted");
      if (!existsSync(cwd)) throw new Error(`Working directory does not exist: ${cwd}\nCannot execute bash commands.`);
      const timeoutMs = timeout === undefined ? undefined : timeout * 1000;
      mkdirSync(options.dir, { recursive: true });
      const id = `job_${randomBytes(4).toString("hex")}`;
      const logPath = join(options.dir, `${id}.log`);
      const startedAt = Date.now();
      const ran = () => Date.now() - startedAt;
      let child: ChildProcess | undefined;
      let log: number | undefined;
      let moved = false;
      let timedOut = false;
      let flooded = false;
      let killed = false;
      const kill = () => {
        killed = true;
        if (child?.pid) killCommand(child.pid);
      };
      signal?.addEventListener("abort", kill, { once: true });
      try {
        const out = openSync(logPath, "a");
        try {
          log = openSync(logPath, "r");
          child = spawn("/bin/bash", wrapperArgs(command, logPath), { cwd, env, detached: true, stdio: ["ignore", out, out] });
        } finally {
          closeSync(out);
        }
        const from = log;
        const buffer = Buffer.alloc(64 * 1024);
        /** Passes on what the log has that was not read yet, a part at a time: a file does not hold a fast command back
         * as a pipe does, and Pi has to go on meanwhile. How much it was. */
        const read = (): number => {
          let total = 0;
          while (total < READ_BYTES) {
            const n = readSync(from, buffer, 0, buffer.length, null);
            if (n <= 0) break;
            total += n;
            onData(Buffer.from(buffer.subarray(0, n)));
          }
          return total;
        };
        const { pid } = child;
        let ended = false;
        const end = new Promise<void>((resolve, reject) => {
          child?.once("exit", () => {
            ended = true;
            resolve();
          });
          child?.once("error", reject);
        });
        if (!pid) {
          await end; // could not be started: rejects with why
          throw new Error("The command could not be started");
        }
        endWithPi(pid, logPath);
        const tooBig = () => {
          flooded = fstatSync(from).size > maxLogBytes;
          return flooded;
        };
        /** Reads what there is by now, to the end; nothing more of a flood, which can be gigabytes. */
        const drain = async () => {
          const size = fstatSync(from).size;
          for (let left = size; left > 0 && !signal?.aborted && !flooded; await nextLoop()) {
            const n = read();
            if (!n) break;
            left -= n;
            // What its shell left printing writes faster than this reads: ended now, not once this is through.
            if (killed || fstatSync(from).size <= Math.max(size, maxLogBytes)) continue;
            flooded = true;
            kill();
          }
        };
        let askAt = 0;
        let more = false;
        while (!ended) {
          await Promise.race([end, more ? nextLoop() : sleep(TICK_MS)]);
          more = read() >= READ_BYTES;
          if (ended || killed) continue;
          const at = ran();
          if (timeoutMs !== undefined && at >= timeoutMs) {
            timedOut = true;
            kill();
            continue;
          }
          if (tooBig()) {
            kill();
            continue;
          }
          const due = at >= foregroundMs || (at >= steeredMs && call.steered());
          if (!due || at < askAt || (timeoutMs !== undefined && timeoutMs - at < LIMIT_NEAR_MS)) continue;
          // From here to the answer the command may end or be stopped: when the server took it, the server tells.
          const answer = await call.handOver({ id, pid, command, cwd, startedAt, ...(timeoutMs !== undefined ? { timeoutMs } : {}) }).catch(() => undefined);
          if (!answer?.adopted && !taken(logPath)) {
            askAt = ran() + ASK_AGAIN_MS;
            continue;
          }
          moved = true;
          if (!signal?.aborted) throw new MovedToBackground(id, logPath, ran(), answer?.stopsAfter);
          await call.stop(id).catch(() => undefined);
          throw new Error("aborted");
        }
        // As Pi: what the command left running may still have something to say, until it falls quiet or the time is up.
        await drain();
        const endedAt = ran();
        while (!killed && ran() - endedAt < foregroundMs && isAlive(-pid)) {
          await sleep(TICK_MS);
          if (!read()) break;
          if (timeoutMs !== undefined && ran() >= timeoutMs) timedOut = true;
          if (timedOut || tooBig()) kill();
        }
        await drain();
        if (signal?.aborted) throw new Error("aborted");
        if (timedOut) throw new Error(`timeout:${timeout}`);
        if (flooded) {
          onData(Buffer.from(`\n[Stopped: it printed more than ${Math.round(maxLogBytes / 1024 / 1024)} MB]\n`));
          return { exitCode: 128 + constants.signals.SIGKILL };
        }
        return { exitCode: exitCodeOf(child, logPath) };
      } finally {
        signal?.removeEventListener("abort", kill);
        if (log !== undefined) closeSync(log);
        if (child?.pid) ours.delete(child.pid);
        if (moved) child?.unref();
        else if (!killed && child?.pid && isAlive(-child.pid)) watchLeftover(child.pid, logPath, maxLogBytes);
        else removeLog(logPath);
      }
    },
  };
}

const removeLog = (logPath: string): void => {
  for (const path of [logPath, exitPath(logPath)]) rmSync(path, { force: true });
};

/** Its shell's, or as shells say it for one a signal ended (128 and the signal's number). */
function exitCodeOf(child: ChildProcess, logPath: string): number {
  return readExit(logPath) ?? child.exitCode ?? (child.signalCode ? 128 + (constants.signals[child.signalCode] ?? 0) : 1);
}

/** A command left something running (`server &`) that writes on into its log, where Pi would have closed its pipe: ended when
 * that grows too big; the log goes with it. */
function watchLeftover(pid: number, logPath: string, maxBytes: number): void {
  const timer = setInterval(() => {
    try {
      const alive = isAlive(-pid);
      if (alive && statSync(logPath).size <= maxBytes) return;
      if (alive) killCommand(pid);
      clearInterval(timer);
      removeLog(logPath);
    } catch {
      clearInterval(timer); // its folder is gone
    }
  }, LEFTOVER_MS);
  timer.unref();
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
