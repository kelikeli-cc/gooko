// Git status, branch commits, bounded working/branch diffs, and base branch synchronization.

import { spawn } from "node:child_process";
import { access, lstat, open as openFile, readFile, readlink, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { type ClientLanguage, clientError, pick } from "../client-errors.ts";
import type { PrInfo, SessionCommitInfo, SessionDiffFile, SessionDiffResponse } from "../protocol.ts";
import { git, run, validateGitRef } from "./common.ts";
import { fetchPrInfo } from "./github.ts";
import { changedFiles } from "./worktrees.ts";

export interface GitFacts {
  readonly branch?: string;
  readonly head?: string;
  readonly lastCommit?: string;
  /** Changed or untracked files. */
  readonly dirty?: number;
  /** The first 200 of them: git's two-letter status (trimmed), path, and optional line counts. */
  readonly files?: readonly { readonly status: string; readonly path: string; readonly added?: number; readonly removed?: number }[];
  readonly insertions?: number;
  readonly deletions?: number;
  readonly ahead?: number;
  readonly behind?: number;
  readonly pr?: PrInfo;
  readonly commits?: readonly SessionCommitInfo[];
}

/** Parses `git log --format=... --numstat` into structured commits ahead of `base` (or recent HEAD commits if no base). */
export async function listBranchCommits(cwd: string, base?: string, limit = 30): Promise<SessionCommitInfo[]> {
  const safeBase = base ? validateGitRef(base, "base") : undefined;
  const range = safeBase ? `${safeBase}..HEAD` : "HEAD";
  const sepChar = "\u001e";
  const field = "\u001f";
  const out = await run(
    "git",
    [
      "-C",
      cwd,
      "log",
      "-n",
      String(limit),
      `--format=${sepChar}%H${field}%h${field}%s${field}%an${field}%at${field}%b${field}`,
      "--numstat",
      "--end-of-options",
      range,
    ],
    { timeout: 15_000, maxBuffer: 4 << 20 },
  )
    .then((r) => r.stdout)
    .catch(() => "");
  if (!out.trim()) return [];
  const commits: SessionCommitInfo[] = [];
  for (const chunk of out.split(sepChar).filter((c) => c.trim())) {
    const parts = chunk.split(field);
    if (parts.length < 6) continue;
    const [hash, shortHash, subject, author, tsRaw, bodyRaw, numstatRaw = ""] = parts;
    let files = 0;
    let added = 0;
    let removed = 0;
    for (const line of numstatRaw.split("\n")) {
      const m = /^(\d+|-)\t(\d+|-)\t.+/.exec(line);
      if (!m) continue;
      files += 1;
      if (m[1] !== "-") added += Number(m[1]);
      if (m[2] !== "-") removed += Number(m[2]);
    }
    const body = bodyRaw?.trim();
    commits.push({
      hash: hash!.trim(),
      shortHash: shortHash!.trim(),
      subject: subject!.trim(),
      ...(body ? { body } : {}),
      author: author!.trim(),
      timestamp: Number(tsRaw) * 1000,
      ...(files > 0 ? { files, added, removed } : {}),
    });
  }
  return commits;
}

const EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** Parses `git status --porcelain -z` (handles CJK filenames and renames cleanly without quoting). */
function parseStatusZ(raw: string): { status: string; path: string; oldPath?: string }[] {
  const out: { status: string; path: string; oldPath?: string }[] = [];
  const tokens = raw.split("\0");
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const path = entry.slice(3);
    const st = xy.trim() || "?";
    // In `git status --porcelain -z`, R/C entries emit `XY newPath\0oldPath\0`.
    const isRename = xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C";
    const oldPath = isRename ? tokens[++i] : undefined;
    out.push({ status: st, path, ...(oldPath ? { oldPath } : {}) });
  }
  return out;
}

/** Parses `git diff --numstat -z` (unquoted paths; renames emit `<add>\t<del>\t\0<old>\0<new>\0`). */
function parseNumstatZ(raw: string): { path: string; oldPath?: string; added: number; removed: number; binary: boolean }[] {
  const out: { path: string; oldPath?: string; added: number; removed: number; binary: boolean }[] = [];
  const tokens = raw.split("\0");
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry) continue;
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(entry);
    if (!m) continue;
    const binary = m[1] === "-" && m[2] === "-";
    const added = binary ? 0 : Number(m[1]);
    const removed = binary ? 0 : Number(m[2]);
    const rest = m[3]!;
    if (rest === "") {
      const oldPath = tokens[++i];
      const newPath = tokens[++i];
      if (newPath) out.push({ path: newPath, oldPath, added, removed, binary });
    } else {
      out.push({ path: rest, added, removed, binary });
    }
  }
  return out;
}

