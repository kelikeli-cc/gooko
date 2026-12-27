// A person's sign-ins to their MCP servers, in the file Pi keeps them in (`mcp-auth.json` in their Pi directory). Pi
// does not export its store, so this writes the same file under the same locks: a conversation reads a sign-in made
// here on its next turn and refreshes it, and this refreshes one a conversation made (test/mcp-login.test.ts runs the
// pinned Pi on both). A lock is a folder beside what it guards, as proper-lockfile makes them: whoever makes it holds
// it, renews its time while they do, and one not renewed for `stale` was left by a process that died.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { mcpNamespace } from "@earendil-works/pi-mcp";
import { type McpOAuthServerStore, type McpOAuthState, McpRefreshLockBusyError } from "@earendil-works/pi-mcp/oauth";
import { writeFileAtomic } from "../atomic-write.ts";
import { clientError } from "../client-errors.ts";
import { type McpPlace, mcpAuthPath } from "./config.ts";

interface LockKind {
  /** Pi's own for this lock: with a shorter one here, a holder that lives would lose it. */
  readonly stale: number;
  /** Longer than `stale`, so a lock left behind is waited out. */
  readonly wait: number;
  readonly retry: number;
  /** Somebody else held it for the whole wait. */
  readonly busy: () => Error;
}
const FILE_LOCK: LockKind = {
  stale: 10_000,
  wait: 15_000,
  retry: 20,
  // Not Pi's error for the refresh lock: a sign-in takes that one as "skip the refresh, open the browser".
  busy: () => clientError("Another program is using the saved sign-ins. Try again in a moment.", "其他程序正在使用已保存的登录信息，请稍后再试", "unavailable"),
};
const REFRESH_LOCK: LockKind = { stale: 20_000, wait: 25_000, retry: 100, busy: () => new McpRefreshLockBusyError() };

const codeOf = (error: unknown) => (error as { code?: string }).code;

const timeOf = (lock: string) => statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
const isStale = (lock: string, stale: number) => (timeOf(lock) ?? Number.POSITIVE_INFINITY) < Date.now() - stale;

/** The time on the lock taken, by which its holder knows it as its own; undefined while somebody else has it. */
function takeLock(lock: string, stale: number): number | undefined {
  try {
    mkdirSync(lock);
    return timeOf(lock);
  } catch (error) {
    if (codeOf(error) !== "EEXIST") throw error;
  }
  if (!isStale(lock, stale)) return undefined;
  // Another waiter may have taken it over since that look: moved aside first, which only one can do, and put back if
  // it turns out to be the other's new one.
  const aside = `${lock}.${randomUUID()}`;
  try {
    renameSync(lock, aside);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  }
  if (isStale(aside, stale)) rmdirSync(aside);
  else renameSync(aside, lock);
  return undefined;
}

async function withLock<T>(path: string, { stale, wait, retry, busy }: LockKind, run: () => T | Promise<T>): Promise<T> {
  const lock = `${path}.lock`;
  const end = Date.now() + wait;
  let held = takeLock(lock, stale);
  while (held === undefined) {
    if (Date.now() > end) throw busy();
    await sleep(retry);
    held = takeLock(lock, stale);
  }
  // Another time on it: this process stood still for `stale` (the computer slept) and somebody took the lock over.
  const ours = () => timeOf(lock) === held;
  const renew = setInterval(() => {
    try {
      if (!ours()) return;
      utimesSync(lock, new Date(), new Date());
      held = timeOf(lock);
    } catch {}
  }, stale / 2);
  try {
    return await run();
  } finally {
    clearInterval(renew);
    try {
      if (ours()) rmdirSync(lock);
    } catch {}
  }
}

type States = Record<string, McpOAuthState | undefined>;

/** The sign-in to the server of this name at this URL. `remove` says whether there was one. */
export function signInStore(place: McpPlace, name: string, url: string): McpOAuthServerStore & { remove(): Promise<boolean> } {
  // By name and URL; by the URL alone in files of an older Pi, which the first server at that URL takes over.
  const oldKey = String(new URL(url));
  const key = `${mcpNamespace(name)}|${oldKey}`;

  /** `change` returns whether it changed anything. */
  const edit = async (change: (states: States) => boolean): Promise<States> => {
    const path = mcpAuthPath(place);
    mkdirSync(place.piDir, { recursive: true, mode: 0o700 });
    try {
      // Only if it is not there: another process may be storing the first sign-in right now.
      writeFileSync(path, "{}", { mode: 0o600, flag: "wx" });
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error;
    }
    const file = realpathSync(path);
    return withLock(file, FILE_LOCK, () => {
      const states = JSON.parse(readFileSync(file, "utf8").trim() || "{}") as States;
      if (change(states)) writeFileAtomic(file, `${JSON.stringify(states, null, 2)}\n`, 0o600);
      return states;
    });
  };

  return {
    load: async () => {
      const states = await edit((all) => {
        if (all[key] || !all[oldKey]) return false;
        all[key] = all[oldKey];
        delete all[oldKey];
        return true;
      });
      return states[key];
    },
    save: async (state) => {
      await edit((states) => {
        states[key] = state;
        return true;
      });
    },
    remove: async () => {
      let had = false;
      await edit((states) => {
        had = Boolean(states[key] ?? states[oldKey]);
        delete states[states[key] ? key : oldKey];
        return had;
      });
      return had;
    },
    withRefreshLock: (run) => {
      mkdirSync(place.piDir, { recursive: true, mode: 0o700 });
      return withLock(join(place.piDir, `mcp-auth-refresh-${createHash("sha256").update(key).digest("hex").slice(0, 16)}`), REFRESH_LOCK, run);
    },
  };
}
