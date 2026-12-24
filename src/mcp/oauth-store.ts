// A person's sign-ins to their MCP servers, in the file Pi keeps them in (`mcp-auth.json` in their Pi directory). Pi
// does not export its store, so this writes the same file under the same locks: a conversation reads a sign-in made
// here on its next turn and refreshes it, and this refreshes one a conversation made (test/mcp-login.test.ts runs the
// pinned Pi on both). A lock is a folder beside what it guards, as proper-lockfile makes them: whoever makes it holds
// it, renews its time while they do, and one not renewed for `stale` was left by a process that died.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { mcpNamespace } from "@earendil-works/pi-mcp";
import { type McpOAuthServerStore, type McpOAuthState, McpRefreshLockBusyError } from "@earendil-works/pi-mcp/oauth";
import { writeFileAtomic } from "../atomic-write.ts";
import { type McpPlace, mcpAuthPath } from "./config.ts";

interface LockTimes {
  /** Pi's own for this lock: with a shorter one here, a holder that lives would lose it. */
  readonly stale: number;
  /** Longer than `stale`, so a lock left behind is waited out. */
  readonly wait: number;
  readonly retry: number;
}
const FILE_LOCK: LockTimes = { stale: 10_000, wait: 15_000, retry: 20 };
const REFRESH_LOCK: LockTimes = { stale: 20_000, wait: 25_000, retry: 100 };

const codeOf = (error: unknown) => (error as { code?: string }).code;

function takeLock(lock: string, stale: number): boolean {
  try {
    mkdirSync(lock);
    return true;
  } catch (error) {
    if (codeOf(error) !== "EEXIST") throw error;
  }
  try {
    if (statSync(lock).mtimeMs < Date.now() - stale) rmdirSync(lock);
  } catch (error) {
    if (codeOf(error) !== "ENOENT") throw error;
  }
  return false;
}

async function withLock<T>(path: string, { stale, wait, retry }: LockTimes, run: () => T | Promise<T>): Promise<T> {
  const lock = `${path}.lock`;
  const end = Date.now() + wait;
  while (!takeLock(lock, stale)) {
    if (Date.now() > end) throw new McpRefreshLockBusyError();
    await sleep(retry);
  }
  const renew = setInterval(() => {
    try {
      utimesSync(lock, new Date(), new Date());
    } catch {}
  }, stale / 2);
  try {
    return await run();
  } finally {
    clearInterval(renew);
    try {
      rmdirSync(lock);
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
    if (!existsSync(path)) writeFileSync(path, "{}", { mode: 0o600 });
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