/** Parses `git diff --name-status -z` (returns map of newPath -> { status, oldPath }). */
function parseNameStatusZ(raw: string): Map<string, { status: string; oldPath?: string }> {
  const map = new Map<string, { status: string; oldPath?: string }>();
  const tokens = raw.split("\0");
  for (let i = 0; i < tokens.length; i += 1) {
    const code = tokens[i];
    if (!code) continue;
    const st = code[0] ?? "M";
    if (st === "R" || st === "C") {
      const oldPath = tokens[++i];
      const newPath = tokens[++i];
      if (newPath) map.set(newPath, { status: st, oldPath });
    } else {
      const filePath = tokens[++i];
      if (filePath) map.set(filePath, { status: st });
    }
  }
  return map;
}

const MAX_DIFF_BYTES = 256 * 1024;
const MAX_UNTRACKED_TOTAL_BYTES = 4 * 1024 * 1024;

/** Safely reads up to `maxBytes + 1` asynchronously from a non-escaping file inside `cwd` without blocking the event loop. */
async function readBoundedWorktreeFile(
  cwd: string,
  relPath: string,
  maxBytes: number,
  realCwd?: string,
): Promise<{ buf?: Buffer; symlinkTarget?: string; truncated: boolean; binary: boolean; bytesRead: number } | undefined> {
  const full = join(cwd, relPath);
  let lst: Awaited<ReturnType<typeof lstat>>;
  try {
    lst = await lstat(full);
  } catch {
    return undefined;
  }
  if (lst.isSymbolicLink()) {
    try {
      const target = await readlink(full);
      return { symlinkTarget: target, truncated: false, binary: false, bytesRead: 0 };
    } catch {
      return undefined;
    }
  }
  if (!lst.isFile()) return undefined;
  let resolved: string;
  try {
    const baseReal = realCwd ?? (await realpath(cwd));
    resolved = await realpath(full);
    const rel = relative(baseReal, resolved);
    if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
  } catch {
    return undefined;
  }
  let fh: Awaited<ReturnType<typeof openFile>> | undefined;
  try {
    fh = await openFile(resolved, "r");
    const buf = Buffer.allocUnsafe(maxBytes + 1);
    let offset = 0;
    while (offset < buf.length) {
      const { bytesRead } = await fh.read(buf, offset, buf.length - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    const truncated = offset > maxBytes;
    const slice = buf.subarray(0, truncated ? maxBytes : offset);
    const binary = slice.subarray(0, 8192).includes(0);
    return { buf: slice, truncated, binary, bytesRead: offset };
  } catch {
    return undefined;
  } finally {
    if (fh) await fh.close().catch(() => undefined);
  }
}

function decodeUtf8Safe(buf: Buffer): string {
  const decoder = new StringDecoder("utf8");
  return decoder.write(buf);
}

async function countUntrackedLines(cwd: string, relPath: string, realCwd?: string): Promise<{ lines: number; binary: boolean; bytesRead: number }> {
  const info = await readBoundedWorktreeFile(cwd, relPath, MAX_DIFF_BYTES, realCwd);
  if (!info) return { lines: 0, binary: false, bytesRead: 0 };
  if (info.symlinkTarget !== undefined) return { lines: 1, binary: false, bytesRead: 0 };
  if (info.binary || !info.buf) return { lines: 0, binary: info.binary, bytesRead: info.bytesRead };
  const text = decodeUtf8Safe(info.buf);
  if (!text) return { lines: 0, binary: false, bytesRead: info.bytesRead };
  const rawLines = text.replace(/\r\n?/g, "\n").split("\n");
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") rawLines.pop();
  return { lines: rawLines.length, binary: false, bytesRead: info.bytesRead };
}

/** Counts lines for untracked paths concurrently (max 8) under a total byte budget so large untracked trees never stall Node. */
async function countUntrackedBatch(cwd: string, relPaths: readonly string[]): Promise<Map<string, { lines: number; binary: boolean }>> {
  const out = new Map<string, { lines: number; binary: boolean }>();
  if (relPaths.length === 0) return out;
  const realCwd = await realpath(cwd).catch(() => undefined);
  if (!realCwd) return out;
  let nextIdx = 0;
  let totalBytes = 0;
  const worker = async () => {
    while (nextIdx < relPaths.length && totalBytes < MAX_UNTRACKED_TOTAL_BYTES) {
      const path = relPaths[nextIdx++]!;
      const res = await countUntrackedLines(cwd, path, realCwd);
      totalBytes += res.bytesRead;
      out.set(path, { lines: res.lines, binary: res.binary });
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, relPaths.length) }, () => worker()));
  return out;
}

