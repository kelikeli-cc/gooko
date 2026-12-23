// Which release of Gooko this server is. Three ways to install it: a git checkout (`source`: the release is the commit),
// the copy inside the app (`app`, docs/install.md) or the server's own package for a machine without the app
// (`standalone`, docs/server.md). The last two are packaged: `release.json` gives the version and build, and there is
// no `.git`. Updates compare these ids, and the app compares them with its own.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gitAvailable } from "./git-available.ts";

/** The directory the server runs from: the checkout, or the `server` folder of a packaged copy. */
export const INSTALL_DIR = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");

export interface Release {
  readonly mode: "app" | "standalone" | "source";
  /** What updates compare: `version+build` for a packaged copy, the commit for a checkout. */
  readonly id: string;
  readonly version: string;
  readonly build?: number;
  readonly commit?: string;
}

/** Written beside `package.json` when a copy is packaged (apps/desktop/scripts/server-bundle.mjs, scripts/server-package.mjs). */
export interface ReleaseFile {
  readonly version: string;
  readonly build: number;
  readonly commit?: string;
  /** The server's own package; the app's copy says nothing. */
  readonly kind?: "standalone";
}

export const appReleaseId = (version: string, build: number) => `${version}+${build}`;

export function readReleaseFile(dir: string): ReleaseFile | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(dir, "release.json"), "utf8")) as Partial<ReleaseFile>;
    if (typeof raw.version !== "string" || !Number.isInteger(raw.build)) return undefined;
    return {
      version: raw.version,
      build: raw.build as number,
      ...(typeof raw.commit === "string" ? { commit: raw.commit } : {}),
      ...(raw.kind === "standalone" ? { kind: raw.kind } : {}),
    };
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
  if (file) {
    const { kind, ...release } = file;
    return { mode: kind ?? "app", id: appReleaseId(file.version, file.build), ...release };
  }
  let version = "0.0.0";
  try {
    version = (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version?: string }).version ?? version;
  } catch {}
  const commit = gitCommit(dir);
  return { mode: "source", id: commit ?? "unknown", version, ...(commit ? { commit } : {}) };
}

/** How a person runs Gooko's command line here: the package's own command, or the checkout's script. */
export const cliCommand = (dir = INSTALL_DIR): string => (readReleaseFile(dir)?.kind === "standalone" ? "gooko-server" : "node src/cli.ts");
