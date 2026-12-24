// Shared test scaffolding: a throwaway folder per test file, a git repository with an upstream, quiet git.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ClientError } from "../src/client-errors.ts";
import type { GookoHome } from "../src/home.ts";
import { Store } from "../src/store.ts";

export { scratch } from "./temp.ts";

// Every test's saved secrets use a key of its own, never an item in this Mac's Keychain (src/vault/master-key.ts).
process.env.GOOKO_VAULT_KEY ??= randomBytes(32).toString("hex");

/** Where throwaway folders go: the test file's own (temp.ts). */
export const tmpRoot = () => tmpdir();

/** A port of this computer nobody listens on. */
export async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as { port: number };
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

/** `promise`, or a rejection after `ms`; the timer never outlives it (a pending one would hold the test file open). */
export async function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

/** A clone whose remote is named upstream, with one commit on main. */
export function repoWithUpstream(root: string): string {
  const upstream = join(root, "upstream.git");
  git(root, "init", "-q", "--bare", "-b", "main", upstream);
  const repo = join(root, "repo");
  git(root, "clone", "-q", upstream, repo);
  writeFileSync(join(repo, "README.md"), "# repo\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-qm", "init");
  git(repo, "push", "-q", "origin", "HEAD:main");
  git(repo, "remote", "rename", "origin", "upstream");
  return repo;
}

/** A Gooko home in a temp folder (no Pi login: for code that never starts Pi), its worktrees inside it too. */
export function testHome(root: string): GookoHome {
  const home: GookoHome = { root, piDir: join(root, "pi"), sessionsDir: join(root, "sessions"), httpProxy: "http://127.0.0.1:9" };
  mkdirSync(home.sessionsDir, { recursive: true });
  const settings = join(root, "settings.json");
  if (!existsSync(settings)) writeFileSync(settings, `${JSON.stringify({ worktreeRoot: join(root, "worktrees") })}\n`);
  return home;
}

/** The owner of every test store (testStore) and of what tests make for them. */
export const TEST_USER = "u-test";
/** The test owner's own Gooko conversation. */
export const TEST_MAIN = `main_${TEST_USER}`;

/** A Store whose owner is TEST_USER (a fresh Store makes an owner with a random id). */
export function testStore(path: string): Store {
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL)");
  db.prepare("INSERT OR IGNORE INTO users (id, name, role, status, created_at) VALUES (?, 'Owner', 'owner', 'active', 0)").run(TEST_USER);
  db.close();
  return new Store(path);
}

/** For assert.throws/rejects: the error's Chinese text (what a zh-CN client sees) matches `re`. */
export const zhError =
  (re: RegExp) =>
  (error: unknown): boolean => {
    const text = error instanceof ClientError ? error.text.zh : error instanceof Error ? error.message : String(error);
    assert.match(text, re);
    return true;
  };

/** A translator over one locale file's words (apps/desktop/src/locales), for code that takes the app's `t`. */
export const translator = (words: Record<string, string>) => (key: string, vars?: Record<string, string | number>) =>
  (words[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(vars?.[name] ?? ""));
