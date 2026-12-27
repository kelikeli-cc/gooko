// Git-ignored file glob matching, previewing, and APFS-clonefile copying into fresh worktrees.

import { appendFileSync, chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { type ClientLanguage, clientError, type LocalText, pick } from "../client-errors.ts";
import type { CopyFilesPreview } from "../protocol.ts";
import { isGit, MAX_COPY_BYTES, MAX_COPY_FILES, MAX_COPY_PATTERNS, type ProjectFolder, run } from "./common.ts";

/**
 * Glob patterns from a `.worktreeinclude` file (Codex's convention, gitignore syntax): a name without a slash matches
 * at any depth, a trailing slash means a whole directory, a leading slash anchors at the root. Negations are skipped.
 */
export function worktreeIncludePatterns(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    let pattern = line.trim();
    if (!pattern || pattern.startsWith("#") || pattern.startsWith("!")) continue;
    const dirOnly = pattern.endsWith("/");
    pattern = pattern.replace(/\/+$/, "");
    const anchored = pattern.includes("/");
    pattern = pattern.replace(/^\/+/, "");
    if (!pattern) continue;
    if (!anchored) pattern = `**/${pattern}`;
    if (dirOnly) pattern = `${pattern}/**`;
    out.push(pattern);
  }
  return out;
}

/** What a folder's new worktrees get copied: its own copyFiles, else its main checkout's `.worktreeinclude`. */
export function folderCopyPatterns(folder: Pick<ProjectFolder, "path" | "copyFiles">): string[] {
  if (folder.copyFiles.length > 0) return [...folder.copyFiles];
  const file = join(folder.path, ".worktreeinclude");
  if (!existsSync(file)) return [];
  try {
    return worktreeIncludePatterns(readFileSync(file, "utf8")).slice(0, MAX_COPY_PATTERNS);
  } catch {
    return [];
  }
}

/** Validates and normalizes `copyFiles` glob patterns (relative, no traversal, capped). */
export function normalizeCopyFiles(patterns: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of patterns) {
    const pattern = raw.trim();
    if (!pattern) continue;
    if (isAbsolute(pattern) || pattern.startsWith("/") || pattern.startsWith("~")) {
      throw clientError(`File copy rules must use relative paths: ${pattern}`, `文件复制规则只能使用相对路径：${pattern}`);
    }
    if (/(^|\/)\.\.(\/|$)/.test(pattern) || pattern.includes("\\") || pattern.includes("\0") || pattern.startsWith(":")) {
      throw clientError(`Invalid file copy rule: ${pattern}`, `文件复制规则无效：${pattern}`, "invalid_params");
    }
    if (!seen.has(pattern)) {
      seen.add(pattern);
      out.push(pattern);
    }
  }
  if (out.length > MAX_COPY_PATTERNS) {
    throw clientError(
      `You can add at most ${MAX_COPY_PATTERNS} file copy rules (currently ${out.length})`,
      `最多可添加 ${MAX_COPY_PATTERNS} 条文件复制规则（当前 ${out.length} 条）`,
    );
  }
  return out;
}

/** Lists git-ignored files in `repo` matching `patterns`, enforcing safety and size limits. */
export async function previewCopyFiles(repo: string, patterns: readonly string[], language?: ClientLanguage): Promise<CopyFilesPreview> {
  const preview = await scanCopyFiles(repo, patterns);
  const { overLimit, ...rest } = preview;
  return overLimit ? { ...rest, overLimit: pick(overLimit, language) } : rest;
}

