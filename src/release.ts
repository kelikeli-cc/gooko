// Which release of Gooko this server is. Two ways to install it (docs/install.md): a git checkout (`source`: the
// release is the commit) or the copy inside the app (`app`: `release.json`, written when the app is packaged, gives
// the version and build; there is no `.git`). Updates compare these ids, and the app compares them with its own.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gitAvailable } from "./git-available.ts";

/** The directory the server runs from: the checkout, or `Gooko Server.app/Contents/Resources/server`. */
export const INSTALL_DIR = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");

export interface Release {
  readonly mode: "app" | "source";
  /** What updates compare: `version+build` for the app's copy, the commit for a checkout. */
  readonly id: string;
  readonly version: string;
  readonly build?: number;
  readonly commit?: string;
}

/** Written by apps/desktop/scripts/server-bundle.mjs beside `package.json` in the app's copy. */
interface ReleaseFile {
  readonly version: string;
  readonly build: number;
  readonly commit?: string;
}

export const appReleaseId = (version: string, build: number) => `${version}+${build}`;

export function readReleaseFile(dir: string): ReleaseFile | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(dir, "release.json"), "utf8")) as Partial<ReleaseFile>;
    if (typeof raw.version !== "string" || !Number.isInteger(raw.build)) return undefined;
    return { version: raw.version, build: raw.build as number, ...(typeof raw.commit === "string" ? { commit: raw.commit } : {}) };
  } catch {
    return undefined;
  }
}

export function gitCommit(dir: string): string | undefined {
  if (!gitAvailable()) return undefined;
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 }).trim() || undefined;
  } catch {
    return undefined;
  }
}

let running: Release | undefined;
/**
 * The release this server process runs: read once, at its start. The install can move on without a restart (a `git
 * pull` in the checkout, an update stopped after its switch); `currentRelease()` reads the install as it is now.
 */
export function runningRelease(): Release {
  running ??= currentRelease();
  return running;
}

export function currentRelease(dir = INSTALL_DIR): Release {
  const file = readReleaseFile(dir);
  if (file) return { mode: "app", id: appReleaseId(file.version, file.build), ...file };
  let version = "0.0.0";
  try {
    version = (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version?: string }).version ?? version;
  } catch {}
  const commit = gitCommit(dir);
  return { mode: "source", id: commit ?? "unknown", version, ...(commit ? { commit } : {}) };
}
