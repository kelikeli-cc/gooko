// AST-based Markdown target extraction and rewriting built on `mdast-util-from-markdown` (same CommonMark/micromark
// parser as Desktop's Streamdown). Preserves code blocks, inline code, tables, blockquotes, and `#L10-L20` fragments.
import { fromMarkdown } from "mdast-util-from-markdown";
import { isLocalTarget, unwrapTarget } from "../shared/local-target.ts";
import { FILE_ID_RE, type FileObject } from "./types.ts";

export interface MarkdownTargetHit {
  /** Decoded semantic target text (from mdast `node.url` or decoded HTML attr) used for path/URI resolution. */
  readonly target: string;
  /** Whether the target is embedded as an image (`markdown_media`) or linked (`markdown_file`). */
  readonly role: "markdown_media" | "markdown_file";
  /** Byte/char start offset of the replaceable destination span in the source string. */
  readonly start: number;
  /** Byte/char end offset (exclusive) of the replaceable destination span in the source string. */
  readonly end: number;
  /** True when the model itself wrote a `gooko:` URI (after entity/escape decoding). */
  readonly isGookoScheme: boolean;
  /** Syntactic form of the hit, so rewriters emit valid syntax for autolinks and HTML attributes. */
  readonly syntax: "markdown" | "autolink" | "html";
}

export type RewrittenTarget =
  | { readonly kind: "file"; readonly file: FileObject; readonly fragment?: string }
  | { readonly kind: "dir"; readonly realPath: string }
  | { readonly kind: "live"; readonly realPath: string; readonly fragment?: string }
  | { readonly kind: "drop" };

export interface RewriteMarkdownResult {
  readonly text: string;
  readonly files: Readonly<Record<string, FileObject>>;
  readonly embeddedFileIds: readonly string[];
}

const LINE_FRAGMENT_RE = /#L?\d+(?:-L?\d+)?$/i;
const COLON_LINE_RE = /:(\d+)(?::\d+)?(?:-(\d+))?$/;
const GOOKO_FILES_URI_RE = /^gooko:\/\/files\/([0-9a-f]{64})(#L?\d+(?:-L?\d+)?)?$/i;
const GOOKO_FS_URI_RE = /^gooko:\/\/fs\?(.+)$/i;
const FAST_PATH_RE = /\]\(|]:|<img\b|<a\b|<[a-z][a-z0-9+.-]*:/i;

