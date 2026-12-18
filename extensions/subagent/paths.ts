// Where a subagent works, and who else uses this host (said in its prompt, not enforced: docs/multi-user.md §0.1).

import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface MultiUserPrivacy {
  /** Root holding every person's folder (`<gookoHome>/users`), set only on multi-user hosts. */
  readonly usersRoot: string;
  /** This person's own folder under `usersRoot` (`<gookoHome>/users/<userId>`). */
  readonly ownUserDir: string;
}

const UNICODE_SPACES_RE = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/** Normalizes paths the same way Pi's file tools do (trim, Unicode spaces, leading `@`, `file://`, leading `~`). */
export function normalizeUserPath(raw: string): string {
  let text = raw.replace(UNICODE_SPACES_RE, " ").trim();
  if (text.startsWith("@")) text = text.slice(1).trim();
  if (/^file:\/\//i.test(text)) {
    try {
      text = fileURLToPath(text);
    } catch {
      // Keep raw string; subsequent resolution/existence checks will reject invalid URIs.
    }
  }
  if (text === "~") return homedir();
  if (text.startsWith("~/")) return join(homedir(), text.slice(2));
  return text;
}

function nativeRealpath(p: string): string {
  try {
    return typeof realpathSync.native === "function" ? realpathSync.native(p) : realpathSync(p);
  } catch {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  }
}

/** Resolves symlinks on the deepest existing ancestor so non-existent leaf paths still get canonicalized. */
export function resolveCanonicalPath(targetPath: string, baseCwd: string): string {
  const expanded = normalizeUserPath(targetPath);
  const abs = isAbsolute(expanded) ? resolve(expanded) : resolve(normalizeUserPath(baseCwd), expanded);
  const missingTail: string[] = [];
  let cursor = abs;
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) break;
    missingTail.unshift(cursor.slice(parent.length).replace(/^\/+/, ""));
    cursor = parent;
  }
  const realBase = nativeRealpath(cursor);
  return missingTail.length > 0 ? join(realBase, ...missingTail) : realBase;
}

/** Reads multi-user privacy boundaries from `GOOKO_USERS_ROOT` and `GOOKO_USER_DIR` (both unset on single-user hosts). */
export function readMultiUserPrivacy(env: NodeJS.ProcessEnv = process.env): MultiUserPrivacy | undefined {
  const rawRoot = env.GOOKO_USERS_ROOT?.trim();
  const rawOwn = env.GOOKO_USER_DIR?.trim();
  if (!rawRoot || !rawOwn) return undefined;
  return {
    usersRoot: resolveCanonicalPath(rawRoot, "/"),
    ownUserDir: resolveCanonicalPath(rawOwn, "/"),
  };
}