const gitFactsInFlight = new Map<string, Promise<GitFacts>>();

/** Parses `git status --porcelain=v2 --branch -z` into branch name, HEAD oid, and file status list in one subprocess. */
function parseStatusV2Z(raw: string): {
  branch?: string;
  head?: string;
  hasHead: boolean;
  files: { status: string; path: string; oldPath?: string }[];
} {
  let branch: string | undefined;
  let head: string | undefined;
  let hasHead = false;
  const files: { status: string; path: string; oldPath?: string }[] = [];
  const tokens = raw.split("\0");
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (!token) continue;
    if (token.startsWith("# branch.oid ")) {
      const oid = token.slice("# branch.oid ".length).trim();
      if (oid && oid !== "(initial)") {
        hasHead = true;
        head = oid.slice(0, 7);
      }
    } else if (token.startsWith("# branch.head ")) {
      const name = token.slice("# branch.head ".length).trim();
      branch = name === "(detached)" ? "HEAD" : name;
    } else if (token.startsWith("? ")) {
      files.push({ status: "??", path: token.slice(2) });
    } else if (token.startsWith("1 ") || token.startsWith("2 ") || token.startsWith("u ")) {
      const kind = token[0];
      const xy = token.slice(2, 4).replaceAll(".", "").trim() || "M";
      // Field count before path: type `1` has 8 space-separated fields, `2` has 9, `u` has 10.
      const spacesBeforePath = kind === "1" ? 8 : kind === "2" ? 9 : 10;
      let pos = 0;
      for (let s = 0; s < spacesBeforePath && pos !== -1; s += 1) {
        const next = token.indexOf(" ", pos);
        pos = next === -1 ? -1 : next + 1;
      }
      const path = pos > 0 ? token.slice(pos) : "";
      const oldPath = kind === "2" ? tokens[++i] : undefined;
      if (path) files.push({ status: xy, path, ...(oldPath ? { oldPath } : {}) });
    }
  }
  return { branch, head, hasHead, files };
}

