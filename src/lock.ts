// One Gooko server per home: two would open the same database and resume the same Pi sessions.
//
// A kernel-held lock: the file is opened with O_EXLOCK (macOS flock taken atomically by open) and kept open for the
// life of the process. The kernel drops it when the process exits, however it exits, so there is no stale lock to
// reclaim and no race between starters. The pid inside is only for the error message.
import { closeSync, constants, ftruncateSync, openSync, readFileSync, writeSync } from "node:fs";

/** O_EXLOCK and O_NONBLOCK on Darwin (Node does not export O_EXLOCK). */
const O_EXLOCK = 0x20;
const O_NONBLOCK = 0x4;

let held: number | undefined;

/** Takes the lock or throws naming the process that holds it. Held until this process exits. */
export function acquireLock(path: string): void {
  if (process.platform !== "darwin") throw new Error("Gooko's server lock needs macOS (O_EXLOCK)");
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDWR | constants.O_CREAT | O_EXLOCK | O_NONBLOCK, 0o600);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EAGAIN" && code !== "EWOULDBLOCK") throw error;
    let holder = "";
    try {
      holder = readFileSync(path, "utf8").trim();
    } catch {}
    throw new Error(`Another Gooko server is running${holder ? ` (pid ${holder})` : ""}; lock ${path}`);
  }
  ftruncateSync(fd, 0);
  writeSync(fd, String(process.pid), 0);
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
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDWR | constants.O_CREAT | O_EXLOCK | O_NONBLOCK, 0o600);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EAGAIN" || code === "EWOULDBLOCK") return undefined;
    throw error;
  }
  ftruncateSync(fd, 0);
  writeSync(fd, String(process.pid), 0);
  return () => closeSync(fd);
}