/** Encodes a filesystem path for `gooko://fs?path=...`, also percent-encoding `(` `)` `'` `*` `!` so CommonMark links never break. */
export function encodeGookoFsPath(path: string): string {
  return encodeURIComponent(path).replace(/[()'*!]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** Extracts an optional `#L10` or `#L10-L20` (or `:42` / `:10-20` normalized to `#L...`) fragment from a target. */
export function extractLineFragment(target: string): string | undefined {
  const cleaned = unwrapTarget(target);
  const hashMatch = LINE_FRAGMENT_RE.exec(cleaned);
  if (hashMatch) return hashMatch[0];
  const beforeQuery = cleaned.split(/[?#]/)[0] ?? cleaned;
  const colonMatch = COLON_LINE_RE.exec(beforeQuery);
  if (!colonMatch) return undefined;
  return colonMatch[2] ? `#L${colonMatch[1]}-L${colonMatch[2]}` : `#L${colonMatch[1]}`;
}

export function parseGookoFileUri(raw: string): { readonly id: string; readonly fragment?: string } | undefined {
  const match = GOOKO_FILES_URI_RE.exec(raw.trim());
  if (!match) return undefined;
  return { id: match[1]!.toLowerCase(), ...(match[2] ? { fragment: match[2] } : {}) };
}

export function parseGookoFsUri(raw: string): { readonly path: string; readonly kind: "file" | "dir"; readonly fragment?: string } | undefined {
  const trimmed = raw.trim();
  const hashIdx = trimmed.indexOf("#");
  const base = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const rawFragment = hashIdx >= 0 ? trimmed.slice(hashIdx) : undefined;
  const fragment = rawFragment && LINE_FRAGMENT_RE.test(rawFragment) ? rawFragment : undefined;
  const match = GOOKO_FS_URI_RE.exec(base);
  if (!match) return undefined;
  const params = new URLSearchParams(match[1]!);
  const path = params.get("path");
  if (!path) return undefined;
  const kind = params.get("kind") === "dir" ? "dir" : "file";
  return { path, kind, ...(fragment ? { fragment } : {}) };
}

interface MdastNode {
  readonly type: string;
  readonly url?: string;
  readonly identifier?: string;
  readonly value?: string;
  readonly position?: {
    readonly start?: { readonly offset?: number };
    readonly end?: { readonly offset?: number };
  };
  readonly children?: readonly MdastNode[];
}

function decodeHtmlEntities(input: string): string {
  if (!input.includes("&")) return input;
  return input.replace(/&(#x[0-9a-f]+|#[0-9]+|colon|amp|lt|gt|quot|apos);/gi, (full, body: string) => {
    const lower = body.toLowerCase();
    if (lower === "colon") return ":";
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    const code = lower.startsWith("#x") ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10);
    if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return full;
    try {
      return String.fromCodePoint(code);
    } catch {
      return full;
    }
  });
}

/** Finds an exact-length closing backtick run starting at `from` (CommonMark §6.1). */
function findMatchingBackticks(source: string, from: number, end: number, count: number): number {
  let i = from;
  while (i < end) {
    if (source[i] === "`") {
      let run = 0;
      while (i + run < end && source[i + run] === "`") run += 1;
      if (run === count) return i + run;
      i += run;
      continue;
    }
    i += 1;
  }
  return -1;
}

/**
 * Finds the exact destination span `[start, end)` inside an inline `[label](dest ...)` or `![alt](dest ...)` node slice.
 * Uses `children` end offsets when available so nested images (`[![img](a "title ]")](b)`) and inline HTML
 * (`[<span title="]">x</span>](a)`) never confuse the closing `]` search.
 */
function findInlineDestinationSpan(
  source: string,
  nodeStart: number,
  nodeEnd: number,
  children?: readonly MdastNode[],
): { readonly start: number; readonly end: number } | undefined {
  let openParen = -1;
  if (children && children.length > 0) {
    const lastChildEnd = children.at(-1)?.position?.end?.offset;
    if (typeof lastChildEnd === "number" && lastChildEnd >= nodeStart && lastChildEnd < nodeEnd) {
      let k = lastChildEnd;
      while (k < nodeEnd && source[k] !== "]") k += 1;
      if (source[k] === "]" && source[k + 1] === "(") openParen = k + 1;
    }
  }

  if (openParen === -1) {
    let i = nodeStart;
    if (source[i] === "!") i += 1;
    if (source[i] !== "[") return undefined;
    let depth = 0;
    while (i < nodeEnd) {
      const ch = source[i]!;
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "`") {
        let ticks = 0;
        while (i + ticks < nodeEnd && source[i + ticks] === "`") ticks += 1;
        const afterClose = findMatchingBackticks(source, i + ticks, nodeEnd, ticks);
        i = afterClose !== -1 ? afterClose : i + ticks;
        continue;
      }
      if (ch === "[") depth += 1;
      else if (ch === "]") {
        depth -= 1;
        if (depth === 0) {
          i += 1;
          break;
        }
      }
      i += 1;
    }
    if (depth !== 0 || source[i] !== "(") return undefined;
    openParen = i;
  }

  let i = openParen + 1;
  while (i < nodeEnd && /\s/.test(source[i]!)) i += 1;
  const destStart = i;
  if (destStart >= nodeEnd || source[destStart] === ")") return undefined;

  if (source[destStart] === "<") {
    let j = destStart + 1;
    while (j < nodeEnd) {
      if (source[j] === "\\") {
        j += 2;
        continue;
      }
      if (source[j] === ">") return { start: destStart, end: j + 1 };
      j += 1;
    }
    return undefined;
  }

  let parenDepth = 0;
  let j = destStart;
  while (j < nodeEnd) {
    const ch = source[j]!;
    if (ch === "\\") {
      j += 2;
      continue;
    }
    if (ch === "(") parenDepth += 1;
    else if (ch === ")") {
      if (parenDepth === 0) break;
      parenDepth -= 1;
    } else if (/\s/.test(ch)) {
      break;
    }
    j += 1;
  }
  return j > destStart ? { start: destStart, end: j } : undefined;
}

/** Finds the exact destination span `[start, end)` inside a reference definition `[label]: dest "title"`. */
function findDefinitionDestinationSpan(source: string, nodeStart: number, nodeEnd: number): { readonly start: number; readonly end: number } | undefined {
  let i = nodeStart;
  while (i < nodeEnd && source[i] !== "[") i += 1;
  if (i >= nodeEnd) return undefined;
  i += 1;
  while (i < nodeEnd) {
    if (source[i] === "\\") {
      i += 2;
      continue;
    }
    if (source[i] === "]") {
      i += 1;
      break;
    }
    i += 1;
  }
  if (source[i] !== ":") return undefined;
  i += 1;
  while (i < nodeEnd && /\s/.test(source[i]!)) i += 1;
  const destStart = i;
  if (destStart >= nodeEnd) return undefined;
  if (source[destStart] === "<") {
    let j = destStart + 1;
    while (j < nodeEnd) {
      if (source[j] === "\\") {
        j += 2;
        continue;
      }
      if (source[j] === ">") return { start: destStart, end: j + 1 };
      j += 1;
    }
    return undefined;
  }
  let j = destStart;
  while (j < nodeEnd && !/\s/.test(source[j]!)) j += 1;
  return j > destStart ? { start: destStart, end: j } : undefined;
}

function isRewritableTarget(raw: string): { readonly ok: boolean; readonly isGookoScheme: boolean } {
  const cleaned = unwrapTarget(raw);
  if (!cleaned) return { ok: false, isGookoScheme: false };
  if (/^gooko:/i.test(cleaned)) return { ok: true, isGookoScheme: true };
  return { ok: isLocalTarget(cleaned), isGookoScheme: false };
}

/** Quote-aware HTML tag & attribute scanner directly on `source[start..end]` so blockquote prefixes never drift offsets. */
function scanHtmlSliceTargets(source: string, sliceStart: number, sliceEnd: number, hits: MarkdownTargetHit[]): void {
  let i = sliceStart;
  while (i < sliceEnd) {
    const lt = source.indexOf("<", i);
    if (lt === -1 || lt >= sliceEnd) break;
    i = lt + 1;
    if (i >= sliceEnd || source[i] === "/" || source[i] === "!") continue;

    const tagStart = i;
    while (i < sliceEnd && /[a-z0-9]/i.test(source[i]!)) i += 1;
    const tag = source.slice(tagStart, i).toLowerCase();
    const isTargetTag = tag === "img" || tag === "a";
    const wantAttr = tag === "img" ? "src" : "href";
    if (!isTargetTag || (i < sliceEnd && !/[\s/>]/.test(source[i]!))) continue;

    // Parse attributes up to closing `>`, respecting quoted values that may contain `>`.
    while (i < sliceEnd) {
      while (i < sliceEnd && /\s/.test(source[i]!)) i += 1;
      if (i >= sliceEnd) break;
      if (source[i] === ">") {
        i += 1;
        break;
      }
      if (source[i] === "/" && source[i + 1] === ">") {
        i += 2;
        break;
      }

      // Read attribute name
      const nameStart = i;
      while (i < sliceEnd && !/[\s=/>]/.test(source[i]!)) i += 1;
      const attrName = source.slice(nameStart, i).toLowerCase();
      if (!attrName) {
        i += 1;
        continue;
      }

      while (i < sliceEnd && /\s/.test(source[i]!)) i += 1;
      if (source[i] !== "=") continue;
      i += 1;
      while (i < sliceEnd && /\s/.test(source[i]!)) i += 1;
      if (i >= sliceEnd) break;

      let valStart: number;
      let valEnd: number;
      const quote = source[i];
      if (quote === '"' || quote === "'") {
        i += 1;
        valStart = i;
        while (i < sliceEnd && source[i] !== quote) i += 1;
        valEnd = i;
        if (i < sliceEnd) i += 1;
      } else {
        valStart = i;
        while (i < sliceEnd && !/[\s>]/.test(source[i]!)) i += 1;
        valEnd = i;
      }

      if (attrName !== wantAttr || valEnd <= valStart) continue;
      const rawVal = source.slice(valStart, valEnd);
      const decodedVal = decodeHtmlEntities(rawVal).trim();
      const check = isRewritableTarget(decodedVal);
      if (!check.ok) continue;
      hits.push({
        target: unwrapTarget(decodedVal),
        role: tag === "img" ? "markdown_media" : "markdown_file",
        start: valStart,
        end: valEnd,
        isGookoScheme: check.isGookoScheme,
        syntax: "html",
      });
    }
  }
}

/**
 * Extracts all local-path and `gooko:` destinations from Markdown outside code blocks/spans using `mdast-util-from-markdown`.
 * Returns hits sorted by source offset.
 */
export function extractMarkdownTargets(markdown: string): MarkdownTargetHit[] {
  if (!markdown || !FAST_PATH_RE.test(markdown)) return [];
  const tree: MdastNode = fromMarkdown(markdown);
  const imageRefIds = new Set<string>();
  const collectImageRefs = (node: MdastNode): void => {
    if (node.type === "imageReference" && typeof node.identifier === "string") {
      imageRefIds.add(node.identifier.toLowerCase());
    }
    if (node.children) for (const child of node.children) collectImageRefs(child);
  };
  collectImageRefs(tree);

  const hits: MarkdownTargetHit[] = [];
  const walk = (node: MdastNode): void => {
    if (node.type === "code" || node.type === "inlineCode") return;
    const start = node.position?.start?.offset;
    const end = node.position?.end?.offset;

    if ((node.type === "image" || node.type === "link") && typeof start === "number" && typeof end === "number") {
      // CommonMark autolink `<scheme:...>` starts with `<` and ends with `>`
      if (node.type === "link" && markdown[start] === "<" && markdown[end - 1] === ">") {
        const semanticTarget = typeof node.url === "string" ? node.url : markdown.slice(start + 1, end - 1);
        const check = isRewritableTarget(semanticTarget);
        if (check.ok) {
          hits.push({
            target: unwrapTarget(semanticTarget),
            role: "markdown_file",
            start,
            end,
            isGookoScheme: check.isGookoScheme,
            syntax: "autolink",
          });
        }
      } else {
        const span = findInlineDestinationSpan(markdown, start, end, node.children);
        if (span) {
          const rawSlice = markdown.slice(span.start, span.end);
          // Use mdast's decoded `node.url` so entity/escape obfuscations (`gooko&#58;//...`, `\(`) are always caught.
          const semanticTarget = typeof node.url === "string" ? node.url : unwrapTarget(rawSlice);
          const check = isRewritableTarget(semanticTarget);
          if (check.ok) {
            hits.push({
              target: unwrapTarget(semanticTarget),
              role: node.type === "image" ? "markdown_media" : "markdown_file",
              start: span.start,
              end: span.end,
              isGookoScheme: check.isGookoScheme,
              syntax: "markdown",
            });
          }
        }
      }
    } else if (node.type === "definition" && typeof start === "number" && typeof end === "number") {
      const span = findDefinitionDestinationSpan(markdown, start, end);
      if (span) {
        const rawSlice = markdown.slice(span.start, span.end);
        const semanticTarget = typeof node.url === "string" ? node.url : unwrapTarget(rawSlice);
        const check = isRewritableTarget(semanticTarget);
        if (check.ok) {
          const isImg = typeof node.identifier === "string" && imageRefIds.has(node.identifier.toLowerCase());
          hits.push({
            target: unwrapTarget(semanticTarget),
            role: isImg ? "markdown_media" : "markdown_file",
            start: span.start,
            end: span.end,
            isGookoScheme: check.isGookoScheme,
            syntax: "markdown",
          });
        }
      }
    } else if (node.type === "html" && typeof start === "number" && typeof end === "number") {
      scanHtmlSliceTargets(markdown, start, end, hits);
    }

    if (node.children) for (const child of node.children) walk(child);
  };
  walk(tree);
  return hits.sort((a, b) => a.start - b.start);
}

/**
 * Single-pass AST offset rewriter: replaces resolved local/gooko targets with canonical `gooko://files/<id>` or
 * `gooko://fs?kind=...&path=...` URIs, returning the rewritten text, file metadata map, and ordered `embeddedFileIds`.
 */
export function rewriteMarkdownTargets(markdown: string, resolveHit: (hit: MarkdownTargetHit) => RewrittenTarget | undefined): RewriteMarkdownResult {
  const hits = extractMarkdownTargets(markdown);
  if (hits.length === 0) return { text: markdown, files: {}, embeddedFileIds: [] };

  const files: Record<string, FileObject> = {};
  const embeddedSet = new Set<string>();
  const embeddedFileIds: string[] = [];
  const edits: { readonly start: number; readonly end: number; readonly replacement: string }[] = [];

  for (const hit of hits) {
    const resolved = resolveHit(hit);
    if (!resolved) continue;
    let uri: string;
    if (resolved.kind === "file") {
      const id = resolved.file.id.toLowerCase();
      if (!FILE_ID_RE.test(id)) continue;
      const frag = resolved.fragment ?? extractLineFragment(hit.target);
      uri = frag ? `gooko://files/${id}${frag}` : `gooko://files/${id}`;
      files[id] = resolved.file;
      if (hit.role === "markdown_media" && !embeddedSet.has(id)) {
        embeddedSet.add(id);
        embeddedFileIds.push(id);
      }
    } else if (resolved.kind === "dir") {
      uri = `gooko://fs?kind=dir&path=${encodeGookoFsPath(resolved.realPath)}`;
    } else if (resolved.kind === "live") {
      const frag = resolved.fragment ?? extractLineFragment(hit.target);
      const base = `gooko://fs?kind=file&path=${encodeGookoFsPath(resolved.realPath)}`;
      uri = frag ? `${base}${frag}` : base;
    } else {
      // Untrusted/invalid `gooko://` scheme: neutralize so it is never rendered as a clickable link.
      let replacement = "#";
      if (hit.syntax === "autolink") {
        let ticks = "`";
        while (hit.target.includes(ticks)) ticks += "`";
        const pad = hit.target.startsWith("`") || hit.target.endsWith("`") ? " " : "";
        replacement = `${ticks}${pad}${hit.target}${pad}${ticks}`;
      }
      edits.push({ start: hit.start, end: hit.end, replacement });
      continue;
    }
    const replacement = hit.syntax === "autolink" ? `<${uri}>` : uri;
    edits.push({ start: hit.start, end: hit.end, replacement });
  }

  if (edits.length === 0) return { text: markdown, files, embeddedFileIds };

  let cursor = 0;
  let out = "";
  for (const edit of edits) {
    if (edit.start < cursor) continue;
    out += markdown.slice(cursor, edit.start) + edit.replacement;
    cursor = edit.end;
  }
  out += markdown.slice(cursor);
  return { text: out, files, embeddedFileIds };
}

/**
 * Restores internal `gooko://files/<id>` and `gooko://fs?path=...` URIs back into human-readable paths or filenames
 * outside code blocks (used when copying Markdown to the clipboard).
 */
export function humanizeGookoUris(markdown: string, files?: Readonly<Record<string, Pick<FileObject, "name" | "sourcePath">>>): string {
  if (!/gooko:\/\//i.test(markdown)) return markdown;
  const hits = extractMarkdownTargets(markdown).filter((h) => h.isGookoScheme);
  if (hits.length === 0) return markdown;
  let cursor = 0;
  let out = "";
  for (const hit of hits) {
    if (hit.start < cursor) continue;
    let replacement: string | undefined;
    const fileUri = parseGookoFileUri(hit.target);
    if (fileUri) {
      const meta = files?.[fileUri.id];
      const base = meta?.sourcePath ?? meta?.name;
      if (base) replacement = fileUri.fragment ? `${base}${fileUri.fragment}` : base;
    } else {
      const fsUri = parseGookoFsUri(hit.target);
      if (fsUri) replacement = fsUri.fragment ? `${fsUri.path}${fsUri.fragment}` : fsUri.path;
    }
    if (!replacement) continue;
    const formatted =
      hit.syntax === "html" ? replacement : hit.syntax === "autolink" ? replacement : /[\s()]/.test(replacement) ? `<${replacement}>` : replacement;
    out += markdown.slice(cursor, hit.start) + formatted;
    cursor = hit.end;
  }
  out += markdown.slice(cursor);
  return out;
}