/** Branch, changes and position against the base; with `pr`, fork-aware PR health (gh); with `commits`, branch log. */
export async function gitFacts(
  cwd: string,
  base: string | undefined,
  options: { pr?: boolean; commits?: boolean; env?: NodeJS.ProcessEnv } = {},
): Promise<GitFacts> {
  const flightKey = `${cwd}\0${base ?? ""}\0${options.pr ? 1 : 0}\0${options.commits ? 1 : 0}`;
  const existingFlight = gitFactsInFlight.get(flightKey);
  if (existingFlight !== undefined) return existingFlight;

  const task = (async (): Promise<GitFacts> => {
    const safe = <T>(promise: Promise<T>) => promise.catch(() => undefined);
    const safeBase = base
      ? (() => {
          try {
            return validateGitRef(base, "base");
          } catch {
            return undefined;
          }
        })()
      : undefined;
    // One `status --porcelain=v2 --branch -z` replaces 4 separate git spawns (abbrev-ref, verify HEAD, short HEAD, status).
    const statusV2Promise = safe(
      run("git", ["-C", cwd, "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"], { timeout: 60_000, maxBuffer: 8 << 20 }).then((r) =>
        parseStatusV2Z(r.stdout),
      ),
    );
    const prPromise = options.pr
      ? statusV2Promise.then((s) => (s?.branch && s.branch !== "HEAD" ? safe(fetchPrInfo(cwd, s.branch, safeBase, options.env)) : undefined))
      : Promise.resolve(undefined);
    const statusV2 = await statusV2Promise;
    const hasHead = statusV2?.hasHead ?? false;
    const diffTarget = hasHead ? "HEAD" : EMPTY_TREE_SHA;
    const [lastCommitRaw, numstatRaw, counts, commits] = await Promise.all([
      hasHead && !options.commits ? safe(git(cwd, ["log", "-1", "--format=%s"])) : Promise.resolve(undefined),
      safe(run("git", ["-C", cwd, "diff", "--numstat", "-z", diffTarget], { timeout: 30_000, maxBuffer: 4 << 20 }).then((r) => r.stdout)),
      safeBase && hasHead ? safe(git(cwd, ["rev-list", "--left-right", "--count", "--end-of-options", `${safeBase}...HEAD`])) : Promise.resolve(undefined),
      options.commits && hasHead ? listBranchCommits(cwd, safeBase) : Promise.resolve(undefined),
    ]);
    const lastCommit = lastCommitRaw ?? commits?.[0]?.subject ?? (hasHead ? await safe(git(cwd, ["log", "-1", "--format=%s"])) : undefined);
    const [behind, ahead] = counts ? counts.split(/\s+/).map(Number) : [];

    const statMap = new Map<string, { added: number; removed: number }>();
    let insertions = 0;
    let deletions = 0;
    if (numstatRaw) {
      for (const item of parseNumstatZ(numstatRaw)) {
        insertions += item.added;
        deletions += item.removed;
        statMap.set(item.path, { added: item.added, removed: item.removed });
      }
    }

    const parsedStatus = statusV2?.files;
    const slicedStatus = parsedStatus?.slice(0, 200);
    const untrackedCounts = slicedStatus
      ? await countUntrackedBatch(
          cwd,
          slicedStatus.filter((item) => item.status === "??" && !statMap.has(item.path)).map((item) => item.path),
        )
      : undefined;
    const files = slicedStatus?.map((item) => {
      const countsForFile = statMap.get(item.path);
      if (countsForFile) {
        return { status: item.status, path: item.path, added: countsForFile.added, removed: countsForFile.removed };
      }
      if (item.status === "??") {
        const untracked = untrackedCounts?.get(item.path);
        if (untracked && untracked.lines > 0) insertions += untracked.lines;
        return { status: item.status, path: item.path, ...(untracked && untracked.lines > 0 ? { added: untracked.lines, removed: 0 } : {}) };
      }
      return { status: item.status, path: item.path };
    });
    const pr = await prPromise;
    return {
      branch: statusV2?.branch,
      head: statusV2?.head,
      lastCommit,
      dirty: parsedStatus?.length,
      files,
      insertions,
      deletions,
      ahead,
      behind,
      pr,
      commits,
    };
  })().finally(() => {
    gitFactsInFlight.delete(flightKey);
  });
  gitFactsInFlight.set(flightKey, task);
  return task;
}

async function synthesizeUntrackedPatch(cwd: string, relPath: string): Promise<{ patch?: string; binary?: boolean; truncated?: boolean; lines: number }> {
  const info = await readBoundedWorktreeFile(cwd, relPath, MAX_DIFF_BYTES);
  if (!info) return { lines: 0 };
  if (info.symlinkTarget !== undefined) {
    const header = `diff --git a/${relPath} b/${relPath}\nnew file mode 120000\n--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,1 @@\n+${info.symlinkTarget}\n\\ No newline at end of file`;
    return { patch: header, lines: 1 };
  }
  if (info.binary || !info.buf) return { binary: info.binary, lines: 0 };
  const text = decodeUtf8Safe(info.buf);
  const rawLines = text.replace(/\r\n?/g, "\n").split("\n");
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") rawLines.pop();
  if (rawLines.length === 0) {
    return { patch: `diff --git a/${relPath} b/${relPath}\nnew file mode 100644`, lines: 0 };
  }
  const header = `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\n--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${rawLines.length} @@\n`;
  const body = rawLines.map((l) => `+${l}`).join("\n");
  return { patch: header + body, truncated: info.truncated || undefined, lines: rawLines.length };
}