async function scanCopyFiles(repo: string, patterns: readonly string[]): Promise<Omit<CopyFilesPreview, "overLimit"> & { overLimit?: LocalText }> {
  const normalized = normalizeCopyFiles(patterns);
  if (normalized.length === 0) {
    return { files: [], totalFiles: 0, totalBytes: 0, truncated: false };
  }
  if (!isGit(repo)) {
    return { files: [], totalFiles: 0, totalBytes: 0, truncated: false };
  }
  const realRepo = realpathSync(repo);
  let stdout: string;
  try {
    const res = await run("git", ["-C", repo, "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", ...normalized.map((p) => `:(glob)${p}`)], {
      timeout: 10_000,
      maxBuffer: 4 << 20,
    });
    stdout = res.stdout;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/maxBuffer|ETIMEDOUT|killed/i.test(message)) {
      throw clientError(
        "File copy rules matched too many files or timed out. Narrow the rules and avoid large folders like node_modules.",
        "文件复制规则匹配的文件过多或超时，请缩小匹配范围（避免匹配 node_modules 等大目录）",
      );
    }
    throw clientError(`Couldn’t match files to copy: ${message}`, `匹配待复制文件失败：${message}`);
  }

  const candidates = [...new Set(stdout.split("\0").filter(Boolean))].sort();
  const files: { path: string; size: number }[] = [];
  let totalFiles = 0;
  let totalBytes = 0;
  let overLimit: LocalText | undefined;

  for (const rel of candidates) {
    const full = join(repo, rel);
    let lst: ReturnType<typeof lstatSync>;
    try {
      lst = lstatSync(full);
    } catch {
      continue;
    }
    let size = 0;
    if (lst.isSymbolicLink()) {
      let real: string;
      try {
        real = realpathSync(full);
      } catch {
        continue;
      }
      if (real !== realRepo && !real.startsWith(`${realRepo}/`)) continue;
      let st: ReturnType<typeof statSync>;
      try {
        st = statSync(real);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      size = st.size;
    } else if (lst.isFile()) {
      let real: string;
      try {
        real = realpathSync(full);
      } catch {
        continue;
      }
      if (real !== realRepo && !real.startsWith(`${realRepo}/`)) continue;
      size = lst.size;
    } else {
      continue;
    }

    totalFiles += 1;
    totalBytes += size;
    if (files.length < MAX_COPY_FILES) {
      files.push({ path: rel, size });
    }
    if (!overLimit && totalFiles > MAX_COPY_FILES) {
      overLimit = {
        en: `More files match than allowed (at most ${MAX_COPY_FILES}); narrow the rules`,
        zh: `匹配文件数超过上限（最多 ${MAX_COPY_FILES} 个），请缩小规则范围`,
      };
    } else if (!overLimit && totalBytes > MAX_COPY_BYTES) {
      const mb = Math.round(MAX_COPY_BYTES / (1024 * 1024));
      overLimit = {
        en: `The matched files are larger than allowed (at most ${mb} MB); narrow the rules`,
        zh: `匹配文件总大小超过上限（最多 ${mb} MB），请缩小规则范围`,
      };
    }
    // Stop scanning once both file-list display and limits are already exceeded.
    if (overLimit && totalFiles > MAX_COPY_FILES + 50) break;
  }

  return {
    files,
    totalFiles,
    totalBytes,
    truncated: totalFiles > MAX_COPY_FILES,
    ...(overLimit ? { overLimit } : {}),
  };
}

const insideDir = (root: string, path: string) => path === root || path.startsWith(`${root}/`);

/** Copies matched git-ignored files from `repo` into a fresh `worktree` using APFS clonefile when supported. */
export async function copyIgnoredFiles(repo: string, worktree: string, patterns: readonly string[], logFile?: string, signal?: AbortSignal): Promise<number> {
  if (patterns.length === 0) return 0;
  if (signal?.aborted) throw clientError("Setup cancelled", "已取消初始化");
  const preview = await scanCopyFiles(repo, patterns);
  if (signal?.aborted) throw clientError("Setup cancelled", "已取消初始化");
  const log = (line: string) => {
    if (!logFile) return;
    mkdirSync(dirname(logFile), { recursive: true });
    appendFileSync(logFile, `${line}\n`);
  };
  if (preview.overLimit) {
    log(`[copyFiles] aborted: ${preview.overLimit.en}`);
    throw clientError(`Files to copy exceed the limit: ${preview.overLimit.en}`, `待复制文件超出上限：${preview.overLimit.zh}`);
  }
  const realWorktree = realpathSync(worktree);
  let copied = 0;
  for (const item of preview.files) {
    if (signal?.aborted) throw clientError("Setup cancelled", "已取消初始化");
    const src = join(repo, item.path);
    const dst = join(worktree, item.path);
    if (existsSync(dst)) {
      log(`[copyFiles] skipped existing: ${item.path}`);
      continue;
    }
    mkdirSync(dirname(dst), { recursive: true });
    // A symlinked folder in the new checkout must not lead the copy outside it.
    if (!insideDir(realWorktree, realpathSync(dirname(dst)))) {
      log(`[copyFiles] skipped outside the worktree: ${item.path}`);
      continue;
    }
    const st = statSync(src);
    copyFileSync(src, dst, constants.COPYFILE_FICLONE);
    chmodSync(dst, st.mode & 0o777);
    log(`[copyFiles] copied: ${item.path}`);
    copied += 1;
  }
  log(`[copyFiles] done: ${copied} files (${preview.totalBytes} bytes)`);
  return copied;
}
