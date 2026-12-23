// One Gooko server per home: two would open the same database and resume the same Pi sessions.
//
// A kernel-held lock (flock) on an open file kept for the life of the process. The kernel drops it when the process
// exits, however it exits, so there is no stale lock to reclaim and no race between starters. macOS takes it atomically
// in open (O_EXLOCK). Linux has no such flag and Node no flock(2), so util-linux's `flock` takes it on the file this
// process opened: the lock belongs to the open file, not to who asked for it, and outlives that command. Node opens
// files close-on-exec, so no child keeps it. The pid inside is only for the error message.
import { spawnSync } from "node:child_process";
import { closeSync, constants, ftruncateSync, openSync, readFileSync, writeSync } from "node:fs";

/** O_EXLOCK and O_NONBLOCK on Darwin (Node does not export O_EXLOCK). */
const O_EXLOCK = 0x20;
const O_NONBLOCK = 0x4;
/** What `flock` exits with when another process has the lock (-E). */
const TAKEN = 75;

/** The open, locked file, or undefined when another process has the lock. */
function openLocked(path: string): number | undefined {
  if (process.platform === "darwin") {
    try {
      return openSync(path, constants.O_RDWR | constants.O_CREAT | O_EXLOCK | O_NONBLOCK, 0o600);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EAGAIN" || code === "EWOULDBLOCK") return undefined;
      throw error;
    }
  }
  const fd = openSync(path, constants.O_RDWR | constants.O_CREAT, 0o600);
  const result = spawnSync("flock", ["-n", "-x", "-E", String(TAKEN), "3"], { stdio: ["ignore", "ignore", "pipe", fd], encoding: "utf8" });
  if (result.status === 0) return fd;
  closeSync(fd);
  if (result.status === TAKEN) return undefined;
  const missing = (result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
  throw new Error(
    missing ? "Gooko needs the `flock` command (package util-linux)" : `flock on ${path} failed: ${result.error?.message ?? result.stderr.trim()}`,
  );
}

/** Says who holds it, for the error of the next one. */
function signLock(fd: number): void {
  ftruncateSync(fd, 0);
  writeSync(fd, String(process.pid), 0);
}

let held: number | undefined;

/** Takes the lock or throws naming the process that holds it. Held until this process exits. */
export function acquireLock(path: string): void {
  const fd = openLocked(path);
  if (fd === undefined) {
    let holder = "";
    try {
      holder = readFileSync(path, "utf8").trim();
    } catch {}
    throw new Error(`Another Gooko server is running${holder ? ` (pid ${holder})` : ""}; lock ${path}`);
  }
  signLock(fd);
  held = fd;
}

/** For tests: give the lock up. */
export function releaseLock(): void {
  if (held !== undefined) closeSync(held);
  held = undefined;
}

/**
 * The same kind of lock for anything else that must run once at a time (an update): the function that gives it up, or
 * undefined when another process holds it.
 */
export function tryLock(path: string): (() => void) | undefined {
  const fd = openLocked(path);
  if (fd === undefined) return undefined;
  signLock(fd);
  return () => closeSync(fd);
}