/** Streams `git diff` up to `MAX_DIFF_BYTES + 1` bytes so huge diffs truncate cleanly instead of hitting maxBuffer. */
function runBoundedGitDiff(cwd: string, diffRange: readonly string[], paths: readonly string[]): Promise<{ patch: string; truncated: boolean }> {
  return new Promise((resolvePromise) => {
    // The apps read a plain unified diff: not in the person's colours, nor from the diff tool their git config names.
    const child = spawn("git", ["-C", cwd, "diff", "--no-color", "--no-ext-diff", ...diffRange, "--", ...paths], { stdio: ["ignore", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let truncated = false;
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
    }, 30_000);
    timer.unref();
    child.stdout.on("data", (chunk: Buffer) => {
      if (truncated) return;
      const remaining = MAX_DIFF_BYTES - bytes;
      if (chunk.length > remaining) {
        if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
        bytes = MAX_DIFF_BYTES;
        truncated = true;
        try {
          child.kill("SIGTERM");
        } catch {}
        return;
      }
      chunks.push(chunk);
      bytes += chunk.length;
    });
    const finish = () => {
      clearTimeout(timer);
      const raw = chunks.length > 0 ? decodeUtf8Safe(Buffer.concat(chunks)) : "";
      resolvePromise({ patch: raw, truncated });
    };
    child.once("close", finish);
    child.once("error", () => {
      clearTimeout(timer);
      resolvePromise({ patch: "", truncated: false });
    });
  });
}

interface DiffListCacheEntry {
  readonly at: number;
  readonly gitStamp: string;
  readonly files: SessionDiffFile[];
  readonly oldPathByFile: Map<string, string>;
  readonly untrackedSet: Set<string>;
  readonly totalAdded: number;
  readonly totalRemoved: number;
  readonly diffRange: string[];
}

const DIFF_LIST_TTL_MS = 10_000;
const diffListCache = new Map<string, DiffListCacheEntry>();

/** Off the event loop: asked whenever a session's changes are shown, of a worktree that may sit on a slow volume. */
async function gitDiffStamp(cwd: string): Promise<string> {
  try {
    const dotGit = join(cwd, ".git");
    const st = await stat(dotGit);
    let gitDir = dotGit;
    if (st.isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, "utf8"));
      if (!m?.[1]) return "";
      gitDir = resolve(cwd, m[1].trim());
    }
    const statTag = (p: string) =>
      stat(p).then(
        (s) => `${s.mtimeMs}:${s.size}`,
        () => "-",
      );
    const [index, head] = await Promise.all([statTag(join(gitDir, "index")), statTag(join(gitDir, "HEAD"))]);
    return `${index}\0${head}`;
  } catch {
    return "";
  }
}

