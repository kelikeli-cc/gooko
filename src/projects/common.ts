// Shared types, constants, path/ref validators, and git command primitives for projects.

import { execFile } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { access } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { clientError } from "../client-errors.ts";
import type { GookoHome } from "../home.ts";
import { diskFact } from "./disk-facts.ts";

/** Variables a project cannot set: Gooko's own Pi home, proxy and conversation identity. */
export const RESERVED_ENV = /^(PI_CODING_AGENT_DIR|PI_SKIP_VERSION_CHECK|HTTPS?_PROXY|https?_proxy|NO_PROXY|no_proxy|GOOKO_.*)$/;
export const VALID_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const VALID_PROJECT_ID = /^[a-z0-9][a-z0-9-]*$/;
export const MAX_SCRIPT_BYTES = 256 * 1024;
export const MAX_COPY_PATTERNS = 50;
export const MAX_COPY_FILES = 200;
export const MAX_COPY_BYTES = 50 * 1024 * 1024;

export const run = promisify(execFile);

export interface ProjectFolder {
  readonly path: string;
  readonly name: string;
  /** Unique within the project and safe in a variable name: `GOOKO_DIR_<key>`. */
  readonly key: string;
  readonly git: boolean;
  readonly primary: boolean;
  readonly base?: string;
  readonly defaultWorktree: boolean;
  /** Git-ignored file globs copied into this folder's new worktrees before its setup runs. */
  readonly copyFiles: readonly string[];
  /** Absolute path of the setup script run in this folder's new worktrees. */
  readonly setupFile?: string;
  /** Absolute path of the archive script run in this folder's worktrees before they are removed. */
  readonly archiveFile?: string;
}

export interface ProjectFolderInput {
  readonly path: string;
  readonly base?: string;
  readonly worktree?: boolean;
}

export interface Project {
  readonly id: string;
  /** Whose project it is (`user` in project.json). */
  readonly userId: string;
  readonly title: string;
  /** Ordered source folders (index 0 is Primary). */
  readonly folders: readonly ProjectFolder[];
  /** Primary folder path (folders[0].path). */
  readonly repo: string;
  /** Whether the primary folder is a git repository. */
  readonly git: boolean;
  /** Whether any folder in this project is a git repository. */
  readonly hasGit: boolean;
  /** New sessions get a worktree unless asked otherwise. */
  readonly worktree: boolean;
  /** Keep one pre-warmed standby worktree ready in the background (primary git folder only). */
  readonly warmPool: boolean;
  readonly base?: string;
  /** Where its worktrees go. */
  readonly worktrees: string;
  readonly branchPrefix: string;
  /** The project's own prefix (unset: the settings' one applies). */
  readonly ownBranchPrefix?: string;
  /** Absolute path of an on-demand start/dev script file (`start.sh`), run in the primary worktree. */
  readonly start?: string;
  readonly env: Readonly<Record<string, string>>;
  readonly instructions?: string;
  /** project.json `prFollow`: checks that are process gates, how the team wants PR feedback handled, and `auto`: whether its PRs are followed without asking (unset: its person's setting). */
  readonly prFollow: { readonly ignoredChecks: readonly string[]; readonly instructions?: string; readonly auto?: boolean };
}

/** What the app or Gooko edits (all optional except folders on creation). */
export interface ProjectInput {
  readonly id?: string;
  /** Whose a new project is; an existing one keeps its person. */
  readonly userId: string;
  readonly title?: string;
  /** Ordered source folders (index 0 is Primary). */
  readonly folders?: readonly (string | ProjectFolderInput)[];
  /** Shorthand single-folder path (equivalent to `folders: [path]`). */
  readonly path?: string;
  readonly worktree?: boolean;
  readonly warmPool?: boolean;
  readonly base?: string;
  readonly branchPrefix?: string;
  /** The source folder `setupScript`, `archiveScript`, `copyFiles` and the `*From` fields apply to (default: Primary). */
  readonly folder?: string;
  /** File-backed setup script content ("" removes it). */
  readonly setupScript?: string;
  /** Use the setup script file of this other source folder of the project. */
  readonly setupFrom?: string;
  /** File-backed on-demand start/dev script content ("" removes it). */
  readonly startScript?: string;
  /** File-backed archive script content ("" removes it). */
  readonly archiveScript?: string;
  /** Use the archive script file of this other source folder of the project. */
  readonly archiveFrom?: string;
  /** Git-ignored file globs copied into new worktrees before setup runs. */
  readonly copyFiles?: readonly string[];
  readonly env?: Record<string, string>;
  readonly instructions?: string;
  /** Whether its PRs are followed without asking; null: as its person set for all projects. */
  readonly autoFollowPrs?: boolean | null;
}

export const projectsRoot = (home: Pick<GookoHome, "root">) => join(home.root, "projects");
export const isDir = (path: string) => existsSync(path) && statSync(path).isDirectory();
export const isGit = (path: string) => existsSync(join(path, ".git"));
/**
 * `isGit` for what is asked all the time (every load of the project list): from memory, refreshed off the event loop
 * (src/projects/disk-facts.ts). `onChange`: a folder became a repository, or stopped being one.
 */
