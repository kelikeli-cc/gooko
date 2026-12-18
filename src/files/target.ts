// Host filesystem target resolution and root access guards for `/v1/fs` and Markdown scanning.
import { realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { GookoHome } from "../home.ts";
import { loadProjects } from "../projects.ts";
import { isLocalTarget, unwrapTarget } from "../shared/local-target.ts";
import type { Store } from "../store.ts";

export interface TargetContext {
  /** Candidate base directories for relative paths (e.g. cwd, workspaces, extraDirs, evidence, tmp), max 8 used. */
  readonly bases: readonly string[];
  /** Conversation's evidence directory for expanding `$GOOKO_EVIDENCE_DIR/...` without creating it on disk. */
  readonly evidenceDir?: string;
}

export interface TargetCandidate {
  readonly path: string;
  readonly line?: number;
}

export interface ResolvedTarget {
  readonly real: string;
  readonly kind: "file" | "dir";
  readonly line?: number;
}

const HASH_LINE_RE = /^#L?(\d+)(?:-L?\d+)?$/i;
const COLON_LINE_RE = /:(\d+)(?::\d+)?(?:-\d+)?$/;
const TOOL_IMAGE_PATH_RE = /"(?:imagePath|screenshotPath)"\s*:\s*"([^"\n]+)"/g;

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseLineNumber(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 && n < 2 ** 31 ? n : undefined;
}

function safeRealpath(target: string): string | undefined {
  try {
    // Use `realpathSync.native` so macOS case-insensitive APFS returns canonical on-disk casing.
    return typeof realpathSync.native === "function" ? realpathSync.native(target) : realpathSync(target);
  } catch {
    return undefined;
  }
}

function normalizePathCase(p: string): string {
  return process.platform === "darwin" ? p.toLowerCase() : p;
}

export function isInsideRoot(filePath: string, root: string): boolean {
  const realRoot = normalizePathCase(safeRealpath(root) ?? resolve(root));
  const candidate = normalizePathCase(filePath);
  return candidate === realRoot || candidate.startsWith(`${realRoot}/`);
}

/** Normalizes an absolute, `~/`, or `file://` path string into an absolute host path. */
export function normalizeHostPath(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^file:\/\//i.test(trimmed)) {
    try {
      return fileURLToPath(trimmed);
    } catch {
      return undefined;
    }
  }
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/")) return join(homedir(), trimmed.slice(2));
  if (isAbsolute(trimmed)) return trimmed;
  return undefined;
}

/**
 * Explicitly denies access to internal Gooko files inside `~/.gooko/`:
 * `files/` (CAS blobs), `server/` (TLS keys & vault), `pi/` (model auth tokens), and top-level DB/env files.
 */
export function isDeniedGookoInternalPath(home: Pick<GookoHome, "root">, resolvedPath: string): boolean {
  const deniedDirs = [join(home.root, "files"), join(home.root, "server"), join(home.root, "pi")];
  if (deniedDirs.some((dir) => isInsideRoot(resolvedPath, dir))) return true;
  const deniedFiles = [
    join(home.root, "app.sqlite"),
    join(home.root, "app.sqlite-wal"),
    join(home.root, "app.sqlite-shm"),
    join(home.root, "gooko.env"),
    join(home.root, "server.lock"),
  ];
  const candidate = normalizePathCase(resolvedPath);
  return deniedFiles.some((f) => candidate === normalizePathCase(safeRealpath(f) ?? resolve(f)));
}

/** Allowed roots for live `/v1/fs` reads: sessions, users, shared, projects, active conversations. */
export function allowedFsRoots(home: Pick<GookoHome, "root">, store: Pick<Store, "listActiveConversations">): string[] {
  const roots = new Set<string>([join(home.root, "sessions"), join(home.root, "users"), join(home.root, "shared")]);
  for (const p of loadProjects(home)) {
    for (const f of p.folders) roots.add(f.path);
  }
  for (const c of store.listActiveConversations()) {
    if (c.cwd) roots.add(c.cwd);
    for (const dir of c.extraDirs) roots.add(dir);
    for (const ws of c.workspaces) roots.add(ws.path);
  }
  return [...roots];
}

/**
 * Resolves a live host path for `/v1/fs`, requiring it to exist inside `allowedFsRoots` and NEVER inside
 * `~/.gooko/files/` or `~/.gooko/server/`.
 */
export function resolveAllowedFsPath(home: Pick<GookoHome, "root">, candidatePath: string, extraRoots: readonly string[] = []): string | undefined {
  const normalized = normalizeHostPath(candidatePath);
  if (!normalized) return undefined;
  const real = safeRealpath(normalized);
  if (!real) return undefined;
  if (isDeniedGookoInternalPath(home, real)) return undefined;
  const roots = [join(home.root, "sessions"), ...extraRoots];
  return roots.some((root) => root && isInsideRoot(real, root)) ? real : undefined;
}

/** Where a tool's printed image path may point: the conversation's own folders and the temp folders tools write to. */
export function toolImageRoots(folders: readonly string[]): string[] {
  return [...folders, tmpdir(), "/tmp", "/private/tmp", "/private/var/folders"].filter(Boolean);
}

/** Extracts unique `imagePath` / `screenshotPath` targets from tool result text. */
export function extractToolImagePaths(texts: readonly string[]): string[] {
  const found = new Set<string>();
  for (const text of texts) {
    if (!text.includes("Path")) continue;
    for (const match of text.matchAll(TOOL_IMAGE_PATH_RE)) {
      const target = match[1]!;
      if (target.length <= 512) found.add(target);
    }
  }
  return [...found];
}