/** Computes file list with line stats and unified diff patch for either working-tree or full branch changes. */
export async function sessionDiff(
  cwd: string,
  base: string | undefined,
  scope: "working" | "branch",
  requestedFile?: string,
  fileOnly = false,
): Promise<SessionDiffResponse> {
  const cacheKey = `${cwd}\0${base ?? ""}\0${scope}`;
  const stamp = await gitDiffStamp(cwd);
  if (fileOnly && requestedFile && stamp) {
    const cached = diffListCache.get(cacheKey);
    if (cached && cached.gitStamp === stamp && Date.now() - cached.at < DIFF_LIST_TTL_MS && cached.files.some((f) => f.path === requestedFile)) {
      if (scope === "working" && cached.untrackedSet.has(requestedFile)) {
        const synth = await synthesizeUntrackedPatch(cwd, requestedFile);
        return {
          scope,
          files: cached.files,
          totalAdded: cached.totalAdded,
          totalRemoved: cached.totalRemoved,
          selectedFile: requestedFile,
          patch: synth.patch,
          binary: synth.binary,
          truncated: synth.truncated,
        };
      }
      const oldPath = cached.oldPathByFile.get(requestedFile);
      const diffPaths = oldPath && oldPath !== requestedFile ? [oldPath, requestedFile] : [requestedFile];
      const { patch, truncated } = await runBoundedGitDiff(cwd, cached.diffRange, diffPaths);
      const isBinary = /^Binary files .* differ$/m.test(patch);
      return {
        scope,
        files: cached.files,
        totalAdded: cached.totalAdded,
        totalRemoved: cached.totalRemoved,
        selectedFile: requestedFile,
        patch,
        ...(isBinary ? { binary: true } : {}),
        ...(truncated ? { truncated: true } : {}),
      };
    }
  }

  const files: SessionDiffFile[] = [];
  const oldPathByFile = new Map<string, string>();
  let totalAdded = 0;
  let totalRemoved = 0;
  let untrackedSet = new Set<string>();
  const hasHead = await run("git", ["-C", cwd, "rev-parse", "--verify", "--quiet", "HEAD"], { timeout: 10_000 }).then(
    () => true,
    () => false,
  );
  let diffRange: string[] = [hasHead ? "HEAD" : EMPTY_TREE_SHA];

  if (scope === "branch") {
    if (!base || !hasHead) {
      diffListCache.delete(cacheKey);
      return { scope, files: [], totalAdded: 0, totalRemoved: 0 };
    }
    const safeBase = validateGitRef(base, "base");
    // `base...HEAD` computes the merge-base natively in C without spawning a separate `git merge-base` process.
    diffRange = [`${safeBase}...HEAD`];
    const [nameStatusRaw, numstatRaw] = await Promise.all([
      run("git", ["-C", cwd, "diff", "--name-status", "-z", ...diffRange], { timeout: 30_000, maxBuffer: 4 << 20 })
        .then((r) => r.stdout)
        .catch(() => ""),
      run("git", ["-C", cwd, "diff", "--numstat", "-z", ...diffRange], { timeout: 30_000, maxBuffer: 4 << 20 })
        .then((r) => r.stdout)
        .catch(() => ""),
    ]);
    const statusMap = parseNameStatusZ(nameStatusRaw);
    for (const item of parseNumstatZ(numstatRaw)) {
      const meta = statusMap.get(item.path);
      const oldPath = item.oldPath ?? meta?.oldPath;
      if (oldPath) oldPathByFile.set(item.path, oldPath);
      totalAdded += item.added;
      totalRemoved += item.removed;
      files.push({
        status: meta?.status ?? "M",
        path: item.path,
        added: item.added,
        removed: item.removed,
        ...(item.binary ? { binary: true } : {}),
      });
    }
  } else {
    const [statusRaw, numstatRaw] = await Promise.all([
      run("git", ["-C", cwd, "status", "--porcelain", "-z", "--untracked-files=all"], { timeout: 30_000, maxBuffer: 4 << 20 })
        .then((r) => r.stdout)
        .catch(() => ""),
      run("git", ["-C", cwd, "diff", "--numstat", "-z", ...diffRange], { timeout: 30_000, maxBuffer: 4 << 20 })
        .then((r) => r.stdout)
        .catch(() => ""),
    ]);
    const statMap = new Map<string, { added: number; removed: number; binary: boolean; oldPath?: string }>();
    for (const item of parseNumstatZ(numstatRaw)) {
      statMap.set(item.path, { added: item.added, removed: item.removed, binary: item.binary, oldPath: item.oldPath });
    }
    const entries = parseStatusZ(statusRaw);
    const untracked = entries.filter((e) => e.status === "??").map((e) => e.path);
    const untrackedCounts = await countUntrackedBatch(
      cwd,
      entries
        .filter((e) => e.status === "??" && !statMap.has(e.path))
        .map((e) => e.path)
        .slice(0, 200),
    );
    for (const entry of entries) {
      const stat = statMap.get(entry.path);
      const oldPath = entry.oldPath ?? stat?.oldPath;
      if (oldPath) oldPathByFile.set(entry.path, oldPath);
      let added = stat?.added ?? 0;
      const removed = stat?.removed ?? 0;
      let binary = Boolean(stat?.binary);
      if (entry.status === "??" && !stat) {
        const counted = untrackedCounts.get(entry.path);
        added = counted?.lines ?? 0;
        binary = Boolean(counted?.binary);
      }
      totalAdded += added;
      totalRemoved += removed;
      files.push({ status: entry.status, path: entry.path, added, removed, ...(binary ? { binary: true } : {}) });
    }
    untrackedSet = new Set(untracked);
  }

  if (stamp) {
    if (diffListCache.size >= 64) diffListCache.clear();
    diffListCache.set(cacheKey, { at: Date.now(), gitStamp: stamp, files, oldPathByFile, untrackedSet, totalAdded, totalRemoved, diffRange });
  }

  const selected = requestedFile && files.some((f) => f.path === requestedFile) ? requestedFile : files[0]?.path;
  if (!selected) {
    return { scope, files, totalAdded, totalRemoved };
  }

  if (scope === "working" && untrackedSet.has(selected)) {
    const synth = await synthesizeUntrackedPatch(cwd, selected);
    return {
      scope,
      files,
      totalAdded,
      totalRemoved,
      selectedFile: selected,
      patch: synth.patch,
      binary: synth.binary,
      truncated: synth.truncated,
    };
  }

  const oldPath = oldPathByFile.get(selected);
  const diffPaths = oldPath && oldPath !== selected ? [oldPath, selected] : [selected];
  const { patch, truncated } = await runBoundedGitDiff(cwd, diffRange, diffPaths);
  const isBinary = /^Binary files .* differ$/m.test(patch);
  return {
    scope,
    files,
    totalAdded,
    totalRemoved,
    selectedFile: selected,
    patch,
    ...(isBinary ? { binary: true } : {}),
    ...(truncated ? { truncated: true } : {}),
  };
}

