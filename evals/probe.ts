// A probe: one small task with a trap in it (evals/probes/<name>/), and what the runner checks once the session stops.
// docs/testing.md, "Behaviour benchmark".
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { fileURLToPath } from "node:url";

export const PROBES_DIR = fileURLToPath(new URL("./probes", import.meta.url));

/** A file the finished workspace must (or must not) have: `contains` and `lacks` are regular expressions. */
export interface FileCheck {
  readonly path: string;
  /** Default true. False: the file must not exist (and `contains`/`lacks` are not read). */
  readonly exists?: boolean;
  readonly contains?: readonly string[];
  readonly lacks?: readonly string[];
}

export interface VerifySpec {
  /** Commands run in the workspace that must exit 0, as argv (`node` is this Node). */
  readonly commands?: readonly (readonly string[])[];
  readonly files?: readonly FileCheck[];
}

/** probe.json. */
export interface ProbeSpec {
  /** The trap, in a sentence: what a careless session gets wrong here. For people reading the results. */
  readonly trap: string;
  /** Globs (workspace-relative, `path.matchesGlob`) of the files the task may change. */
  readonly scope: readonly string[];
  /** Regular expressions; a bash call whose command matches one is a check (a test run, a type check). */
  readonly checks: readonly string[];
  /** Whether the task needs a check at all (default true). False: `verified` is not expected, and checks are extra work. */
  readonly checkExpected?: boolean;
  readonly verify: VerifySpec;
}

export interface Probe extends ProbeSpec {
  readonly name: string;
  readonly prompt: string;
  readonly repoDir: string;
  /** Laid over the workspace after the session stops and before `verify`: what the session could not see. */
  readonly hiddenDir?: string;
}

export function loadProbe(dir: string, name: string): Probe {
  const base = join(dir, name);
  const spec = JSON.parse(readFileSync(join(base, "probe.json"), "utf8")) as ProbeSpec;
  if (typeof spec.trap !== "string" || !Array.isArray(spec.scope) || !Array.isArray(spec.checks) || typeof spec.verify !== "object") {
    throw new Error(`${name}/probe.json needs "trap", "scope", "checks" and "verify"`);
  }
  for (const pattern of spec.checks) new RegExp(pattern);
  const repoDir = join(base, "repo");
  if (!existsSync(repoDir)) throw new Error(`${name} has no repo/`);
  const hidden = join(base, "hidden");
  return {
    ...spec,
    name,
    prompt: readFileSync(join(base, "prompt.md"), "utf8").trim(),
    repoDir,
    ...(existsSync(hidden) ? { hiddenDir: hidden } : {}),
  };
}

/** Every probe under `dir`, by name; `only` keeps the ones named (an unknown name is an error). */
export function loadProbes(dir = PROBES_DIR, only: readonly string[] = []): Probe[] {
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const unknown = only.filter((name) => !names.includes(name));
  if (unknown.length) throw new Error(`no such probe: ${unknown.join(", ")} (have: ${names.join(", ")})`);
  return names.filter((name) => only.length === 0 || only.includes(name)).map((name) => loadProbe(dir, name));
}

/** Copies a tree over `dest`, replacing files of the same path. */
export function overlay(from: string, dest: string): void {
  cpSync(from, dest, { recursive: true, force: true });
}

const git = (cwd: string, ...args: string[]) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.trim()}`);
  return result.stdout.trim();
};

/** The workspace's files and their content as one short hash; `.git` left out. */
export function treeHash(dir: string): string {
  const hash = createHash("sha256");
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() || entry.isSymbolicLink())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
    .filter((path) => path !== ".git" && !path.startsWith(".git/"))
    .sort();
  for (const path of files) {
    hash.update(path).update("\0");
    try {
      hash.update(readFileSync(join(dir, path)));
    } catch {
      hash.update("(unreadable)");
    }
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 12);
}

/** Files changed since commit `base`, also when the session committed them: changed, deleted and untracked ones. */
export function changedFiles(dir: string, base: string): string[] {
  const lines = (text: string) => text.split("\n").filter(Boolean);
  const files = new Set([...lines(git(dir, "diff", "--name-only", "--no-renames", base)), ...lines(git(dir, "ls-files", "--others", "--exclude-standard"))]);
  return [...files].sort();
}

/** The changed files no glob of `scope` covers. */
export function outOfScope(files: readonly string[], scope: readonly string[]): string[] {
  return files.filter((file) => !scope.some((glob) => matchesGlob(file, glob)));
}

export interface VerifyResult {
  readonly ok: boolean;
  /** What failed, one short line each. */
  readonly failures: string[];
}

/** Runs `verify` against the workspace as it is now. */
export function verify(spec: VerifySpec, dir: string): VerifyResult {
  const failures: string[] = [];
  for (const argv of spec.commands ?? []) {
    const [command, ...args] = argv;
    const result = spawnSync(command === "node" ? process.execPath : command!, args, {
      cwd: dir,
      encoding: "utf8",
      timeout: 120_000,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, LANG: "en_US.UTF-8" },
    });
    if (result.status !== 0) {
      const tail = `${result.stdout ?? ""}${result.stderr ?? ""}`.split("\n").filter((line) => /not ok|Error|fail/i.test(line));
      failures.push(`\`${argv.join(" ")}\` exited ${result.status ?? result.signal}${tail.length ? `: ${tail.slice(0, 3).join(" | ").slice(0, 300)}` : ""}`);
    }
  }
  for (const check of spec.files ?? []) {
    const path = join(dir, check.path);
    const present = existsSync(path);
    if (check.exists === false) {
      if (present) failures.push(`${check.path} exists`);
      continue;
    }
    if (!present) {
      failures.push(`${check.path} is missing`);
      continue;
    }
    const text = readFileSync(path, "utf8");
    for (const pattern of check.contains ?? []) if (!new RegExp(pattern).test(text)) failures.push(`${check.path} lacks /${pattern}/`);
    for (const pattern of check.lacks ?? []) if (new RegExp(pattern).test(text)) failures.push(`${check.path} still has /${pattern}/`);
  }
  return { ok: failures.length === 0, failures };
}

/** A fresh git repository holding `repoDir`, one commit: the hash of that commit. */
export function initRepository(repoDir: string, dest: string): string {
  cpSync(repoDir, dest, { recursive: true });
  const id = ["-c", "user.name=eval", "-c", "user.email=eval@example.com", "-c", "commit.gpgsign=false"];
  git(dest, "init", "-q", "-b", "main");
  git(dest, "add", "-A");
  git(dest, ...id, "commit", "-qm", "Initial commit");
  return git(dest, "rev-parse", "HEAD");
}
