// How a background command is run and followed: a wrapper in a process group of its own, its output in a log file, its
// exit code in a file beside it. The server starts one with it (src/jobs/jobs.ts), and so does the bash tool in each
// Pi (extensions/bash-to-background.ts), so a command that takes long can go from one to the other as it runs.
import { execFileSync } from "node:child_process";
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";

/** Runs the command as Pi's bash tool does, and leaves its exit code where the server looks for it. The wrapper's own
 * messages ("Killed: 9 /bin/bash -c ...") stay out of the output, and it outlives a command that signals its whole
 * group (`trap 'kill 0' EXIT`) to write that code. */
const WRAPPER = 'trap : TERM INT HUP; exec 3>&2 2>/dev/null; /bin/bash -c "$1" 2>&3 3>&-; code=$?; printf "%s\\n" "$code" > "$2.tmp" && mv -f "$2.tmp" "$2"';

/** A log past this is a command gone wrong (a loop printing): it is stopped. */
export const MAX_LOG_BYTES = 200 * 1024 * 1024;

export const JOB_ID = /^job_[0-9a-f]{8}$/;

/** Arguments of `/bin/bash` for a command with this log. The exit file comes last: it is how the process is known. */
export const wrapperArgs = (command: string, logPath: string): string[] => ["-c", WRAPPER, "gooko-job", command, exitPath(logPath)];

export const exitPath = (logPath: string) => logPath.replace(/\.log$/, ".exit");
export const recordPath = (logPath: string) => logPath.replace(/\.log$/, ".json");

export function readExit(logPath: string): number | undefined {
  try {
    const code = Number.parseInt(readFileSync(exitPath(logPath), "utf8").trim(), 10);
    return Number.isInteger(code) ? code : undefined;
  } catch {
    return undefined;
  }
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal escape sequences (colours, cursor moves) are not output anyone reads
const TERMINAL_ESCAPES = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/** The last lines of a log, from its last 16 KB. */
export function logTail(logPath: string, lines: number, chars: number): string {
  let fd: number | undefined;
  try {
    fd = openSync(logPath, "r");
    const size = statSync(logPath).size;
    const length = Math.min(size, 16 * 1024);
    const buf = Buffer.alloc(length);
    const read = readSync(fd, buf, 0, length, size - length);
    const text = buf
      .subarray(0, read)
      .toString("utf8")
      .replace(TERMINAL_ESCAPES, "")
      .replace(/\r(?!\n)/g, "\n");
    const tail = text
      .split("\n")
      .filter((line, index, all) => index < all.length - 1 || line)
      .slice(-lines)
      .join("\n");
    return tail.length > chars ? `…${tail.slice(-chars)}` : tail;
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Whether a process (or, given a negative pid, a process group) is still there. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * The process groups of these commands and of all that descends from them. A command's own group is not all of it: a
 * shell with job control (`set -m`) and Node's `detached` put what they start in groups of their own. Only what still
 * hangs from the command by its parents is found, so ask before signalling anything. The commands are session leaders
 * (`detached`): a descendant's group is always one of theirs.
 */
export function commandGroups(pids: readonly number[]): number[] {
  const groups = new Set(pids);
  let table: number[][];
  try {
    const out = execFileSync("ps", ["-axo", "pid=,ppid=,pgid="], { encoding: "utf8", timeout: 5000 });
    table = out.split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  } catch {
    return [...groups];
  }
  const children = Map.groupBy(table, ([, ppid]) => ppid);
  const seen = new Set(pids);
  for (const parent of seen) {
    for (const [pid, , pgid] of children.get(parent) ?? []) {
      if (!pid || !pgid) continue;
      seen.add(pid);
      groups.add(pgid);
    }
  }
  return [...groups];
}

/** Signals a process group; false when it is gone. */
export function signalGroup(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

/**
 * Ends a command and what it started at once. macOS signals the members of a group one by one, and a killed child can
 * wake its shell to start the next part of the command (`a; b`): stopped first, as Pi does.
 */
export function killCommand(pid: number): void {
  if (process.platform === "darwin") signalGroup(pid, "SIGSTOP");
  const groups = commandGroups([pid]);
  if (process.platform === "darwin") for (const group of groups) signalGroup(group, "SIGSTOP");
  for (const group of groups) signalGroup(group, "SIGKILL");
}

/** Whether `pid` is the wrapper of the job with this log: its command line ends with the job's exit file. */
export function isJobProcess(pid: number, logPath: string): boolean {
  try {
    return execFileSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 5000 })
      .trimEnd()
      .endsWith(` ${exitPath(logPath)}`);
  } catch {
    return false;
  }
}