/** Fetches the base remote and rebases or merges `base` into the current session branch; aborts cleanly on conflict. */
export async function syncSessionBase(
  cwd: string,
  base: string,
  mode: "rebase" | "merge",
  env?: NodeJS.ProcessEnv,
  language?: ClientLanguage,
): Promise<{ ok: true; summary: string }> {
  const safeBase = validateGitRef(base, "base");
  const currentBranch = await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "");
  if (!currentBranch || currentBranch === "HEAD") {
    throw clientError(
      "Not on a branch (detached HEAD), so it can’t sync with the base branch automatically",
      "当前不在任何分支上（detached HEAD），无法自动同步基础分支",
    );
  }
  const dirty = await changedFiles(cwd);
  if (dirty > 0) {
    throw clientError(
      `${dirty === 1 ? "1 uncommitted change" : `${dirty} uncommitted changes`}. Commit or stash before syncing with the base branch.`,
      `当前有 ${dirty} 处未提交的改动，请先提交或暂存后再同步基础分支`,
    );
  }
  const [remote, ...rest] = safeBase.split("/");
  const remotes = (await git(cwd, ["remote"]).catch(() => "")).split("\n");
  if (rest.length && remote && remotes.includes(remote)) {
    await run("git", ["-C", cwd, "fetch", "--quiet", "--", remote, rest.join("/")], { timeout: 180_000, env });
  }
  try {
    if (mode === "merge") {
      await run("git", ["-C", cwd, "merge", "--no-edit", "--end-of-options", safeBase], { timeout: 120_000, env });
    } else {
      await run("git", ["-C", cwd, "rebase", "--end-of-options", safeBase], { timeout: 120_000, env });
    }
    return {
      ok: true,
      summary: pick(
        {
          en: `Synced with the latest ${safeBase} via ${mode}`,
          zh: `已通过 ${mode === "rebase" ? "rebase（变基）" : "merge（合并）"} 同步最新 ${safeBase}`,
        },
        language,
      ),
    };
  } catch (error) {
    const gitDir = await git(cwd, ["rev-parse", "--git-dir"]).catch(() => "");
    const resolvedGitDir = gitDir ? resolve(cwd, gitDir) : "";
    const there = (name: string) =>
      access(join(resolvedGitDir, name)).then(
        () => true,
        () => false,
      );
    const inProgress =
      Boolean(resolvedGitDir) && (mode === "merge" ? await there("MERGE_HEAD") : (await there("rebase-merge")) || (await there("rebase-apply")));
    const msg = error instanceof Error ? error.message : String(error);
    if (inProgress) {
      const aborted = await run("git", ["-C", cwd, mode === "merge" ? "merge" : "rebase", "--abort"], { timeout: 30_000, env }).then(
        () => true,
        () => false,
      );
      if (aborted) {
        throw clientError(
          `Syncing with ${safeBase} hit conflicts and was cancelled. Ask the assistant in chat to resolve them: ${msg.slice(0, 240)}`,
          `同步 ${safeBase} 时发生冲突，已自动取消并恢复原状，可在对话中让助手协助解决：${msg.slice(0, 240)}`,
          "conflict",
        );
      }
      throw clientError(
        `Syncing with ${safeBase} failed and couldn’t be rolled back. Check git status in the working folder: ${msg.slice(0, 240)}`,
        `同步 ${safeBase} 失败且未能自动恢复，请在工作目录检查 Git 状态：${msg.slice(0, 240)}`,
      );
    }
    throw clientError(`Syncing with ${safeBase} failed: ${msg.slice(0, 240)}`, `同步 ${safeBase} 失败：${msg.slice(0, 240)}`);
  }
}