function fileUriToPath(raw: string): string | undefined {
  const normalized = /^file:\/(?!\/)/i.test(raw) ? `file://${raw.slice(5)}` : raw;
  try {
    return fileURLToPath(normalized);
  } catch {
    const stripped = raw.replace(/^file:(?:\/\/(?:localhost)?)?/i, "");
    return stripped.startsWith("/") ? stripped : undefined;
  }
}

function expandPrefix(raw: string, ctx: TargetContext): string | undefined {
  if (/^file:/i.test(raw)) {
    const direct = fileUriToPath(raw);
    if (direct) return direct;
    const cut = raw.search(/[?#]/);
    if (cut > 0) {
      const base = fileUriToPath(raw.slice(0, cut));
      return base ? `${base}${raw.slice(cut)}` : undefined;
    }
    return undefined;
  }
  if (raw === "~" || raw.startsWith("~/")) return join(homedir(), raw.slice(2));
  if (raw === "$HOME" || raw.startsWith("$HOME/")) return join(homedir(), raw.slice(6));
  if (raw === "$GOOKO_EVIDENCE_DIR" || raw.startsWith("$GOOKO_EVIDENCE_DIR/")) {
    return ctx.evidenceDir ? join(ctx.evidenceDir, raw.slice("$GOOKO_EVIDENCE_DIR".length).replace(/^\/+/, "")) : undefined;
  }
  return raw;
}

function pathVariants(basePath: string, initialLine?: number): TargetCandidate[] {
  const out: TargetCandidate[] = [];
  const seen = new Set<string>();
  const push = (p: string, line?: number) => {
    if (!p || seen.has(p)) return;
    seen.add(p);
    out.push(line ? { path: p, line } : { path: p });
  };

  const addVariantsFor = (candidate: string, baseLine?: number) => {
    push(candidate, baseLine);
    const hashIdx = candidate.indexOf("#");
    if (hashIdx > 0) {
      const frag = candidate.slice(hashIdx);
      const line = parseLineNumber(HASH_LINE_RE.exec(frag)?.[1]) ?? baseLine;
      const beforeHash = candidate.slice(0, hashIdx);
      push(beforeHash, line);
      const qIdx = beforeHash.indexOf("?");
      if (qIdx > 0) push(beforeHash.slice(0, qIdx), line);
      const colon = COLON_LINE_RE.exec(beforeHash);
      if (colon && colon.index > 0) push(beforeHash.slice(0, colon.index), parseLineNumber(colon[1]) ?? line);
    }
    const colon = COLON_LINE_RE.exec(candidate);
    if (colon && colon.index > 0) {
      push(candidate.slice(0, colon.index), parseLineNumber(colon[1]) ?? baseLine);
    }
    const qIdx = candidate.indexOf("?");
    if (qIdx > 0) {
      push(candidate.slice(0, qIdx), baseLine);
    }
  };

  addVariantsFor(basePath, initialLine);
  const decoded = safeDecode(basePath);
  if (decoded !== basePath) addVariantsFor(decoded, initialLine);
  return out;
}

export function targetCandidates(raw: string, ctx: TargetContext): TargetCandidate[] {
  const cleaned = unwrapTarget(raw);
  if (!isLocalTarget(cleaned)) return [];

  let fileFragLine: number | undefined;
  if (/^file:/i.test(cleaned)) {
    const hashIdx = cleaned.indexOf("#");
    if (hashIdx > 0) fileFragLine = parseLineNumber(HASH_LINE_RE.exec(cleaned.slice(hashIdx))?.[1]);
  }

  const expanded = expandPrefix(cleaned, ctx);
  if (!expanded) return [];

  const bases = [...new Set(ctx.bases.filter(Boolean))].slice(0, 8);
  const roots = isAbsolute(expanded) ? [expanded] : bases.map((base) => resolve(base, expanded));

  const out: TargetCandidate[] = [];
  const seen = new Set<string>();
  for (const rootPath of roots) {
    for (const candidate of pathVariants(rootPath, fileFragLine)) {
      if (seen.has(candidate.path)) continue;
      seen.add(candidate.path);
      out.push(candidate);
    }
  }
  return out;
}

export function toTargetContext(ctx?: TargetContext | string): TargetContext {
  if (!ctx) return { bases: [] };
  return typeof ctx === "string" ? { bases: ctx ? [ctx] : [] } : ctx;
}

/** Resolves `raw` to the first existing file or directory on disk, optionally bounded to `roots` and excluding internal Gooko dirs. */
export function resolveTarget(
  raw: string,
  ctx?: TargetContext | string,
  roots?: readonly string[],
  home?: Pick<GookoHome, "root">,
): ResolvedTarget | undefined {
  for (const candidate of targetCandidates(raw, toTargetContext(ctx))) {
    const real = safeRealpath(candidate.path);
    if (!real) continue;
    if (home && isDeniedGookoInternalPath(home, real)) continue;
    if (roots && !roots.some((root) => root && isInsideRoot(real, root))) continue;
    try {
      const stat = statSync(real);
      if (stat.isFile()) return { real, kind: "file", ...(candidate.line ? { line: candidate.line } : {}) };
      if (stat.isDirectory()) return { real, kind: "dir" };
    } catch {
      // ignore disappeared file
    }
  }
  return undefined;
}