export const isGitKnown = (path: string, onChange?: () => void): boolean =>
  diskFact(`git:${path}`, {
    maxAgeMs: 60_000,
    readSync: () => isGit(path),
    read: () =>
      access(join(path, ".git")).then(
        () => true,
        () => false,
      ),
    ...(onChange ? { onChange } : {}),
  });

export function hasUnsafeRefChars(value: string): boolean {
  if (/[~^:?*[\]\\]/.test(value)) return true;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** Strict git ref validation to prevent flag injection (`--exec=...`, `--upload-pack=...`) and malformed refs. */
const REF_LABELS = { branch: { en: "branch name", zh: "分支名" }, base: { en: "base branch", zh: "基础分支" } } as const;

export function validateGitRef(raw: string, kind: keyof typeof REF_LABELS = "branch"): string {
  const label = REF_LABELS[kind];
  const ref = raw.trim();
  if (
    !ref ||
    ref.length > 200 ||
    ref === "@" ||
    ref.startsWith("-") ||
    ref.startsWith(".") ||
    ref.startsWith("/") ||
    ref.endsWith("/") ||
    ref.endsWith(".") ||
    ref.endsWith(".lock") ||
    hasUnsafeRefChars(ref) ||
    ref.includes("..") ||
    ref.includes("@{") ||
    ref.includes("//") ||
    ref.includes("/.") ||
    ref.includes(".lock/") ||
    ref.split("/").some((seg) => !seg || seg.startsWith("-") || seg.startsWith("."))
  ) {
    throw clientError(`Invalid ${label.en}: ${raw}`, `${label.zh}不合法：${raw}`, "invalid_params");
  }
  return ref;
}

/** Validates an optional git branch prefix (empty string means unset). */
export function validateBranchPrefix(raw: string): string {
  const prefix = raw.trim();
  if (!prefix) return "";
  const segments = prefix.replace(/\/+$/, "").split("/");
  if (
    prefix.length > 64 ||
    prefix.startsWith("-") ||
    prefix.startsWith(".") ||
    prefix.startsWith("/") ||
    prefix.endsWith(".") ||
    prefix.endsWith(".lock") ||
    hasUnsafeRefChars(prefix) ||
    prefix.includes("..") ||
    prefix.includes("@{") ||
    prefix.includes("//") ||
    prefix.includes("/.") ||
    prefix.includes(".lock/") ||
    segments.some((seg) => !seg || seg.startsWith("-") || seg.startsWith("."))
  ) {
    throw clientError(`Invalid branch prefix: ${raw}`, `分支前缀不合法：${raw}`, "invalid_params");
  }
  return prefix;
}

/** Resolves a target path and verifies it stays strictly inside `root` (works for both existing and new files). */
export function resolveWithin(root: string, target: string): string | undefined {
  if (!existsSync(root)) return undefined;
  let realRoot: string;
  try {
    realRoot = realpathSync(root);
  } catch {
    return undefined;
  }
  const inside = (candidate: string) => candidate === realRoot || candidate.startsWith(`${realRoot}/`);
  if (existsSync(target)) {
    try {
      const real = realpathSync(target);
      return inside(real) ? real : undefined;
    } catch {
      return undefined;
    }
  }
  const base = basename(target);
  if (!base || base === "." || base === "..") return undefined;
  const parent = dirname(target);
  if (!existsSync(parent)) return undefined;
  try {
    const realParent = realpathSync(parent);
    if (!inside(realParent)) return undefined;
    return join(realParent, base);
  } catch {
    return undefined;
  }
}

export function canonicalPath(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return resolve(file);
  }
}

/** Upper-case variable-name form of a folder name (`web-app` -> `WEB_APP`). */
export function folderKeyBase(name: string): string {
  const key = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return /^[A-Z]/.test(key) ? key : `F_${key || "DIR"}`;
}

/** Short, branch- and path-safe name from a title (ASCII; Chinese titles fall back to "session"). */
export function slugify(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug || "session";
}

/** The slug a session was made with, out of its id: its title may have changed since, or be in a script a branch cannot have. */
export function sessionSlug({ id, project }: { readonly id: string; readonly project: string | null }): string {
  return slugify(id.slice(`${project ?? "chat"}-`.length).replace(/-[0-9a-f]{6}$/, ""));
}

export const git = async (cwd: string, args: string[], timeout = 60_000) =>
  (await run("git", ["-C", cwd, ...args], { timeout, maxBuffer: 8 << 20 })).stdout.trim();

export const branchExists = async (repo: string, branch: string) =>
  run("git", ["-C", repo, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).then(
    () => true,
    () => false,
  );

/** Sanitizes an optional user-supplied branch name (returns undefined if blank; throws on unsafe git ref chars). */
export function sanitizeBranchName(raw: string | undefined, prefix: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const cleaned = trimmed.replace(/^\/+|\/+$/g, "");
  if (cleaned.length > 100) throw clientError("The branch name is too long (100 characters at most)", "分支名太长（最多 100 字符）");
  validateGitRef(cleaned, "branch");
  const safePrefix = validateBranchPrefix(prefix);
  // Keep explicit slash-prefixed names verbatim; prepend the project's branchPrefix to bare names.
  const finalBranch = cleaned.includes("/") || !safePrefix ? cleaned : `${safePrefix}${cleaned}`;
  return validateGitRef(finalBranch, "branch");
}
