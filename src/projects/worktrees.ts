// Git branch helpers, warm worktree pool, worktree creation, and archive safety inspections.

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { access, readFile, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic-write.ts";
import { clientError } from "../client-errors.ts";
import { branchExists, canonicalPath, git, type Project, run, sanitizeBranchName, slugify, validateBranchPrefix, validateGitRef } from "./common.ts";
import { copyIgnoredFiles, folderCopyPatterns } from "./copy-files.ts";
import { diskFact, setDiskFact } from "./disk-facts.ts";
import { type PrepareQueue, toolPath } from "./scripts.ts";
import { withProjectEnv } from "./session-env.ts";

/** The branch new worktrees start from: upstream's default branch for a fork, else origin's, else the current one. */
export async function defaultBase(repo: string, env?: NodeJS.ProcessEnv): Promise<string | undefined> {
  const remotes = (await git(repo, ["remote"]).catch(() => "")).split("\n").filter(Boolean);
  for (const remote of ["upstream", "origin"]) {
    if (!remotes.includes(remote)) continue;
    const head = await git(repo, ["symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`]).catch(() => "");
    if (head) return head;
    const line = await run("git", ["-C", repo, "ls-remote", "--symref", remote, "HEAD"], { timeout: 20_000, env }).then(
      (r) => r.stdout,
      () => "",
    );
    const branch = /^ref: refs\/heads\/(\S+)\s+HEAD/m.exec(line)?.[1];
    if (branch) return `${remote}/${branch}`;
  }
  return (await git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "")) || undefined;
}

/** Local branches, then remote ones, most recently committed first (for the base-branch picker). */
export async function listBranches(repo: string, limit = 200): Promise<{ current?: string; branches: string[] }> {
  const [current, refs] = await Promise.all([
    git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => undefined),
    git(repo, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads", "refs/remotes"]).catch(() => ""),
  ]);
  const branches = refs.split("\n").filter((ref) => ref && !ref.endsWith("/HEAD") && ref !== "origin" && ref !== "upstream");
  return { current, branches: branches.slice(0, limit) };
}

export type DeleteBranchResult = "deleted" | "missing" | "checked_out" | "unmerged" | "error";

/** Deletes a local branch in `repo` (uses `-D` when forced, e.g. after a squash-merged PR). */
export async function deleteLocalBranch(repo: string, branch: string, force: boolean): Promise<DeleteBranchResult> {
  if (!branch || branch === "HEAD") return "missing";
  let safeBranch: string;
  try {
    safeBranch = validateGitRef(branch, "branch");
  } catch {
    return "error";
  }
  if (!(await branchExists(repo, safeBranch))) return "missing";
  try {
    await run("git", ["-C", repo, "branch", force ? "-D" : "-d", "--", safeBranch], { timeout: 30_000 });
    return "deleted";
  } catch (error) {
    const stderr = (error as { stderr?: string })?.stderr ?? (error instanceof Error ? error.message : "");
    if (/used by worktree|checked out at/i.test(stderr)) return "checked_out";
    if (/not fully merged/i.test(stderr)) return "unmerged";
    return "error";
  }
}

export const WARM_DIR = ".gooko-warm";
/**
 * Files a setup script installs from: when one of them changed between a warm slot's commit and the session's, the
 * setup runs again (dependency manifests and locks, package-manager config, patches, tool versions).
 */
const SETUP_INPUT_RE =
  /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|\.yarnrc\.yml|\.npmrc|bun\.lockb?|Cargo\.(lock|toml)|go\.(sum|mod)|Podfile(\.lock)?|Gemfile(\.lock)?|poetry\.lock|pyproject\.toml|uv\.lock|requirements[^/]*\.txt|composer\.(lock|json)|\.nvmrc|\.node-version|\.tool-versions|mise\.toml)$|(^|\/)(patches|\.yarn\/(patches|plugins|releases))\//;

interface WarmManifest {
  readonly path: string;
  readonly commit: string;
  readonly base: string;
  readonly fingerprint?: string;
  readonly createdAt: number;
  /** False when the setup was left for the session (it reads the session's own variables). Older manifests: true. */
  readonly setupRan?: boolean;
}

/**
 * Whether a setup script reads what only a session has (its other worktrees, its folder, its ports): run in a warm
 * slot it would see none of them, so it runs when a session claims the slot instead.
 */
export function setupUsesSession(file: string | undefined): boolean {
  if (!file || !existsSync(file)) return false;
  try {
    return /\bGOOKO_(DIR_\w+|SESSION_DIR|PORT)\b/.test(readFileSync(file, "utf8"));
  } catch {
    return true;
  }
}

/** Whether a change between two commits touches what a setup installs from (unknown: assume it does). */
async function setupInputsChanged(repo: string, from: string, to: string): Promise<boolean> {
  if (from === to) return false;
  // NUL-separated (no quoting of unusual names) and without rename detection (a renamed lockfile counts on both sides).
  const changed = await git(repo, ["diff", "--name-only", "-z", "--no-renames", from, to]).catch(() => null);
  return changed === null || changed.split("\0").some((file) => SETUP_INPUT_RE.test(file));
}

function warmFingerprint(project: Project): string {
  const primary = project.folders[0]!;
  const hash = createHash("sha256");
  hash.update(canonicalPath(project.repo));
  hash.update("\0");
  hash.update(project.base ?? "HEAD");
  hash.update("\0");
  hash.update(JSON.stringify(folderCopyPatterns(primary)));
  hash.update("\0");
  hash.update(JSON.stringify(Object.entries(project.env).sort(([a], [b]) => a.localeCompare(b))));
  hash.update("\0");
  if (primary.setupFile && existsSync(primary.setupFile)) {
    try {
      hash.update(readFileSync(primary.setupFile));
    } catch {
      hash.update(primary.setupFile);
    }
  }
  return hash.digest("hex").slice(0, 16);
}

const warmManifestFile = (project: Project): string => join(project.worktrees, WARM_DIR, "ready.json");

/** The manifest's text as a manifest for `project` as it is configured now; whether its worktree is still there is the reader's to check. */
function parseWarmManifest(project: Project, text: string): WarmManifest | undefined {
  try {
    const raw = JSON.parse(text) as Partial<WarmManifest>;
    if (typeof raw.path !== "string" || typeof raw.commit !== "string" || typeof raw.base !== "string") return undefined;
    const expectedBase = project.base || "HEAD";
    if (raw.base !== expectedBase) return undefined;
    if (raw.fingerprint && raw.fingerprint !== warmFingerprint(project)) return undefined;
    return {
      path: raw.path,
      commit: raw.commit,
      base: raw.base,
      fingerprint: raw.fingerprint,
      createdAt: typeof raw.createdAt === "number" ? raw.createdAt : 0,
      setupRan: raw.setupRan !== false,
    };
  } catch {
    return undefined;
  }
}

/** Read with synchronous calls: for a caller that is about to claim the worktree, and the first time its state is asked. */
function readWarmManifest(project: Project): WarmManifest | undefined {
  const file = warmManifestFile(project);
  if (!existsSync(file)) return undefined;
  try {
    const manifest = parseWarmManifest(project, readFileSync(file, "utf8"));
    return manifest && existsSync(manifest.path) ? manifest : undefined;
  } catch {
    return undefined;
  }
}

/** The same without holding the event loop while the worktrees' volume answers. */
async function readWarmManifestAsync(project: Project): Promise<WarmManifest | undefined> {
  try {
    const manifest = parseWarmManifest(project, await readFile(warmManifestFile(project), "utf8"));
    if (!manifest) return undefined;
    await access(manifest.path);
    return manifest;
  } catch {
    return undefined;
  }
}

/** By the manifest's path: the same project id under another home or worktree root is another slot. */
const warmFact = (project: Project): string => `warm:${warmManifestFile(project)}`;

/** Removes any warm pool directory and prunes stale git worktree registrations (called on config change or warmPool off). */
export async function invalidateWarmWorktree(project: Project, env?: NodeJS.ProcessEnv, extraRepos: readonly string[] = []): Promise<void> {
  setDiskFact(warmFact(project), false);
  const warmRoot = join(project.worktrees, WARM_DIR);
  if (existsSync(warmRoot)) {
    try {
      await rm(warmRoot, { recursive: true, force: true });
    } catch {}
  }
  const repos = new Set<string>(extraRepos);
  if (project.git) repos.add(project.repo);
  for (const repo of repos) {
    if (repo && existsSync(repo)) {
      await run("git", ["-C", repo, "worktree", "prune"], { timeout: 30_000, env }).catch(() => undefined);
    }
  }
}

/** In-progress warm-pool slot paths so concurrent orphan sweeps never delete a slot mid-build. */
const activeWarmSlots = new Set<string>();

/** Sweeps orphaned `.gooko-warm/slot-*` directories not referenced by a valid `ready.json` manifest. */
export async function sweepOrphanWarmSlots(project: Project, env?: NodeJS.ProcessEnv): Promise<void> {
  const warmRoot = join(project.worktrees, WARM_DIR);
  if (!existsSync(warmRoot)) return;
  if (!project.warmPool) {
    await invalidateWarmWorktree(project, env);
    return;
  }
  const active = readWarmManifest(project);
  const keepPath = active ? canonicalPath(active.path) : undefined;
  let removed = false;
  try {
    for (const name of readdirSync(warmRoot)) {
      if (!name.startsWith("slot-")) continue;
      const full = join(warmRoot, name);
      if (activeWarmSlots.has(full) || activeWarmSlots.has(canonicalPath(full))) continue;
      if (keepPath && canonicalPath(full) === keepPath) continue;
      await rm(full, { recursive: true, force: true });
      removed = true;
    }
    if (!active && existsSync(join(warmRoot, "ready.json"))) {
      unlinkSync(join(warmRoot, "ready.json"));
      setDiskFact(warmFact(project), false);
    }
  } catch {}
  if (removed && project.git && existsSync(project.repo)) {
    await run("git", ["-C", project.repo, "worktree", "prune"], { timeout: 30_000, env }).catch(() => undefined);
  }
}

/**
 * Whether the ready warm slot has fallen behind its base in what its setup installs from (fetches the base first): a
 * session claiming it then would run the whole setup again, so it is better rebuilt in the background now.
 */
export async function warmWorktreeStale(project: Project, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<boolean> {
  const warm = await readWarmManifestAsync(project);
  if (!warm || !project.git) return false;
  // Not behind the repository's lock: a refresh must not keep a project save waiting behind a session's checkout. A fetch
  // that collides with another fails, and the next look tries again.
  await fetchBase(project.repo, warm.base, env, signal);
  const commit = await git(project.repo, ["rev-parse", "--verify", "--end-of-options", `${warm.base}^{commit}`]);
  return warm.setupRan !== false && (await setupInputsChanged(project.repo, warm.commit, commit));
}

/**
 * Whether a pre-warmed standby worktree is ready for `project`. Asked for every project list and by the warm pool's
 * timer, so answered from memory (src/projects/disk-facts.ts): the server sets it when it fills, claims or removes the
 * slot, and a background read catches what changed underneath it.
 */
export function hasWarmWorktree(project: Project): boolean {
  if (!project.git || !project.warmPool) return false;
  return diskFact(warmFact(project), {
    maxAgeMs: 15_000,
    readSync: () => Boolean(readWarmManifest(project)),
    read: async () => Boolean(await readWarmManifestAsync(project)),
  });
}

export interface CreateWorktreeOptions {
  readonly baseOverride?: string;
  readonly signal?: AbortSignal;
  readonly useWarmPool?: boolean;
  readonly onStage?: (stage: "fetch" | "worktree", detail?: string) => void;
}

export interface CreateRepoWorktreeOptions {
  readonly repo: string;
  /** Where the worktree goes (from `allocateSessionWorktrees`). */
  readonly path: string;
  readonly branch: string;
  readonly base?: string;
  readonly signal?: AbortSignal;
  readonly onStage?: (stage: "fetch" | "worktree", detail?: string) => void;
}

/** Keeps Spotlight from indexing every worktree (and its node_modules) under `root`. */
function markNoIndex(root: string): void {
  const marker = join(root, ".metadata_never_index");
  if (existsSync(marker)) return;
  try {
    writeFileSync(marker, "");
  } catch {}
}

export interface SessionWorktreeLayout {
  /** The session's own folder: its worktrees sit side by side in it, each named after its repository. */
  readonly dir: string;
  /** One branch name for all its repositories. */
  readonly branch: string;
  /** Worktree path per repository, in the order given. */
  readonly paths: readonly string[];
}

/**
 * Claims a session folder `<root>/<name>` and one branch name free in every repository (a custom branch is used as
 * given and must not exist yet). `reuseDir` keeps an earlier claim (a retried setup).
 */
export async function allocateSessionWorktrees(opts: {
  readonly root: string;
  readonly slug: string;
  readonly branchPrefix: string;
  readonly branchName?: string;
  readonly repos: readonly string[];
  readonly reuseDir?: string;
  readonly reuseBranch?: string;
}): Promise<SessionWorktreeLayout> {
  mkdirSync(opts.root, { recursive: true });
  markNoIndex(opts.root);
  const requested = sanitizeBranchName(opts.branchName, opts.branchPrefix);
  const prefix = validateBranchPrefix(opts.branchPrefix);
  const takenInAny = async (branch: string) => (await Promise.all(opts.repos.map((repo) => branchExists(repo, branch)))).some(Boolean);
  let dir: string | undefined;
  let branch: string | undefined;
  if (opts.reuseDir && existsSync(opts.reuseDir)) {
    dir = opts.reuseDir;
    branch = opts.reuseBranch ?? requested ?? validateGitRef(prefix + basename(dir), "branch");
  } else {
    if (requested && (await takenInAny(requested))) throw clientError(`Branch already exists: ${requested}`, `分支已存在：${requested}`, "conflict");
    const stem = requested ? slugify(requested.replace(/\//g, "-")) : opts.slug;
    for (let n = 1; !dir; n += 1) {
      const name = n === 1 ? stem : `${stem}-${n}`;
      const candidate = requested ?? validateGitRef(prefix + name, "branch");
      if (!requested && (await takenInAny(candidate))) continue;
      try {
        // Not recursive: an existing folder of that name means it is taken.
        mkdirSync(join(opts.root, name));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
        throw error;
      }
      dir = join(opts.root, name);
      branch = candidate;
    }
  }
  const used = new Set<string>();
  const paths = opts.repos.map((repo) => {
    const stem = basename(repo) || "repo";
    let name = stem;
    for (let n = 2; used.has(name) || existsSync(join(dir!, name)); n += 1) name = `${stem}-${n}`;
    used.add(name);
    return join(dir!, name);
  });
  return { dir: dir!, branch: branch!, paths };
}

async function serializeRepoWorktree<T>(repo: string, fn: () => Promise<T>): Promise<T> {
  // Keyed by the repository's shared git directory: a main checkout and its worktrees share branch names.
  const common = await git(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const key = realpathSync(common);
  const job = (creating.get(key) ?? Promise.resolve()).then(fn);
  const settled = job.catch(() => undefined);
  creating.set(key, settled);
  void settled.finally(() => {
    if (creating.get(key) === settled) creating.delete(key);
  });
  return job;
}

/** Worktree creations per repository, one at a time (`worktree add` and branch creation must not interleave). */
const creating = new Map<string, Promise<unknown>>();

async function fetchBase(repo: string, base: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<void> {
  const [remote, ...rest] = base.split("/");
  const remotes = (await git(repo, ["remote"]).catch(() => "")).split("\n");
  if (rest.length && remote && remotes.includes(remote)) {
    await run("git", ["-C", repo, "fetch", "--quiet", "--", remote, rest.join("/")], { timeout: 180_000, env, signal });
  }
}

/** Removes a half-made worktree and its new branch after a failed or cancelled `worktree add`. */
async function discardWorktree(repo: string, path: string, branch: string, env: NodeJS.ProcessEnv): Promise<void> {
  if (existsSync(path)) {
    try {
      await rm(path, { recursive: true, force: true });
    } catch {}
  }
  await run("git", ["-C", repo, "worktree", "prune"], { timeout: 30_000, env }).catch(() => undefined);
  if (await branchExists(repo, branch)) {
    await run("git", ["-C", repo, "branch", "-D", "--", branch], { timeout: 30_000, env }).catch(() => undefined);
  }
}

/** Creates a worktree of any git repo at `path` on a new `branch` from its freshly fetched base. */
export async function createRepoWorktree(opts: CreateRepoWorktreeOptions, env: NodeJS.ProcessEnv): Promise<{ path: string; branch: string; base: string }> {
  return serializeRepoWorktree(opts.repo, async () => {
    if (opts.signal?.aborted) throw clientError("Setup cancelled", "已取消初始化");
    const base = validateGitRef(opts.base || "HEAD", "base");
    const branch = validateGitRef(opts.branch, "branch");
    // Checked under the repository's lock: a failed attempt below may then delete the branch, which it made itself.
    if (await branchExists(opts.repo, branch)) throw clientError(`Branch already exists: ${branch}`, `分支已存在：${branch}`, "conflict");
    if (existsSync(opts.path)) throw clientError(`Folder already exists: ${opts.path}`, `目录已存在：${opts.path}`, "conflict");
    opts.onStage?.("fetch", base);
    await fetchBase(opts.repo, base, env, opts.signal);
    if (opts.signal?.aborted) throw clientError("Setup cancelled", "已取消初始化");
    mkdirSync(dirname(opts.path), { recursive: true });
    const commit = await git(opts.repo, ["rev-parse", "--verify", "--end-of-options", `${base}^{commit}`]);
    opts.onStage?.("worktree", branch);
    try {
      await run("git", ["-C", opts.repo, "worktree", "add", "--quiet", "--no-track", "-b", branch, "--", opts.path, commit], {
        timeout: 300_000,
        env,
        signal: opts.signal,
      });
      return { path: opts.path, branch, base };
    } catch (error) {
      await discardWorktree(opts.repo, opts.path, branch, env);
      throw error;
    }
  });
}

/** Checks out a branch the repository already has into a worktree of its own at `path` (never deletes the branch). */
export async function checkoutRepoWorktree(opts: Omit<CreateRepoWorktreeOptions, "base">, env: NodeJS.ProcessEnv): Promise<void> {
  return serializeRepoWorktree(opts.repo, async () => {
    if (opts.signal?.aborted) throw clientError("Setup cancelled", "已取消初始化");
    const branch = validateGitRef(opts.branch, "branch");
    if (existsSync(opts.path)) throw clientError(`Folder already exists: ${opts.path}`, `目录已存在：${opts.path}`, "conflict");
    mkdirSync(dirname(opts.path), { recursive: true });
    opts.onStage?.("worktree", branch);
    // A worktree of it whose folder is gone would still count as having it checked out.
    await run("git", ["-C", opts.repo, "worktree", "prune"], { timeout: 30_000, env }).catch(() => undefined);
    try {
      await run("git", ["-C", opts.repo, "worktree", "add", "--quiet", "--", opts.path, branch], { timeout: 300_000, env, signal: opts.signal });
    } catch (error) {
      await rm(opts.path, { recursive: true, force: true }).catch(() => undefined);
      await run("git", ["-C", opts.repo, "worktree", "prune"], { timeout: 30_000, env }).catch(() => undefined);
      throw error;
    }
  });
}

/** Creates the project's primary worktree at `target` from its freshly fetched base (or claims a pre-warmed one). */
export async function createWorktree(
  project: Project,
  target: { readonly path: string; readonly branch: string },
  env: NodeJS.ProcessEnv,
  opts: CreateWorktreeOptions = {},
): Promise<{ path: string; branch: string; warmed?: boolean; needsSetup?: boolean }> {
  return serializeRepoWorktree(project.repo, () => addWorktree(project, target, env, opts));
}

async function addWorktree(
  project: Project,
  target: { readonly path: string; readonly branch: string },
  env: NodeJS.ProcessEnv,
  opts: CreateWorktreeOptions,
): Promise<{ path: string; branch: string; warmed?: boolean; needsSetup?: boolean }> {
  if (opts.signal?.aborted) throw clientError("Setup cancelled", "已取消初始化");
  const base = validateGitRef(opts.baseOverride || project.base || "HEAD", "base");
  const { path } = target;
  const branch = validateGitRef(target.branch, "branch");
  // Checked under the repository's lock: a failed attempt below may then delete the branch, which it made itself.
  if (await branchExists(project.repo, branch)) throw clientError(`Branch already exists: ${branch}`, `分支已存在：${branch}`, "conflict");
  if (existsSync(path)) throw clientError(`Folder already exists: ${path}`, `目录已存在：${path}`, "conflict");
  opts.onStage?.("fetch", base);
  await fetchBase(project.repo, base, env, opts.signal);
  if (opts.signal?.aborted) throw clientError("Setup cancelled", "已取消初始化");
  mkdirSync(dirname(path), { recursive: true });

  // The commit the base points to now, so the new branch starts exactly there.
  const commit = await git(project.repo, ["rev-parse", "--verify", "--end-of-options", `${base}^{commit}`]);
  opts.onStage?.("worktree", branch);

  // Fast path: claim a pre-warmed worktree when using the default base and warm pool is ready.
  if (opts.useWarmPool !== false && project.warmPool && (!opts.baseOverride || opts.baseOverride === project.base)) {
    const warm = readWarmManifest(project);
    if (warm && warm.base === base) {
      const manifestFile = join(project.worktrees, WARM_DIR, "ready.json");
      let moved = false;
      try {
        unlinkSync(manifestFile);
        setDiskFact(warmFact(project), false);
        renameSync(warm.path, path);
        moved = true;
        await run("git", ["-C", project.repo, "worktree", "repair", path], { timeout: 60_000, env });
        await run("git", ["-C", path, "checkout", "--quiet", "-b", branch, commit], { timeout: 60_000, env });
        const deferred = warm.setupRan === false || setupUsesSession(project.folders[0]?.setupFile);
        const needsSetup = deferred || (await setupInputsChanged(project.repo, warm.commit, commit));
        return { path, branch, warmed: true, needsSetup };
      } catch {
        // Fall back cleanly to standard worktree creation if the warm slot could not be claimed.
        const cleanupPath = moved ? path : warm.path;
        if (existsSync(cleanupPath)) await rm(cleanupPath, { recursive: true, force: true });
        await run("git", ["-C", project.repo, "worktree", "prune"], { timeout: 30_000, env }).catch(() => undefined);
      }
    }
  }

  try {
    await run("git", ["-C", project.repo, "worktree", "add", "--quiet", "--no-track", "-b", branch, "--", path, commit], {
      timeout: 300_000,
      env,
      signal: opts.signal,
    });
  } catch (error) {
    await discardWorktree(project.repo, path, branch, env);
    throw error;
  }
  return { path, branch, warmed: false, needsSetup: true };
}

/**
 * Creates one detached pre-warmed worktree in `<project.worktrees>/.gooko-warm/` for instant session starts. With
 * `replace`, a ready one is replaced: it stays claimable until the new one is ready.
 */
export async function refillWarmWorktree(
  project: Project,
  prepare: PrepareQueue,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
  options: { readonly replace?: boolean } = {},
): Promise<boolean> {
  if (!project.git || !project.warmPool || signal?.aborted) return false;
  await sweepOrphanWarmSlots(project, env);
  const previous = readWarmManifest(project);
  if ((previous && !options.replace) || signal?.aborted) return false;
  const base = validateGitRef(project.base || "HEAD", "base");
  const warmRoot = join(project.worktrees, WARM_DIR);
  mkdirSync(warmRoot, { recursive: true });
  const slotPath = join(warmRoot, `slot-${Date.now()}-${randomBytes(2).toString("hex")}`);
  const logFile = join(warmRoot, "warm.log");
  activeWarmSlots.add(slotPath);
  try {
    writeFileSync(logFile, "");
    const commit = await serializeRepoWorktree(project.repo, async () => {
      if (signal?.aborted) throw new Error("aborted");
      await fetchBase(project.repo, base, env, signal);
      if (signal?.aborted) throw new Error("aborted");
      const sha = await git(project.repo, ["rev-parse", "--verify", "--end-of-options", `${base}^{commit}`]);
      await run("git", ["-C", project.repo, "worktree", "add", "--quiet", "--detach", "--", slotPath, sha], { timeout: 300_000, env, signal });
      return sha;
    });
    const primary = project.folders[0]!;
    const patterns = folderCopyPatterns(primary);
    if (patterns.length > 0) {
      await copyIgnoredFiles(project.repo, slotPath, patterns, logFile, signal);
    }
    const setupRan = !setupUsesSession(primary.setupFile);
    if (primary.setupFile && setupRan) {
      if (signal?.aborted) throw new Error("aborted");
      const pathEnv = await toolPath(slotPath);
      if (signal?.aborted) throw new Error("aborted");
      const warmJobId = `warm:${project.id}:${Date.now()}`;
      const onAbort = () => prepare.cancel(warmJobId);
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        const scriptEnv = { ...withProjectEnv(project, env), PATH: pathEnv, GOOKO_MAIN_CHECKOUT: project.repo, GOOKO_WORKTREE: slotPath };
        await prepare.run({ script: primary.setupFile, cwd: slotPath, repo: project.repo, env: scriptEnv }, logFile, { jobId: warmJobId });
      } finally {
        signal?.removeEventListener("abort", onAbort);
      }
    }
    if (signal?.aborted) throw new Error("aborted");
    const manifest: WarmManifest = { path: slotPath, commit, base, fingerprint: warmFingerprint(project), createdAt: Date.now(), setupRan };
    writeFileAtomic(join(warmRoot, "ready.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    setDiskFact(warmFact(project), true);
  } catch {
    if (existsSync(slotPath)) {
      try {
        await rm(slotPath, { recursive: true, force: true });
        // Under the lock: a claim moving a slot between its rename and `worktree repair` must not lose its registration.
        await serializeRepoWorktree(project.repo, () => run("git", ["-C", project.repo, "worktree", "prune"], { timeout: 30_000, env })).catch(() => undefined);
      } catch {}
    }
    return false;
  } finally {
    activeWarmSlots.delete(slotPath);
  }
  // The slot it replaced, unless a session claimed it meanwhile (then it was moved away): only that worktree, removed by
  // its path (no prune, so a claim of the new slot in progress keeps its registration), and outside the repository's lock
  // so a session being created does not wait for a large folder to go. Failing here undoes nothing.
  if (previous && previous.path !== slotPath && existsSync(previous.path)) {
    await run("git", ["-C", project.repo, "worktree", "remove", "--force", "--", previous.path], { timeout: 120_000, env }).catch(() =>
      rm(previous.path, { recursive: true, force: true }).catch(() => undefined),
    );
  }
  return true;
}

/**
 * Checks whether `cwd` is a worktree git registered for `repo` with `branch` checked out, and whether git locked it,
 * in a single `git worktree list --porcelain` call.
 */
export async function inspectWorktree(repo: string, cwd: string, branch: string): Promise<{ readonly owned: boolean; readonly locked: boolean }> {
  if (!cwd || !branch || !existsSync(cwd)) return { owned: false, locked: false };
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return undefined;
    }
  };
  const target = real(cwd);
  if (!target) return { owned: false, locked: false };
  const repoReal = real(repo);
  const list = await git(repo, ["worktree", "list", "--porcelain"]).catch(() => "");
  for (const block of list.split("\n\n")) {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    const ref = /^branch (.+)$/m.exec(block)?.[1];
    if (path && real(path) === target && ref === `refs/heads/${branch}`) {
      const owned = target !== repoReal;
      return { owned, locked: owned && /^locked\b/m.test(block) };
    }
  }
  return { owned: false, locked: false };
}

/**
 * The checkouts git knows for `repo` (itself and its worktrees) that are on a branch; none when git cannot tell. One
 * whose folder is gone (`prunable`, not pruned yet) is left out.
 */
export async function worktreeBranches(repo: string): Promise<{ readonly path: string; readonly branch: string }[]> {
  const list = await git(repo, ["worktree", "list", "--porcelain"]).catch(() => "");
  return list.split("\n\n").flatMap((block) => {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
    return path && branch && !/^prunable\b/m.test(block) ? [{ path, branch }] : [];
  });
}

/**
 * Whether `cwd` is a worktree git has registered for `repo`, with `branch` checked out. Only such a directory is ever
 * deleted on archive.
 */
export async function isOwnedWorktree(repo: string, cwd: string, branch: string): Promise<boolean> {
  return (await inspectWorktree(repo, cwd, branch)).owned;
}

/**
 * Changed or untracked files, whatever the repository's status settings say (untracked files are counted even with
 * status.showUntrackedFiles=no); throws when git cannot tell (never read as "clean").
 */
export async function changedFiles(cwd: string): Promise<number> {
  return (await git(cwd, ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"])).split("\n").filter(Boolean).length;
}

/**
 * Runs ONE `lsof` pass for multiple directories and partitions matching PIDs per directory in memory.
 */
async function processesInMany(dirs: readonly string[], excludePgids?: number | readonly number[]): Promise<Map<string, number[]>> {
  const result = new Map<string, number[]>();
  if (dirs.length === 0) return result;
  const entries: { dir: string; root: string; found: Map<number, number> }[] = [];
  for (const dir of dirs) {
    try {
      entries.push({ dir, root: realpathSync(dir), found: new Map<number, number>() });
    } catch {
      result.set(dir, []);
    }
  }
  if (entries.length === 0) return result;
  const excluded = new Set(typeof excludePgids === "number" ? [excludePgids] : (excludePgids ?? []));
  const out = await run("lsof", ["-a", "-d", "cwd", "-u", String(process.getuid?.() ?? ""), "-Fpgn"], { timeout: 15_000, maxBuffer: 16 << 20 }).then(
    (r) => r.stdout,
    () => {
      throw new Error("lsof did not give a complete answer");
    },
  );
  if (!out.trim()) throw new Error("lsof gave no answer");
  let ownPgid: number | undefined;
  let pid = 0;
  let pgid = 0;
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) {
      pid = Number(line.slice(1));
      pgid = 0;
    } else if (line.startsWith("g")) {
      pgid = Number(line.slice(1));
      if (pid === process.pid) ownPgid = pgid;
    } else if (line.startsWith("n") && pid !== process.pid) {
      if (excluded.has(pgid) || excluded.has(pid)) continue;
      const cwd = line.slice(1);
      for (const entry of entries) {
        if (cwd === entry.root || cwd.startsWith(`${entry.root}/`)) entry.found.set(pid, pgid);
      }
    }
  }
  for (const entry of entries) {
    result.set(
      entry.dir,
      [...entry.found].filter(([, group]) => group !== ownPgid).map(([p]) => p),
    );
  }
  return result;
}

/**
 * Processes whose working directory is inside `dir` (optionally excluding all PIDs in one or more managed process
 * groups). Gooko's own are left out: the git, gh and lsof it runs there itself, often at the same moment.
 */
export async function processesIn(dir: string, excludePgids?: number | readonly number[]): Promise<number[]> {
  return (await processesInMany([dir], excludePgids)).get(dir) ?? [];
}
