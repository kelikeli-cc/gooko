// "Use this Mac's Pi sign-ins": Gooko's `auth.json` becomes a link to the host's own Pi sign-in file, so
// both share one set of tokens (a copy would refresh the other's rotating tokens invalid). Pi writes the file in place
// under a lock on its real path, so the link survives. Only the owner turns it on; nothing else of `~/.pi` is read,
// and this file is the only place that names it (scripts/guard.mjs).
import { existsSync, linkSync, lstatSync, mkdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { clientError } from "../client-errors.ts";
import type { GookoHome } from "../home.ts";
import type { PiLinkState } from "./types.ts";

/** The host's own Pi sign-in file. */
export const hostPiAuth = (userHome = homedir()) => join(userHome, ".pi", "agent", "auth.json");

const gookoAuth = (home: GookoHome) => join(home.piDir, "auth.json");
/** Gooko's own sign-ins while linked, put back when the link is removed. */
const keptAuth = (home: GookoHome) => join(home.piDir, "auth.json.before-pi-link");
/** Pi's lock on a sign-in file (proper-lockfile): a `<real path>.lock` directory, taken over when older than this. */
const LOCK_STALE_MS = 30_000;

const linkTarget = (path: string): string | undefined => {
  try {
    return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : undefined;
  } catch {
    return undefined;
  }
};

const present = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/**
 * Runs `change` holding Pi's own lock on each file, so no Pi process is between reading and writing one (an OAuth
 * refresh) while the link changes under it. All the locks or none on each try, and `change` is synchronous: nothing
 * is held while waiting, and no holder outlives Pi's idea of a stale lock. `change` checks its own preconditions again.
 */
async function underLocks<T>(files: () => readonly string[], change: () => T, waitMs = 20_000): Promise<T> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const locks = [
      ...new Set(
        files()
          .filter(existsSync)
          .map((file) => `${realpathSync(file)}.lock`),
      ),
    ].sort();
    const held: string[] = [];
    const release = () => {
      for (const lock of held.splice(0)) rmSync(lock, { recursive: true, force: true });
    };
    let busy = false;
    for (const lock of locks) {
      try {
        mkdirSync(lock);
        held.push(lock);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          release();
          throw error;
        }
        try {
          if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { recursive: true, force: true });
        } catch {}
        busy = true;
        break;
      }
    }
    if (!busy) {
      try {
        return change();
      } finally {
        release();
      }
    }
    release();
    if (Date.now() > deadline) throw clientError("Sign-ins are being updated. Try again in a moment.", "登录信息正在更新，请稍后再试", "unavailable");
    await sleep(100);
  }
}

/** Both names are one file (a hard link) or the same link: what an interrupted link leaves behind. */
const sameFile = (a: string, b: string): boolean => {
  try {
    const [x, y] = [lstatSync(a), lstatSync(b)];
    return x.isSymbolicLink() && y.isSymbolicLink() ? readlinkSync(a) === readlinkSync(b) : x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
};

/** Puts Gooko's own file back over the link (none: no sign-ins until the next login). Under the locks. */
const restoreOwn = (home: GookoHome): void => {
  const target = gookoAuth(home);
  if (present(keptAuth(home))) renameSync(keptAuth(home), target);
  else unlinkSync(target);
};

export function piLinkState(home: GookoHome, userHome = homedir()): PiLinkState {
  const source = hostPiAuth(userHome);
  const linked = linkTarget(gookoAuth(home)) === source;
  const size = statSync(source, { throwIfNoEntry: false })?.size;
  const exists = size !== undefined;
  // Nobody signed in to that Pi (`{}`, with or without a line end): there is nothing to use.
  const holds = exists && size > 3;
  return { available: holds || linked, linked, dangling: linked && !exists };
}

/** Links Gooko's sign-ins to the host's Pi; Gooko's own file is kept aside, not deleted. */
export async function linkPiAuth(home: GookoHome, userHome = homedir()): Promise<PiLinkState> {
  const source = hostPiAuth(userHome);
  const target = gookoAuth(home);
  const kept = keptAuth(home);
  const next = `${target}.link-tmp`;
  await underLocks(
    () => [source, target],
    () => {
      if (linkTarget(target) === source) return;
      if (!existsSync(source))
        throw clientError("The computer running Gooko has no Pi sign-ins to use", "运行 Gooko 的电脑上没有可用的 Pi 登录", "not_configured");
      if (sameFile(target, kept)) rmSync(kept);
      const own = present(target);
      if (own && present(kept))
        throw clientError(
          `A backup of Gooko’s earlier sign-ins already exists at ${kept}. Move or remove that file first.`,
          `${kept} 中仍保留着 Gooko 之前的登录备份文件，请先移走或删除该文件`,
          "conflict",
        );
      rmSync(next, { force: true });
      symlinkSync(source, next);
      try {
        // A second name for Gooko's file first, then the link replaces the first name in one step: at no moment is
        // there no auth.json (Pi would create an empty one).
        const ownLink = own ? linkTarget(target) : undefined;
        if (ownLink) symlinkSync(ownLink, kept);
        else if (own) linkSync(target, kept);
        try {
          renameSync(next, target);
        } catch (error) {
          if (own) rmSync(kept, { force: true });
          throw error;
        }
      } finally {
        rmSync(next, { force: true });
      }
    },
  );
  return piLinkState(home, userHome);
}

/** Stops using the host's Pi sign-ins and puts Gooko's own back (none: sign in again). */
export async function unlinkPiAuth(home: GookoHome, userHome = homedir()): Promise<PiLinkState> {
  const source = hostPiAuth(userHome);
  const target = gookoAuth(home);
  if (linkTarget(target) === source)
    await underLocks(
      () => [source, keptAuth(home)],
      () => {
        if (linkTarget(target) === source) restoreOwn(home);
      },
    );
  return piLinkState(home, userHome);
}

/** A link whose file is gone goes back to Gooko's own sign-ins, before a Pi process recreates the host's file empty. */
export async function repairPiLink(home: GookoHome, userHome = homedir()): Promise<boolean> {
  const source = hostPiAuth(userHome);
  if (!piLinkState(home, userHome).dangling) return false;
  return underLocks(
    () => [keptAuth(home)],
    () => {
      if (linkTarget(gookoAuth(home)) !== source || existsSync(source)) return false;
      restoreOwn(home);
      return true;
    },
  );
}
