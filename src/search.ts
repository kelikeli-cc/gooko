// Full-text (FTS5 unicode61 + CJK bigram) and structured entity (Link / PR / Ticket / File) search engine.
// Runs directly on Node's built-in SQLite (node:sqlite) with zero external dependencies.
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { extractCommandUserPayload, projectUserText } from "./files/user-entry.ts";
import type {
  PrBadge,
  PrInfo,
  PrTone,
  SearchConversationHit,
  SearchEntityHit,
  SearchEntityKind,
  SearchMessageHit,
  SearchResponse,
  SearchResultKind,
} from "./protocol.ts";
import {
  buildEntityFtsMatch,
  convKeyOf,
  ICON_KIND_ALIASES,
  initSearchSchema,
  matchingIconKindsForTerm,
  NON_TICKET_PREFIXES,
  rebuildEntityFts,
} from "./search-fts.ts";
import { stripGookoComments } from "./shared/gooko-comments.ts";
import { withoutFencedBlocks } from "./shared/markdown-fences.ts";
import { safeSlice } from "./shared/message-format.ts";
import { plainPreview } from "./shared/plain-preview.ts";
import { prToneOf } from "./shared/pr-tone.ts";

export { safeSlice };

export const SEARCH_INDEX_VERSION = "4";

export type SearchDocKind = "user" | "assistant" | "notice" | "tool_meta";

export interface ExtractedSearchDoc {
  readonly docKind: SearchDocKind;
  readonly plainText: string;
  readonly tokens: string;
}

export interface ExtractedSearchEntity {
  readonly kind: SearchEntityKind;
  readonly key: string;
  readonly title: string;
  readonly subtitle: string;
  readonly url?: string;
  readonly iconKind?: string;
  readonly meta?: { readonly prState?: string; readonly prNumber?: number; readonly mimeType?: string };
}

export interface SearchQueryInput {
  readonly query: string;
  readonly scope?: "all" | "conversation";
  readonly conversationId?: string;
  readonly kinds?: readonly SearchResultKind[];
  readonly includeArchived?: boolean;
  readonly project?: string;
  readonly site?: string;
  readonly role?: "user" | "assistant";
  readonly sinceMs?: number;
  readonly limit?: number;
  /** Only this person's conversations (src/access.ts: everyone searches their own). */
  readonly userId?: string;
}

export interface SearchBackfillProgress {
  readonly done: number;
  readonly total: number;
}

const CJK_RUN_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;
const MD_LINK_RE = /(?<!!)\[([^[\]\n]{1,180})\]\((https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+)\)/gi;
const BARE_URL_RE = /\bhttps?:\/\/(?:[^\s<>"'`)\]}]|\([^\s<>"'`)\]}]*\))+/gi;
const TICKET_KEY_RE = /\b([A-Z][A-Z0-9]{1,9}-\d{1,6})\b/g;
const NOTICE_HEADER_RE = /^\[Gooko notes\][^\n]*\n+/;
const GITHUB_PR_RE = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)/i;
const GITHUB_ISSUE_RE = /^\/([^/]+)\/([^/]+)\/issues\/(\d+)/i;
const GITLAB_MR_RE = /^\/(.+?)\/-\/merge_requests\/(\d+)/i;
const JIRA_BROWSE_RE = /\/browse\/([A-Z][A-Z0-9_]{1,11}-\d{1,6})/i;
const LINEAR_ISSUE_RE = /\/issue\/([A-Z][A-Z0-9]{1,9}-\d{1,6})/i;
const KNOWN_EXTENSIONLESS_CODE = new Set([
  "dockerfile",
  "makefile",
  "gnumakefile",
  "rakefile",
  "gemfile",
  "podfile",
  "fastfile",
  "procfile",
  "brewfile",
  "justfile",
  "cmakelists.txt",
]);

function escapeLike(raw: string): string {
  return raw.replace(/[\\%_]/g, "\\$&");
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const SPREADSHEET_EXTS = new Set(["xlsx", "xls", "xlsm", "xlsb", "csv", "tsv", "numbers", "ods"]);
const PDF_EXTS = new Set(["pdf"]);
const DOCUMENT_EXTS = new Set(["docx", "doc", "rtf", "pages", "odt"]);
const SLIDES_EXTS = new Set(["pptx", "ppt", "key", "odp"]);
const ARCHIVE_EXTS = new Set(["zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "dmg", "pkg"]);
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg", "heic", "avif", "bmp"]);
const CODE_EXTS = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "swift",
  "py",
  "rs",
  "go",
  "java",
  "kt",
  "rb",
  "c",
  "cc",
  "cpp",
  "h",
  "hpp",
  "cs",
  "php",
  "sh",
  "zsh",
  "bash",
  "json",
  "yaml",
  "yml",
  "toml",
  "sql",
  "css",
  "scss",
  "html",
  "xml",
  "md",
  "mdx",
  "txt",
  "log",
]);

function extractExtension(value: string): string | undefined {
  const clean = value.split(/[?#]/, 1)[0] ?? value;
  const base = clean.split("/").pop()?.trim() ?? "";
  if (!base || (base.startsWith(".") && !base.slice(1).includes("."))) return undefined;
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return undefined;
  return base.slice(dot + 1).toLowerCase();
}

export function classifyFileIconKind(pathOrName: string): string | undefined {
  const base = (pathOrName.split(/[?#]/, 1)[0] ?? pathOrName).split("/").pop()?.trim().toLowerCase() ?? "";
  if (KNOWN_EXTENSIONLESS_CODE.has(base)) return "code";
  const ext = extractExtension(pathOrName);
  if (!ext) return undefined;
  if (SPREADSHEET_EXTS.has(ext)) return "spreadsheet";
  if (PDF_EXTS.has(ext)) return "pdf";
  if (DOCUMENT_EXTS.has(ext)) return "document";
  if (SLIDES_EXTS.has(ext)) return "slides";
  if (ARCHIVE_EXTS.has(ext)) return "archive";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (CODE_EXTS.has(ext)) return "code";
  return undefined;
}

function matchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

function classifyDownloadExtension(url: URL): string | undefined {
  const candidates = [
    url.pathname,
    url.searchParams.get("filename"),
    url.searchParams.get("file"),
    url.searchParams.get("name"),
    url.searchParams.get("download"),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const ext = extractExtension(candidate);
    if (!ext) continue;
    if (SPREADSHEET_EXTS.has(ext)) return "spreadsheet";
    if (PDF_EXTS.has(ext)) return "pdf";
    if (DOCUMENT_EXTS.has(ext)) return "document";
    if (SLIDES_EXTS.has(ext)) return "slides";
    if (ARCHIVE_EXTS.has(ext)) return "archive";
  }
  return undefined;
}

/** Classifies an `http(s):` URL into the shared brand/document icon taxonomy (mirrors Desktop `linkIcons.ts` and iOS `ChatLinkIcons.swift`). */
export function classifyUrlIconKind(url: URL): string | undefined {
  const host = url.hostname.toLowerCase();
  const path = url.pathname.toLowerCase();
  if (host === "raw.githubusercontent.com") return classifyDownloadExtension(url) ?? "github";
  if (matchesDomain(host, "github.com")) {
    if (path.includes("/releases/download/")) return classifyDownloadExtension(url) ?? "github";
    return "github";
  }
  if (matchesDomain(host, "gitlab.com") || host.startsWith("gitlab.") || host.includes(".gitlab.")) return "gitlab";
  if (matchesDomain(host, "atlassian.net")) return path.startsWith("/wiki") || path.startsWith("/display/") ? "confluence" : "jira";
  if (host.startsWith("confluence.") || host.includes(".confluence.") || path.startsWith("/wiki/spaces/") || path.includes("/pages/viewpage.action")) {
    return "confluence";
  }
  if (host.startsWith("jira.") || host.includes(".jira.") || JIRA_BROWSE_RE.test(url.pathname)) return "jira";
  if (host === "docs.google.com") {
    if (path.startsWith("/spreadsheets")) return "spreadsheet";
    if (path.startsWith("/presentation")) return "slides";
    if (path.startsWith("/document")) return "document";
    return "googleDrive";
  }
  if (host === "sheets.google.com") return "spreadsheet";
  if (host === "slides.google.com") return "slides";
  if (host === "drive.google.com") return "googleDrive";
  if (host === "mail.google.com") return "gmail";
  if (matchesDomain(host, "feishu.cn") || matchesDomain(host, "larksuite.com") || matchesDomain(host, "larkoffice.com")) {
    if (path.startsWith("/sheets") || path.startsWith("/base")) return "spreadsheet";
    if (path.startsWith("/slides")) return "slides";
    if (path.startsWith("/docx") || path.startsWith("/docs")) return "document";
    return "feishu";
  }
  if (matchesDomain(host, "linear.app")) return "linear";
  if (matchesDomain(host, "figma.com")) return "figma";
  if (matchesDomain(host, "notion.so") || matchesDomain(host, "notion.site")) return "notion";
  if (matchesDomain(host, "slack.com")) return "slack";
  if (matchesDomain(host, "discord.com") || matchesDomain(host, "discord.gg")) return "discord";
  if (matchesDomain(host, "youtube.com") || host === "youtu.be") return "youtube";
  if (matchesDomain(host, "x.com") || matchesDomain(host, "twitter.com")) return "x";
  if (matchesDomain(host, "dropbox.com")) return "dropbox";
  if (matchesDomain(host, "airtable.com")) return "airtable";
  if (matchesDomain(host, "trello.com")) return "trello";
  if (matchesDomain(host, "stripe.com")) return "stripe";
  if (matchesDomain(host, "supabase.com")) return "supabase";
  if (matchesDomain(host, "vercel.com") || matchesDomain(host, "vercel.app")) return "vercel";
  if (matchesDomain(host, "bilibili.com") || host === "b23.tv") return "bilibili";
  return classifyDownloadExtension(url);
}

/**
 * Replaces CJK runs in-place with space-padded bigrams + trailing unigram so FTS5 `unicode61`:
 * 1) separates adjacent CJK and ASCII/number tokens (e.g. `修复OAuth登录` -> `修复 OAuth 登录`),
 * 2) matches 1-char CJK via prefix `"字"*` without full-table LIKE scans,
 * 3) keeps BM25 document lengths accurate instead of emitting giant unsegmented CJK tokens.
 */
export function buildSearchTokens(text: string): string {
  return foldWidth(text).replace(CJK_RUN_RE, (run) => {
    if (run.length === 1) return ` ${run} `;
    const parts: string[] = [];
    for (let i = 0; i < run.length - 1; i += 1) {
      parts.push(run.slice(i, i + 2));
    }
    parts.push(run[run.length - 1]!);
    return ` ${parts.join(" ")} `;
  });
}

/**
 * Full-width letters and digits (`ＡＰＩ ２０２７`) as ASCII, one UTF-16 unit for one so offsets stay put: FTS5
 * `unicode61` does not fold them. Full-width punctuation stays (a search for `，` itself still finds it).
 */
export function foldWidth(text: string): string {
  return text.replace(/[０-９Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}

/** The letters and digits of a piece between CJK runs, without the punctuation around them (`：50` -> `50`). */
const trimPiece = (piece: string) => piece.replace(/^[^\p{L}\p{N}#]+|[^\p{L}\p{N}]+$/gu, "");

function escapeFtsTerm(term: string): string {
  return `"${term.replace(/"/g, '""')}"`;
}

export interface ParsedFtsQuery {
  readonly ftsMatch: string | null;
  /** The clauses `ftsMatch` requires all of (for a looser search that takes some of them). */
  readonly clauses: readonly string[];
  readonly verifyTerms: readonly string[];
  readonly hasSingleCjkOnly: boolean;
}

const MAX_FTS_CLAUSES = 20;

/** Converts user input into a safe, bounded FTS5 MATCH expression plus lowercase verification terms. */
export function buildFtsQuery(raw: string): ParsedFtsQuery {
  const trimmed = foldWidth(raw.trim().slice(0, 200));
  if (!trimmed) return { ftsMatch: null, clauses: [], verifyTerms: [], hasSingleCjkOnly: false };

  const rawParts = trimmed.split(/\s+/).filter(Boolean).slice(0, 8);
  const clauseSet = new Set<string>();
  const verifyTerms: string[] = [];

  const addClause = (clause: string) => {
    if (clauseSet.size < MAX_FTS_CLAUSES) clauseSet.add(clause);
  };

  const addNonCjkSegment = (segment: string) => {
    const cleaned = segment.replace(/[^\p{L}\p{N}\-_#]+/gu, " ").trim();
    for (const tok of cleaned.split(/\s+/).filter(Boolean)) {
      addClause(tok.length >= 2 ? `${escapeFtsTerm(tok)}*` : escapeFtsTerm(tok));
    }
  };

  for (const part of rawParts) {
    // A word with CJK in it is checked piece by piece, the punctuation between them dropped (`修复OAuth登录` ->
    // 修复, oauth, 登录; `证书，续费` -> 证书, 续费), as the FTS clauses are. Any other word as typed (`c++`, `🎉`, `，`).
    const pieces: string[] = [];
    const addPiece = (piece: string) => {
      if (piece) pieces.push(piece.toLowerCase());
    };

    // Split mixed CJK and non-CJK segments (e.g. `评分8.8` -> `评分` + `8.8`).
    let cursor = 0;
    for (const m of part.matchAll(CJK_RUN_RE)) {
      const idx = m.index ?? 0;
      if (idx > cursor) {
        addNonCjkSegment(part.slice(cursor, idx));
        addPiece(trimPiece(part.slice(cursor, idx)));
      }
      const run = m[0];
      addPiece(run);
      if (run.length === 1) {
        // Prefix query matches both standalone unigrams and any bigram starting with this character.
        addClause(`${escapeFtsTerm(run)}*`);
      } else {
        for (let i = 0; i < run.length - 1; i += 1) {
          addClause(escapeFtsTerm(run.slice(i, i + 2)));
        }
      }
      cursor = idx + run.length;
    }
    if (cursor < part.length) {
      addNonCjkSegment(part.slice(cursor));
      if (cursor > 0) addPiece(trimPiece(part.slice(cursor)));
    }
    verifyTerms.push(...(cursor > 0 ? pieces : [part.toLowerCase()]));
  }

  return {
    ftsMatch: clauseSet.size > 0 ? [...clauseSet].join(" ") : null,
    clauses: [...clauseSet],
    verifyTerms,
    hasSingleCjkOnly: false,
  };
}

function stripTrailingUrlPunctuation(raw: string): string {
  let out = raw;
  while (out.length > 0) {
    const last = out[out.length - 1]!;
    if (
      last === "." ||
      last === "," ||
      last === ";" ||
      last === ":" ||
      last === "!" ||
      last === "?" ||
      last === "。" ||
      last === "，" ||
      last === "；" ||
      last === "、" ||
      last === "）" ||
      last === "】" ||
      last === "》"
    ) {
      out = out.slice(0, -1);
      continue;
    }
    if (last === ")") {
      const opens = (out.match(/\(/g) ?? []).length;
      const closes = (out.match(/\)/g) ?? []).length;
      if (closes > opens) {
        out = out.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return out;
}

function normalizeUrlKey(url: URL): string {
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
  return `${host}${pathname}${url.search}`;
}

function stripInlineMarkdown(raw: string): string {
  return raw
    .replace(/``([^`\n]+?)``/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/(\*\*\*|___)([^\n]*?)\1/g, "$2")
    .replace(/(\*\*|~~)([^\n]*?)\1/g, "$2")
    .replace(/(^|[^\w`])__([^\n`]+?)__(?=[^\w`]|$)/g, "$1$2")
    .replace(/(^|[^\w`*])\*([^\s*\n](?:[^\n*]*?[^\s*\n])?)\*(?=[^\w`*]|$)/g, "$1$2")
    .replace(/(^|[^\w`_])_([^\s_\n](?:[^\n_]*?[^\s_\n])?)_(?=[^\w`_]|$)/g, "$1$2")
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1");
}

function cleanMarkdownForSearch(raw: string, maxChars: number): string {
  const bounded = safeSlice(raw, 0, maxChars * 2);
  const cleaned = stripGookoComments(bounded)
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<(https?:\/\/[^\s<>]+)>/gi, "$1")
    .replace(/<\/?(?:details|summary|sup|sub|kbd|mark|span|div|p|strong|em|b|i|code|pre|del|ins)\b[^>]*>/gi, " ")
    .replace(/!\[([^[\]\n]*)\]\((?:[^()\s\n]|\([^()\s\n]*\))*\)/g, "$1")
    .replace(/\[([^[\]\n]*)\]\(((?:[^()\s\n]|\([^()\s\n]*\))*)\)/g, (_, label: string, url: string) => (label.trim() ? label : url))
    .replace(/(?:^|\n)[ \t]*(?:`{3,}|~{3,})[^\n]*(?=\n|$)/g, "\n")
    .replace(/(?:^|\n)[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*(?=\n|$)/g, "\n")
    .replace(/(?:^|\n)[ \t]*(?:[-*_][ \t]*){3,}(?=\n|$)/g, "\n")
    .replace(/(?:^|\n)[ \t]*(?:>[ \t]*)*(?:#{1,6}[ \t]+|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|>[ \t]*)/g, "\n")
    .replace(/(?:^|\n)[ \t]*\|([^\n]+?)\|[ \t]*(?=\n|$)/g, (_, row: string) => `\n${row.replace(/\s*\|\s*/g, " · ")}`)
    .replace(/[ \t]+\|[ \t]+/g, " · ");

  return stripInlineMarkdown(cleaned)
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function cleanMarkdownBounded(raw: string, maxChars: number): string {
  const cleaned = cleanMarkdownForSearch(raw, maxChars);
  return cleaned.length > maxChars ? safeSlice(cleaned, 0, maxChars).trimEnd() : cleaned;
}

function extractUrlEntity(rawUrl: string, label?: string): ExtractedSearchEntity | undefined {
  const cleaned = stripTrailingUrlPunctuation(rawUrl.trim());
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  const host = parsed.hostname.toLowerCase();
  const displayHost = host.replace(/^www\./, "");
  const cleanLabel = label ? safeSlice(stripInlineMarkdown(label).replace(/\s+/g, " ").trim(), 0, 120) : "";
  const iconKind = classifyUrlIconKind(parsed);

  // GitHub Pull Request
  if (matchesDomain(host, "github.com")) {
    const pr = GITHUB_PR_RE.exec(parsed.pathname);
    if (pr) {
      const repo = `${pr[1]}/${pr[2]}`;
      const num = Number(pr[3]);
      return {
        kind: "pr",
        key: `${repo.toLowerCase()}#${num}`,
        title: cleanLabel && cleanLabel !== cleaned ? cleanLabel : `${repo} #${num}`,
        subtitle: repo,
        url: `https://github.com/${repo}/pull/${num}`,
        iconKind: "github",
        meta: { prNumber: num },
      };
    }
    const issue = GITHUB_ISSUE_RE.exec(parsed.pathname);
    if (issue) {
      const repo = `${issue[1]}/${issue[2]}`;
      const num = Number(issue[3]);
      return {
        kind: "ticket",
        key: `${repo.toLowerCase()}#${num}`,
        title: cleanLabel && cleanLabel !== cleaned ? cleanLabel : `${repo} #${num}`,
        subtitle: repo,
        url: `https://github.com/${repo}/issues/${num}`,
        iconKind: "github",
      };
    }
  }

  // GitLab Merge Request
  if (iconKind === "gitlab") {
    const mr = GITLAB_MR_RE.exec(parsed.pathname);
    if (mr) {
      const repo = mr[1]!;
      const num = Number(mr[2]);
      return {
        kind: "pr",
        key: `${repo.toLowerCase()}!${num}`,
        title: cleanLabel && cleanLabel !== cleaned ? cleanLabel : `${repo} !${num}`,
        subtitle: repo,
        url: cleaned,
        iconKind: "gitlab",
        meta: { prNumber: num },
      };
    }
  }

  // JIRA browse URL
  const jira = JIRA_BROWSE_RE.exec(parsed.pathname);
  if (jira) {
    const ticketKey = jira[1]!.toUpperCase();
    const prefix = ticketKey.split("-", 1)[0]!;
    if (!NON_TICKET_PREFIXES.has(prefix)) {
      return {
        kind: "ticket",
        key: ticketKey,
        title: cleanLabel && cleanLabel !== cleaned ? `${ticketKey} · ${cleanLabel}` : ticketKey,
        subtitle: displayHost,
        url: cleaned,
        iconKind: "jira",
      };
    }
  }

  // Linear issue URL
  if (matchesDomain(host, "linear.app")) {
    const linear = LINEAR_ISSUE_RE.exec(parsed.pathname);
    if (linear) {
      const ticketKey = linear[1]!.toUpperCase();
      return {
        kind: "ticket",
        key: ticketKey,
        title: cleanLabel && cleanLabel !== cleaned ? `${ticketKey} · ${cleanLabel}` : ticketKey,
        subtitle: "linear.app",
        url: cleaned,
        iconKind: "linear",
      };
    }
  }

  const shortPath = (() => {
    try {
      const decoded = decodeURI(`${parsed.pathname}${parsed.search}`);
      return decoded && decoded !== "/" ? decoded : "";
    } catch {
      return parsed.pathname !== "/" ? parsed.pathname : "";
    }
  })();

  return {
    kind: "link",
    key: normalizeUrlKey(parsed),
    title: cleanLabel && cleanLabel !== cleaned ? cleanLabel : `${displayHost}${shortPath}`.slice(0, 120),
    subtitle: displayHost,
    url: cleaned,
    ...(iconKind ? { iconKind } : {}),
  };
}

function collectEntitiesFromText(text: string, out: Map<string, ExtractedSearchEntity>): void {
  const seenUrls = new Set<string>();
  const seenTicketKeys = new Set<string>();

  const put = (entity: ExtractedSearchEntity) => {
    const mapKey = `${entity.kind}:${entity.key}`;
    const existing = out.get(mapKey);
    // Prefer an entity with a URL or richer title over a bare mention.
    if (!existing || (!existing.url && entity.url) || (existing.title === existing.key && entity.title !== entity.key)) {
      out.set(mapKey, entity);
    }
    if (entity.kind === "ticket") seenTicketKeys.add(entity.key.toUpperCase());
  };

  for (const m of text.matchAll(MD_LINK_RE)) {
    const label = m[1];
    const rawUrl = m[2]!;
    const entity = extractUrlEntity(rawUrl, label);
    if (entity) {
      seenUrls.add(stripTrailingUrlPunctuation(rawUrl));
      put(entity);
    }
  }

  for (const m of text.matchAll(BARE_URL_RE)) {
    const cleaned = stripTrailingUrlPunctuation(m[0]);
    if (seenUrls.has(cleaned)) continue;
    const entity = extractUrlEntity(cleaned);
    if (entity) {
      seenUrls.add(cleaned);
      put(entity);
    }
  }

  // Standalone JIRA/Linear-style ticket keys in prose (skip code fences, inline code, internal trailers, and URLs).
  const proseNoCode = stripGookoComments(withoutFencedBlocks(text), { unclosed: true, replacement: " " })
    .replace(/``[^`\n]+?``/g, " ")
    .replace(/`[^`\n]+`/g, " ")
    .replace(BARE_URL_RE, " ");
  for (const m of proseNoCode.matchAll(TICKET_KEY_RE)) {
    const full = m[1]!;
    const prefix = full.split("-", 1)[0]!;
    if (NON_TICKET_PREFIXES.has(prefix)) continue;
    // Require at least 2 letters in prefix to avoid single-letter noise.
    if (prefix.length < 2 || /^\d+$/.test(prefix)) continue;
    if (seenTicketKeys.has(full)) continue;
    put({
      kind: "ticket",
      key: full,
      title: full,
      subtitle: "Issue",
      iconKind: "jira",
    });
  }
}

export interface SearchFileRefInput {
  readonly fileId: string;
  readonly name: string;
  readonly mediaType: string;
  readonly sourcePath?: string;
}

function collectFileRefEntities(files: readonly SearchFileRefInput[] | undefined, out: Map<string, ExtractedSearchEntity>): void {
  if (!files || files.length === 0) return;
  for (const file of files) {
    const name = file.name.trim();
    if (!name) continue;
    const key = file.sourcePath?.trim() || `file:${file.fileId}`;
    const subtitle = file.sourcePath?.trim() || name;
    const iconKind = classifyFileIconKind(name);
    out.set(`file:${key}`, {
      kind: "file",
      key,
      title: name,
      subtitle,
      ...(iconKind ? { iconKind } : {}),
      ...(file.mediaType ? { meta: { mimeType: file.mediaType } } : {}),
    });
  }
}

function summarizeToolArgsForSearch(args: unknown): { readonly summary: string; readonly filePath?: string } {
  if (!args || typeof args !== "object" || Array.isArray(args)) return { summary: "" };
  const obj = args as Record<string, unknown>;
  const filePath = typeof obj.path === "string" ? obj.path.trim() : typeof obj.file_path === "string" ? obj.file_path.trim() : undefined;
  const parts: string[] = [];
  for (const key of ["command", "path", "file_path", "query", "url", "pattern", "title", "conversation"]) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) {
      parts.push(val.trim().replace(/\s+/g, " ").slice(0, 240));
    }
  }
  return { summary: parts.join(" · ").slice(0, 400), ...(filePath ? { filePath } : {}) };
}

function textOfContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block: { type?: string; text?: string }) => (block?.type === "text" && typeof block.text === "string" ? block.text : ""))
    .filter(Boolean)
    .join("\n");
}

/** Extracts clean searchable documents (no noisy stdout tool outputs) and structured entities from a stored Pi entry. */
export function extractSearchArtifacts(
  entry: unknown,
  options?: {
    readonly commandMessage?: string;
    readonly commandKey?: string | null;
    readonly files?: readonly SearchFileRefInput[];
  },
): {
  readonly timestampMs: number;
  readonly docs: readonly ExtractedSearchDoc[];
  readonly entities: readonly ExtractedSearchEntity[];
} {
  const e = entry as {
    type?: string;
    customType?: string;
    display?: boolean;
    timestamp?: string;
    content?: unknown;
    message?: { role?: string; content?: unknown };
  };
  const parsedTs = e?.timestamp ? Date.parse(e.timestamp) : Number.NaN;
  const timestampMs = Number.isFinite(parsedTs) ? parsedTs : Date.now();
  const docs: ExtractedSearchDoc[] = [];
  const entityMap = new Map<string, ExtractedSearchEntity>();

  if (e?.type === "custom_message" && e.display === true) {
    const raw = textOfContent(e.content).replace(NOTICE_HEADER_RE, "");
    const clean = cleanMarkdownBounded(raw, 8_192);
    if (clean) {
      docs.push({ docKind: "notice", plainText: clean, tokens: buildSearchTokens(clean) });
      collectEntitiesFromText(safeSlice(raw, 0, 16_384), entityMap);
    }
    return { timestampMs, docs, entities: [...entityMap.values()] };
  }

  if (e?.type !== "message" || !e.message) {
    return { timestampMs, docs, entities: [] };
  }

  const role = e.message.role;
  if (role === "user") {
    const raw = textOfContent(e.message.content);
    collectFileRefEntities(options?.files, entityMap);
    const body = projectUserText(raw, options?.commandMessage, {
      stripCommandKey: Boolean(options?.commandKey),
      hasFiles: Boolean(options?.files?.length),
    });
    const clean = cleanMarkdownBounded(body, 16_384);
    if (clean) {
      docs.push({ docKind: "user", plainText: clean, tokens: buildSearchTokens(clean) });
      collectEntitiesFromText(safeSlice(body, 0, 32_768), entityMap);
    }
    return { timestampMs, docs, entities: [...entityMap.values()] };
  }

  if (role === "assistant") {
    collectFileRefEntities(options?.files, entityMap);
    const content = e.message.content;
    if (typeof content === "string") {
      const clean = cleanMarkdownBounded(content, 32_768);
      if (clean) {
        docs.push({ docKind: "assistant", plainText: clean, tokens: buildSearchTokens(clean) });
        collectEntitiesFromText(safeSlice(content, 0, 65_536), entityMap);
      }
      return { timestampMs, docs, entities: [...entityMap.values()] };
    }
    if (Array.isArray(content)) {
      const textParts: string[] = [];
      const toolMetaParts: string[] = [];
      for (const block of content as { type?: string; text?: string; name?: string; arguments?: unknown }[]) {
        if (block?.type === "text" && typeof block.text === "string" && block.text.trim()) {
          textParts.push(block.text);
        } else if (block?.type === "toolCall" && typeof block.name === "string" && block.name !== "ask_user") {
          const { summary, filePath } = summarizeToolArgsForSearch(block.arguments);
          if (summary) {
            toolMetaParts.push(`${block.name}: ${summary}`);
            collectEntitiesFromText(summary, entityMap);
          }
          if (filePath && filePath.length <= 512 && !filePath.includes("\n") && !filePath.endsWith("/")) {
            const name = filePath.split("/").pop()?.trim() || "";
            if (name && name !== "." && name !== ".." && !entityMap.has(`file:${filePath}`)) {
              const iconKind = classifyFileIconKind(name);
              entityMap.set(`file:${filePath}`, {
                kind: "file",
                key: filePath,
                title: name,
                subtitle: filePath,
                ...(iconKind ? { iconKind } : {}),
              });
            }
          }
        }
      }
      if (textParts.length > 0) {
        const joined = textParts.join("\n\n");
        const clean = cleanMarkdownBounded(joined, 32_768);
        if (clean) {
          docs.push({ docKind: "assistant", plainText: clean, tokens: buildSearchTokens(clean) });
          collectEntitiesFromText(safeSlice(joined, 0, 65_536), entityMap);
        }
      }
      if (toolMetaParts.length > 0) {
        const metaText = safeSlice(toolMetaParts.join("\n"), 0, 2_048);
        docs.push({ docKind: "tool_meta", plainText: metaText, tokens: buildSearchTokens(metaText) });
      }
    }
  }

  return { timestampMs, docs, entities: [...entityMap.values()] };
}

/** Builds a ~148-char surrogate-safe centered snippet and exact UTF-16 `[start, end)` highlight spans for all query terms. */
export function buildSnippet(
  plainText: string,
  terms: readonly string[],
  maxLen = 148,
): {
  readonly snippet: string;
  readonly highlights: readonly (readonly [number, number])[];
} {
  const flat = plainText.replace(/\s+/g, " ").trim();
  if (!flat) return { snippet: "", highlights: [] };
  // Terms are found in a width-folded copy (same length, same offsets): `api` in `ＡＰＩ`.
  const probe = foldWidth(flat);
  const cleanTerms = [...new Set(terms.map((t) => t.trim()).filter((t) => t.length > 0))].sort((a, b) => b.length - a.length);

  // Use case-insensitive regex directly against `flat` so UTF-16 indices stay exact even when `.toLowerCase()` changes string length (e.g. `İ`).
  let firstHit = -1;
  const termRegexes: RegExp[] = [];
  for (const term of cleanTerms) {
    try {
      const re = new RegExp(escapeRegExp(term), "gi");
      termRegexes.push(re);
      const m = re.exec(probe);
      if (m && (firstHit === -1 || m.index < firstHit)) firstHit = m.index;
    } catch {
      // skip invalid pattern
    }
  }

  let start = 0;
  let end = Math.min(flat.length, maxLen);
  if (firstHit > 42 && flat.length > maxLen) {
    start = Math.max(0, firstHit - 42);
    end = Math.min(flat.length, start + maxLen);
    if (end - start < maxLen) start = Math.max(0, end - maxLen);
  }
  const core = safeSlice(flat, start, end);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < flat.length ? "…" : "";
  const snippet = `${prefix}${core}${suffix}`;

  const highlights: [number, number][] = [];
  if (termRegexes.length > 0) {
    const snippetProbe = foldWidth(snippet);
    for (const re of termRegexes) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null = re.exec(snippetProbe);
      while (m !== null) {
        if (m[0].length === 0) break;
        highlights.push([m.index, m.index + m[0].length]);
        m = re.exec(snippetProbe);
      }
    }
    highlights.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    // Merge overlapping/touching highlight spans so renderers can slice monotonically.
    const merged: [number, number][] = [];
    for (const span of highlights) {
      const prev = merged[merged.length - 1];
      if (prev && span[0] <= prev[1]) {
        if (span[1] > prev[1]) prev[1] = span[1];
      } else {
        merged.push([span[0], span[1]]);
      }
    }
    return { snippet, highlights: merged };
  }
  return { snippet, highlights: [] };
}

function stripDiacritics(raw: string): string {
  return raw.normalize("NFD").replace(/\p{Diacritic}/gu, "");
}

export function matchesAllTerms(haystackLower: string, terms: readonly string[]): boolean {
  const hay = foldWidth(haystackLower);
  let folded: string | undefined;
  for (const term of terms) {
    if (hay.includes(term)) continue;
    // Match SQLite FTS5 `remove_diacritics 2` when user searches ASCII (e.g. "cafe" -> "café").
    if (folded === undefined) folded = stripDiacritics(hay);
    if (!folded.includes(stripDiacritics(term))) return false;
  }
  return true;
}

const DOC_KIND_WEIGHT: Record<SearchDocKind, number> = {
  user: 3.0,
  assistant: 2.0,
  notice: 1.5,
  tool_meta: 1.1,
};

/** The text an entity is searched in: `matchesAllTerms` over it decides a hit. */
function entityHaystack(key: string, title: string, subtitle: string, url: string | null, iconKind: string | null): string {
  const aliasText = iconKind ? (ICON_KIND_ALIASES[iconKind]?.join(" ") ?? "") : "";
  return `${key} ${title} ${subtitle} ${url ?? ""} ${aliasText}`.toLowerCase();
}

/** Folded as `matchesAllTerms` folds (width, diacritics), so the entity index finds whatever it would accept. */
function entityFtsTerm(text: string): string {
  return stripDiacritics(foldWidth(text));
}

/** Encapsulates SQLite search schema, incremental indexing, background backfill, and ranked querying. */
export class SearchIndex {
  readonly #db: DatabaseSync;
  readonly #stmts = new Map<string, StatementSync>();
  #backfillDone = 0;
  #backfillTotal = 0;
  #backfilling = false;

  constructor(db: DatabaseSync) {
    this.#db = db;
    initSearchSchema(this.#db, (id, key, title, subtitle, url, iconKind) => this.#indexEntityFtsRow(id, key, title, subtitle, url, iconKind));
  }

  /** The entity's text as the search filters it (`entityHaystack`), folded as `entityFtsTerm` folds a term. */
  #indexEntityFtsRow(rowId: number | bigint, key: string, title: string, subtitle: string, url: string | null, iconKind: string | null): void {
    const text = entityFtsTerm(entityHaystack(key, title, subtitle, url, iconKind));
    this.#stmt("INSERT OR REPLACE INTO search_entities_fts (rowid, tokens) VALUES (?, ?)").run(rowId, text);
  }

  #stmt(sql: string): StatementSync {
    let stmt = this.#stmts.get(sql);
    if (!stmt) {
      if (this.#stmts.size >= 64) {
        const firstKey = this.#stmts.keys().next().value;
        if (firstKey !== undefined) this.#stmts.delete(firstKey);
      }
      stmt = this.#db.prepare(sql);
      this.#stmts.set(sql, stmt);
    }
    return stmt;
  }

  progress(): SearchBackfillProgress | undefined {
    return this.#backfilling ? { done: this.#backfillDone, total: this.#backfillTotal } : undefined;
  }

  /** Indexes one stored entry inside the caller's existing SQLite transaction (idempotent). */
  indexEntry(
    conversationId: string,
    seq: number,
    entryId: string,
    entry: unknown,
    commandMessage?: string,
    meta?: { readonly commandKey?: string | null },
  ): void {
    const fileRows = this.#stmt(
      "SELECT file_id, name, media_type, source_path FROM file_refs WHERE conversation_id = ? AND entry_id = ? AND role IN ('upload', 'markdown_file', 'markdown_media') ORDER BY id ASC",
    ).all(conversationId, entryId) as { file_id: string; name: string; media_type: string; source_path: string | null }[];
    const files: SearchFileRefInput[] = fileRows.map((r) => ({
      fileId: r.file_id,
      name: r.name,
      mediaType: r.media_type,
      ...(r.source_path ? { sourcePath: r.source_path } : {}),
    }));
    const { timestampMs, docs, entities } = extractSearchArtifacts(entry, {
      ...(commandMessage !== undefined ? { commandMessage } : {}),
      ...(meta?.commandKey !== undefined ? { commandKey: meta.commandKey } : {}),
      ...(files.length > 0 ? { files } : {}),
    });
    const insertDoc = this.#stmt(
      "INSERT OR IGNORE INTO search_docs (conversation_id, seq, entry_id, doc_kind, timestamp_ms, plain_text) VALUES (?, ?, ?, ?, ?, ?)",
    );
    const insertFts = this.#stmt("INSERT INTO search_fts (rowid, conv_key, tokens) VALUES (?, ?, ?)");
    const convKey = convKeyOf(conversationId);
    for (const doc of docs) {
      const res = insertDoc.run(conversationId, seq, entryId, doc.docKind, timestampMs, doc.plainText);
      if (res.changes > 0) {
        insertFts.run(res.lastInsertRowid, convKey, doc.tokens);
      }
    }
    if (entities.length > 0) {
      const upsertEntity = this.#stmt(
        `INSERT INTO search_entities (conversation_id, seq, entry_id, timestamp_ms, kind, key, title, subtitle, url, icon_kind, meta_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(conversation_id, seq, kind, key) DO UPDATE SET
           entry_id = excluded.entry_id,
           timestamp_ms = excluded.timestamp_ms,
           title = excluded.title,
           subtitle = excluded.subtitle,
           url = excluded.url,
           icon_kind = excluded.icon_kind,
           meta_json = excluded.meta_json
         RETURNING id`,
      );
      for (const entity of entities) {
        const row = upsertEntity.get(
          conversationId,
          seq,
          entryId,
          timestampMs,
          entity.kind,
          entity.key,
          entity.title,
          entity.subtitle,
          entity.url ?? null,
          entity.iconKind ?? null,
          entity.meta ? JSON.stringify(entity.meta) : null,
        ) as { id: number | bigint } | undefined;
        if (row) this.#indexEntityFtsRow(row.id, entity.key, entity.title, entity.subtitle, entity.url ?? null, entity.iconKind ?? null);
      }
    }
  }

  /** Upserts `file` search entities for an entry whose `file_refs` were populated after initial insert (e.g. assistant markdown scans). */
  indexEntryFiles(conversationId: string, entryId: string): void {
    const entryRow = this.#stmt(
      `SELECT e.seq, e.timestamp_ms, c.kind
       FROM entries e JOIN conversations c ON c.id = e.conversation_id
       WHERE e.conversation_id = ? AND e.entry_id = ?`,
    ).get(conversationId, entryId) as { seq: number; timestamp_ms: number | null; kind: string } | undefined;
    if (!entryRow || entryRow.kind === "run") return;
    const fileRows = this.#stmt(
      "SELECT file_id, name, media_type, source_path FROM file_refs WHERE conversation_id = ? AND entry_id = ? AND role IN ('upload', 'markdown_file', 'markdown_media') ORDER BY id ASC",
    ).all(conversationId, entryId) as { file_id: string; name: string; media_type: string; source_path: string | null }[];
    if (fileRows.length === 0) return;
    const entityMap = new Map<string, ExtractedSearchEntity>();
    collectFileRefEntities(
      fileRows.map((r) => ({ fileId: r.file_id, name: r.name, mediaType: r.media_type, ...(r.source_path ? { sourcePath: r.source_path } : {}) })),
      entityMap,
    );
    const ts = entryRow.timestamp_ms ?? Date.now();
    const upsert = this.#stmt(
      `INSERT INTO search_entities (conversation_id, seq, entry_id, timestamp_ms, kind, key, title, subtitle, url, icon_kind, meta_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(conversation_id, seq, kind, key) DO UPDATE SET
         entry_id = excluded.entry_id, timestamp_ms = excluded.timestamp_ms, title = excluded.title,
         subtitle = excluded.subtitle, url = excluded.url, icon_kind = excluded.icon_kind, meta_json = excluded.meta_json
       RETURNING id`,
    );
    for (const entity of entityMap.values()) {
      const row = upsert.get(
        conversationId,
        entryRow.seq,
        entryId,
        ts,
        entity.kind,
        entity.key,
        entity.title,
        entity.subtitle,
        entity.url ?? null,
        entity.iconKind ?? null,
        entity.meta ? JSON.stringify(entity.meta) : null,
      ) as { id: number | bigint } | undefined;
      if (row) this.#indexEntityFtsRow(row.id, entity.key, entity.title, entity.subtitle, entity.url ?? null, entity.iconKind ?? null);
    }
  }

  /** Upserts the session's cached GitHub/GitLab PR fact into `search_entities` so PR search works even without a pasted link. */
  upsertConversationPr(conversationId: string, pr: PrInfo): void {
    if (!pr?.url || !pr.number) return;
    const parsedEntity = extractUrlEntity(pr.url, pr.title);
    const key = parsedEntity?.kind === "pr" ? parsedEntity.key : `pr#${pr.number}`;
    const subtitle = parsedEntity?.subtitle || "github.com";
    const iconKind = parsedEntity?.iconKind || "github";
    const title = pr.title?.trim() ? `#${pr.number} ${pr.title.trim()}` : parsedEntity?.title || `PR #${pr.number}`;
    const meta = JSON.stringify({ prState: pr.draft && pr.state === "OPEN" ? "DRAFT" : pr.state, prNumber: pr.number });
    const convRow = this.#stmt("SELECT COALESCE(last_activity_at, created_at) AS ts FROM conversations WHERE id = ?").get(conversationId) as
      | { ts: number }
      | undefined;
    const initialTs = convRow?.ts ?? Date.now();
    // Preserve original timestamp_ms on conflict so opening session details doesn't artificially bump old PRs to the top.
    const row = this.#stmt(
      `INSERT INTO search_entities (conversation_id, seq, entry_id, timestamp_ms, kind, key, title, subtitle, url, icon_kind, meta_json)
       VALUES (?, 0, 'session-pr', ?, 'pr', ?, ?, ?, ?, ?, ?)
       ON CONFLICT(conversation_id, seq, kind, key) DO UPDATE SET
         title = excluded.title,
         subtitle = excluded.subtitle,
         url = excluded.url,
         icon_kind = excluded.icon_kind,
         meta_json = excluded.meta_json
       RETURNING id`,
    ).get(conversationId, initialTs, key, title, subtitle, pr.url, iconKind, meta) as { id: number } | undefined;
    if (row) this.#indexEntityFtsRow(row.id, key, title, subtitle, pr.url, iconKind);
  }

  /** Synchronously backfills all unindexed entries (used in unit tests). */
  backfillAllSync(): number {
    const rows = this.#db
      .prepare(
        `SELECT e.conversation_id, e.seq, e.entry_id, e.entry, e.command_key, cmd.command AS cmd_json
         FROM entries e
         JOIN conversations c ON c.id = e.conversation_id
         LEFT JOIN commands cmd ON cmd.key = e.command_key
         WHERE c.kind != 'run'
           AND NOT EXISTS (SELECT 1 FROM search_docs d WHERE d.conversation_id = e.conversation_id AND d.seq = e.seq)
         ORDER BY e.rowid`,
      )
      .all() as {
      conversation_id: string;
      seq: number;
      entry_id: string;
      entry: string;
      command_key: string | null;
      cmd_json: string | null;
    }[];
    if (rows.length === 0) {
      this.#stmt("INSERT OR REPLACE INTO kv (k, v) VALUES ('search_index_version', ?)").run(SEARCH_INDEX_VERSION);
      return 0;
    }
    this.#db.exec("BEGIN");
    try {
      for (const row of rows) {
        try {
          const cmdMessage = row.cmd_json ? extractCommandUserPayload(row.cmd_json).message : undefined;
          this.indexEntry(row.conversation_id, row.seq, row.entry_id, JSON.parse(row.entry), cmdMessage, { commandKey: row.command_key });
        } catch {
          // skip corrupt row
        }
      }
      this.#stmt("INSERT OR REPLACE INTO kv (k, v) VALUES ('search_index_version', ?)").run(SEARCH_INDEX_VERSION);
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
    return rows.length;
  }

  /** Non-blocking chunked backfill on server startup (60 entries per tick, yields event loop, resumes via kv cursor). */
  startBackfill(signal?: AbortSignal): void {
    const versionRow = this.#stmt("SELECT v FROM kv WHERE k = 'search_index_version'").get() as { v: string } | undefined;
    if (versionRow?.v === SEARCH_INDEX_VERSION) return;
    if (this.#backfilling) return;

    const totalRow = this.#db.prepare("SELECT COUNT(*) AS n FROM entries e JOIN conversations c ON c.id = e.conversation_id WHERE c.kind != 'run'").get() as {
      n: number;
    };
    this.#backfillTotal = totalRow.n;
    this.#backfillDone = 0;
    if (this.#backfillTotal === 0) {
      this.#stmt("INSERT OR REPLACE INTO kv (k, v) VALUES ('search_index_version', ?)").run(SEARCH_INDEX_VERSION);
      this.#stmt("DELETE FROM kv WHERE k = 'search_backfill_rowid'").run();
      return;
    }

    const cursorRow = this.#stmt("SELECT v FROM kv WHERE k = 'search_backfill_rowid'").get() as { v: string } | undefined;
    let lastRowid = 0;

    // If upgrading from an older version (and not already mid-rebuild), wipe derived index tables cleanly.
    if (versionRow?.v && versionRow.v !== SEARCH_INDEX_VERSION) {
      this.#db.exec("BEGIN");
      try {
        this.#db.exec("DELETE FROM search_docs;");
        // Contentless FTS5 tables reject `DELETE FROM search_fts`; use the FTS5 special `delete-all` command.
        this.#db.exec("INSERT INTO search_fts(search_fts) VALUES('delete-all');");
        // Preserve `session-pr` rows (which come from live git/PR checks rather than stored message entries).
        this.#db.exec("DELETE FROM search_entities WHERE entry_id != 'session-pr';");
        this.#db.exec("DELETE FROM search_entities_fts;");
        rebuildEntityFts(this.#db, (id, key, title, subtitle, url, iconKind) => this.#indexEntityFtsRow(id, key, title, subtitle, url, iconKind));
        this.#stmt("DELETE FROM kv WHERE k IN ('search_index_version', 'search_backfill_rowid')").run();
        this.#db.exec("COMMIT");
      } catch (error) {
        this.#db.exec("ROLLBACK");
        console.error("search backfill reset failed:", error);
        return;
      }
    } else if (cursorRow?.v) {
      const parsedCursor = Number.parseInt(cursorRow.v, 10);
      if (Number.isFinite(parsedCursor) && parsedCursor > 0) {
        lastRowid = parsedCursor;
        const doneRow = this.#stmt(
          "SELECT COUNT(*) AS n FROM entries e JOIN conversations c ON c.id = e.conversation_id WHERE c.kind != 'run' AND e.rowid <= ?",
        ).get(lastRowid) as { n: number };
        this.#backfillDone = Math.min(this.#backfillTotal, doneRow.n);
      }
    }

    this.#backfilling = true;
    const selectBatch = this.#stmt(
      `SELECT e.rowid AS rid, e.conversation_id, e.seq, e.entry_id, e.entry, e.command_key, cmd.command AS cmd_json
       FROM entries e
       JOIN conversations c ON c.id = e.conversation_id
       LEFT JOIN commands cmd ON cmd.key = e.command_key
       WHERE c.kind != 'run' AND e.rowid > ?
       ORDER BY e.rowid ASC
       LIMIT 60`,
    );

    const step = () => {
      if (signal?.aborted) {
        this.#backfilling = false;
        return;
      }
      const batch = selectBatch.all(lastRowid) as {
        rid: number;
        conversation_id: string;
        seq: number;
        entry_id: string;
        entry: string;
        command_key: string | null;
        cmd_json: string | null;
      }[];
      if (batch.length === 0) {
        this.#db.exec("BEGIN");
        try {
          this.#stmt("INSERT OR REPLACE INTO kv (k, v) VALUES ('search_index_version', ?)").run(SEARCH_INDEX_VERSION);
          this.#stmt("DELETE FROM kv WHERE k = 'search_backfill_rowid'").run();
          this.#db.exec("COMMIT");
        } catch (error) {
          this.#db.exec("ROLLBACK");
          console.error("search backfill finalize failed:", error);
        }
        this.#backfilling = false;
        return;
      }
      this.#db.exec("BEGIN");
      try {
        for (const row of batch) {
          lastRowid = row.rid;
          try {
            const cmdMessage = row.cmd_json ? extractCommandUserPayload(row.cmd_json).message : undefined;
            this.indexEntry(row.conversation_id, row.seq, row.entry_id, JSON.parse(row.entry), cmdMessage, { commandKey: row.command_key });
          } catch {
            // ignore corrupt JSON
          }
        }
        this.#stmt("INSERT OR REPLACE INTO kv (k, v) VALUES ('search_backfill_rowid', ?)").run(String(lastRowid));
        this.#db.exec("COMMIT");
      } catch (error) {
        this.#db.exec("ROLLBACK");
        console.error("search backfill batch failed:", error);
        this.#backfilling = false;
        return;
      }
      this.#backfillDone = Math.min(this.#backfillTotal, this.#backfillDone + batch.length);
      setImmediate(step);
    };
    setImmediate(step);
  }

  /** Executes a ranked search across conversations, structured entities, and full-text messages. */
  search(input: SearchQueryInput, prLookup?: (conversationId: string) => PrBadge | undefined): SearchResponse {
    const started = performance.now();
    const rawQuery = (input.query ?? "").trim().slice(0, 200);
    const scope = input.scope === "conversation" && input.conversationId ? "conversation" : "all";
    const includeArchived = input.includeArchived !== false;
    const limit = Math.max(1, Math.min(200, Math.floor(input.limit ?? 20)));
    const kindSet = input.kinds !== undefined ? new Set<SearchResultKind>(input.kinds) : null;
    const wantConversations = scope === "all" && (!kindSet || kindSet.has("conversation"));
    const wantMessages = !kindSet || kindSet.has("message");
    const entityKinds = (["pr", "ticket", "link", "file"] as const).filter((k) => !kindSet || kindSet.has(k));
    const parsed = buildFtsQuery(rawQuery);
    const lowerQuery = rawQuery.toLowerCase();

    const conversations: SearchConversationHit[] = [];
    const entities: SearchEntityHit[] = [];
    const messages: SearchMessageHit[] = [];
    let totalMessages: number | undefined;

    // 1. Conversations (including archived sessions; excludes `kind = 'run'`).
    if (wantConversations && rawQuery.length > 0) {
      const convRows = this.#stmt(
        `SELECT id, kind, title, project, branch, status, created_at, last_activity_at, last_preview
         FROM conversations
         WHERE kind != 'run'
           AND (? = 1 OR status != 'archived')
           AND (? IS NULL OR project = ?)
           AND (? IS NULL OR user_id = ?)
         ORDER BY COALESCE(last_activity_at, created_at) DESC`,
      ).all(includeArchived ? 1 : 0, input.project ?? null, input.project ?? null, input.userId ?? null, input.userId ?? null) as {
        id: string;
        kind: "main" | "assistant" | "session";
        title: string;
        project: string | null;
        branch: string | null;
        status: string;
        created_at: number;
        last_activity_at: number | null;
        last_preview: string | null;
      }[];

      const scored: { hit: SearchConversationHit; score: number }[] = [];
      for (const row of convRows) {
        const pr = prLookup?.(row.id);
        const fields = [row.title, row.branch ?? "", row.project ?? "", row.last_preview ?? "", pr ? `#${pr.number} ${pr.url}` : ""];
        const combined = fields.join(" ").toLowerCase();
        if (!matchesAllTerms(combined, parsed.verifyTerms)) continue;
        let score = 0;
        const titleLower = row.title.toLowerCase();
        if (titleLower === lowerQuery) score += 100;
        else if (titleLower.includes(lowerQuery)) score += 60;
        if (row.branch?.toLowerCase().includes(lowerQuery)) score += 45;
        if (row.status !== "archived") score += 15;
        if (row.kind === "main" || row.kind === "assistant") score += 10;
        scored.push({
          score,
          hit: {
            id: row.id,
            kind: row.kind,
            title: row.title || row.id,
            ...(row.project ? { project: row.project } : {}),
            ...(row.branch ? { branch: row.branch } : {}),
            archived: row.status === "archived",
            updatedAt: row.last_activity_at ?? row.created_at,
            ...(row.last_preview ? { preview: plainPreview(row.last_preview) } : {}),
            ...(pr ? { pr } : {}),
          },
        });
      }
      scored.sort((a, b) => b.score - a.score || b.hit.updatedAt - a.hit.updatedAt);
      for (const item of scored.slice(0, Math.min(limit, 12))) conversations.push(item.hit);
    }

    // 2. Structured entities (PR / Ticket / Link / File), deduped by (kind, key) keeping the newest occurrence + richest metadata.
    if (entityKinds.length > 0 && (rawQuery.length > 0 || kindSet !== null)) {
      const isTicketIntent = /^[a-z][a-z0-9]{1,9}-\d{1,6}$/i.test(rawQuery);
      const isPrIntent = /^(?:pr\s*)?#?\d{1,6}$/i.test(rawQuery) || /\/pull\/\d+|\/merge_requests\/\d+/i.test(rawQuery);
      const normalizedEntityTerms = parsed.verifyTerms.map((t) => (t === "pr" && isPrIntent ? "" : t.replace(/^#/, ""))).filter(Boolean);
      // Skip entity scan when user typed only "#" or punctuation that normalizes to empty.
      const runEntityQuery = rawQuery.length === 0 || normalizedEntityTerms.length > 0;
      if (runEntityQuery) {
        const whereParts: string[] = ["c.kind != 'run'", "(? = 1 OR c.status != 'archived')"];
        const args: (string | number | null)[] = [includeArchived ? 1 : 0];
        // Omit `e.kind IN (...)` when browsing all 4 kinds so SQLite walks `idx_search_entities_ts` with no temp B-tree.
        if (entityKinds.length < 4) {
          whereParts.unshift(`e.kind IN (${entityKinds.map(() => "?").join(",")})`);
          args.unshift(...entityKinds);
        }
        if (scope === "conversation" && input.conversationId) {
          whereParts.push("e.conversation_id = ?");
          args.push(input.conversationId);
        }
        if (input.project) {
          whereParts.push("c.project = ?");
          args.push(input.project);
        }
        if (input.userId) {
          whereParts.push("c.user_id = ?");
          args.push(input.userId);
        }
        if (input.site) {
          whereParts.push("LOWER(e.subtitle) LIKE ? ESCAPE '\\'");
          args.push(`%${escapeLike(input.site.toLowerCase())}%`);
        }
        if (typeof input.sinceMs === "number" && Number.isFinite(input.sinceMs)) {
          whereParts.push("e.timestamp_ms >= ?");
          args.push(input.sinceMs);
        }

        type EntityRow = {
          kind: SearchEntityKind;
          key: string;
          title: string;
          subtitle: string;
          url: string | null;
          icon_kind: string | null;
          meta_json: string | null;
          conversation_id: string;
          seq: number;
          entry_id: string;
          timestamp_ms: number;
          conv_title: string;
          conv_kind: "main" | "assistant" | "session";
          conv_project: string | null;
          conv_status: string;
        };
        // Every term is a substring of the entity's text (`matchesAllTerms` below): terms of 3+ characters through the
        // trigram index, shorter ones (which a trigram cannot hold) as `LIKE`.
        const { match: entityFtsMatch, short: likeTerms } = buildEntityFtsMatch(normalizedEntityTerms, entityFtsTerm);
        const likeWhere = [...whereParts];
        const likeArgs = [...args];
        for (const term of likeTerms) {
          const like = `%${escapeLike(term)}%`;
          const aliasIconKinds = matchingIconKindsForTerm(term);
          if (aliasIconKinds.length > 0) {
            likeWhere.push(
              `(LOWER(e.key) LIKE ? ESCAPE '\\' OR LOWER(e.title) LIKE ? ESCAPE '\\' OR LOWER(e.subtitle) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(e.url, '')) LIKE ? ESCAPE '\\' OR e.icon_kind IN (${aliasIconKinds.map(() => "?").join(",")}))`,
            );
            likeArgs.push(like, like, like, like, ...aliasIconKinds);
          } else {
            likeWhere.push(
              "(LOWER(e.key) LIKE ? ESCAPE '\\' OR LOWER(e.title) LIKE ? ESCAPE '\\' OR LOWER(e.subtitle) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(e.url, '')) LIKE ? ESCAPE '\\')",
            );
            likeArgs.push(like, like, like, like);
          }
        }
        const columns = `e.kind, e.key, e.title, e.subtitle, e.url, e.icon_kind, e.meta_json,
                   e.conversation_id, e.seq, e.entry_id, e.timestamp_ms,
                   c.title AS conv_title, c.kind AS conv_kind, c.project AS conv_project, c.status AS conv_status`;
        const rows = (
          entityFtsMatch
            ? this.#stmt(`
            SELECT ${columns}
            FROM search_entities_fts
            JOIN search_entities e ON e.id = search_entities_fts.rowid
            JOIN conversations c ON c.id = e.conversation_id
            WHERE search_entities_fts MATCH ? AND ${likeWhere.join(" AND ")}
            ORDER BY e.timestamp_ms DESC
            LIMIT 250
          `).all(entityFtsMatch, ...likeArgs)
            : this.#stmt(`
            SELECT ${columns}
            FROM search_entities e
            JOIN conversations c ON c.id = e.conversation_id
            WHERE ${likeWhere.join(" AND ")}
            ORDER BY e.timestamp_ms DESC
            LIMIT 250
          `).all(...likeArgs)
        ) as EntityRow[];

        const grouped = new Map<string, { hit: SearchEntityHit; score: number }>();
        // The session's own pull request as its row shows it now; another one as it was last stored.
        const prToneFor = (row: EntityRow, stored?: string): { prTone?: PrTone } => {
          const live = row.kind === "pr" ? prLookup?.(row.conversation_id) : undefined;
          if (live && extractUrlEntity(live.url)?.key === row.key) return { prTone: live.tone };
          return stored ? { prTone: prToneOf({ state: stored }) } : {};
        };

        for (const row of rows) {
          const hay = entityHaystack(row.key, row.title, row.subtitle, row.url, row.icon_kind);
          if (normalizedEntityTerms.length > 0 && !matchesAllTerms(hay, normalizedEntityTerms)) continue;

          let meta: { prState?: string; prNumber?: number } | undefined;
          if (row.meta_json) {
            try {
              meta = JSON.parse(row.meta_json) as { prState?: string; prNumber?: number };
            } catch {
              meta = undefined;
            }
          }

          const gKey = `${row.kind}:${row.key}`;
          const existing = grouped.get(gKey);
          if (existing) {
            const existingIsBare =
              existing.hit.title === existing.hit.key || existing.hit.title === existing.hit.url || /^https?:\/\//i.test(existing.hit.title);
            const candidateTitle = row.title || row.key;
            const candidateIsRich = candidateTitle !== row.key && candidateTitle !== row.url && !/^https?:\/\//i.test(candidateTitle);
            grouped.set(gKey, {
              score: existing.score,
              hit: {
                ...existing.hit,
                count: existing.hit.count + 1,
                ...(!existing.hit.url && row.url ? { url: row.url } : {}),
                ...(!existing.hit.iconKind && row.icon_kind ? { iconKind: row.icon_kind } : {}),
                ...(existing.hit.prTone ? {} : prToneFor(row, meta?.prState)),
                ...(existing.hit.prNumber === undefined && meta?.prNumber !== undefined ? { prNumber: meta.prNumber } : {}),
                ...(existingIsBare && candidateIsRich ? { title: candidateTitle } : {}),
              },
            });
            continue;
          }

          let score = 10;
          if (row.key.toLowerCase() === lowerQuery || row.key.toLowerCase().endsWith(`#${lowerQuery.replace(/^#/, "")}`)) score += 80;
          if (row.title.toLowerCase().includes(lowerQuery) && lowerQuery) score += 30;
          if (isTicketIntent && row.kind === "ticket") score += 40;
          if (isPrIntent && row.kind === "pr") score += 40;
          if (row.url) score += 8;

          grouped.set(gKey, {
            score,
            hit: {
              kind: row.kind,
              key: row.key,
              title: row.title || row.key,
              ...(row.subtitle ? { subtitle: row.subtitle } : {}),
              ...(row.url ? { url: row.url } : {}),
              ...(row.icon_kind ? { iconKind: row.icon_kind } : {}),
              conversationId: row.conversation_id,
              conversationTitle: row.conv_title || row.conversation_id,
              conversationKind: row.conv_kind,
              ...(row.conv_project ? { project: row.conv_project } : {}),
              archived: row.conv_status === "archived",
              seq: row.seq,
              entryId: row.entry_id,
              timestampMs: row.timestamp_ms,
              count: 1,
              ...prToneFor(row, meta?.prState),
              ...(meta?.prNumber !== undefined ? { prNumber: meta.prNumber } : {}),
            },
          });
        }

        const sortedEntities = [...grouped.values()].sort((a, b) => b.score - a.score || b.hit.timestampMs - a.hit.timestampMs);
        for (const item of sortedEntities.slice(0, Math.min(limit, 50))) entities.push(item.hit);
      }
    }

    // 3. Full-text messages (two-stage FTS5 so 32KB `plain_text` isn't copied into SQLite's temp B-tree; symbol/emoji fallback via escaped LIKE).
    if (wantMessages && rawQuery.length > 0) {
      const whereParts: string[] = ["c.kind != 'run'", "(? = 1 OR c.status != 'archived')"];
      const args: (string | number)[] = [includeArchived ? 1 : 0];
      if (scope === "conversation" && input.conversationId) {
        whereParts.push("d.conversation_id = ?");
        args.push(input.conversationId);
      }
      if (input.project) {
        whereParts.push("c.project = ?");
        args.push(input.project);
      }
      if (input.userId) {
        whereParts.push("c.user_id = ?");
        args.push(input.userId);
      }
      if (input.role === "user" || input.role === "assistant") {
        whereParts.push("d.doc_kind = ?");
        args.push(input.role);
      }
      if (typeof input.sinceMs === "number" && Number.isFinite(input.sinceMs)) {
        whereParts.push("d.timestamp_ms >= ?");
        args.push(input.sinceMs);
      }

      type DocRow = {
        conversation_id: string;
        seq: number;
        entry_id: string;
        doc_kind: SearchDocKind;
        timestamp_ms: number;
        plain_text: string;
        conv_title: string;
        conv_kind: "main" | "assistant" | "session";
        conv_project: string | null;
        conv_status: string;
        bm25_score: number;
      };

      let candidateRows: DocRow[] = [];
      const candidateCap = scope === "conversation" ? 500 : Math.min(200, limit * 5);

      if (parsed.ftsMatch) {
        try {
          const sql =
            scope === "conversation"
              ? `
                WITH ranked AS (
                  SELECT d.doc_id
                  FROM search_fts
                  JOIN search_docs d ON d.doc_id = search_fts.rowid
                  JOIN conversations c ON c.id = d.conversation_id
                  WHERE search_fts MATCH ? AND ${whereParts.join(" AND ")}
                  ORDER BY d.seq DESC
                  LIMIT ?
                )
                SELECT d.conversation_id, d.seq, d.entry_id, d.doc_kind, d.timestamp_ms, d.plain_text,
                       c.title AS conv_title, c.kind AS conv_kind, c.project AS conv_project, c.status AS conv_status,
                       0 AS bm25_score
                FROM ranked r
                JOIN search_docs d ON d.doc_id = r.doc_id
                JOIN conversations c ON c.id = d.conversation_id
                ORDER BY d.seq DESC
              `
              : `
                WITH ranked AS (
                  SELECT d.doc_id, bm25(search_fts) AS bm25_score, d.timestamp_ms
                  FROM search_fts
                  JOIN search_docs d ON d.doc_id = search_fts.rowid
                  JOIN conversations c ON c.id = d.conversation_id
                  WHERE search_fts MATCH ? AND ${whereParts.join(" AND ")}
                  ORDER BY bm25_score ASC, d.timestamp_ms DESC
                  LIMIT ?
                )
                SELECT d.conversation_id, d.seq, d.entry_id, d.doc_kind, d.timestamp_ms, d.plain_text,
                       c.title AS conv_title, c.kind AS conv_kind, c.project AS conv_project, c.status AS conv_status,
                       r.bm25_score
                FROM ranked r
                JOIN search_docs d ON d.doc_id = r.doc_id
                JOIN conversations c ON c.id = d.conversation_id
                ORDER BY r.bm25_score ASC, d.timestamp_ms DESC
              `;
          const ftsExpr =
            scope === "conversation" && input.conversationId
              ? `conv_key:"${convKeyOf(input.conversationId)}" AND {tokens}:(${parsed.ftsMatch})`
              : `{tokens}:(${parsed.ftsMatch})`;
          candidateRows = this.#stmt(sql).all(ftsExpr, ...args, candidateCap) as DocRow[];
        } catch {
          candidateRows = [];
        }
      } else if (parsed.verifyTerms.length > 0) {
        // Pure emoji/symbol queries (e.g. "🎉" or "::") have no FTS5 tokens: bounded per-term escaped LIKE scan.
        const likeClauses = parsed.verifyTerms.map(() => "d.plain_text LIKE ? ESCAPE '\\'");
        const likeArgs = parsed.verifyTerms.map((term) => `%${escapeLike(term)}%`);
        const sql = `
          SELECT d.conversation_id, d.seq, d.entry_id, d.doc_kind, d.timestamp_ms, d.plain_text,
                 c.title AS conv_title, c.kind AS conv_kind, c.project AS conv_project, c.status AS conv_status,
                 0 AS bm25_score
          FROM search_docs d
          JOIN conversations c ON c.id = d.conversation_id
          WHERE ${likeClauses.join(" AND ")} AND ${whereParts.join(" AND ")}
          ORDER BY ${scope === "conversation" ? "d.seq DESC" : "d.timestamp_ms DESC"}
          LIMIT ?
        `;
        candidateRows = this.#stmt(sql).all(...likeArgs, ...args, candidateCap) as DocRow[];
      }

      // Deduplicate by (conversation_id, seq) and defer expensive `buildSnippet` until after top-N slicing.
      const seenSeq = new Set<string>();
      const ranked: { row: DocRow; score: number }[] = [];
      for (const row of candidateRows) {
        if (!matchesAllTerms(row.plain_text.toLowerCase(), parsed.verifyTerms)) continue;
        const seqKey = `${row.conversation_id}:${row.seq}`;
        if (seenSeq.has(seqKey)) continue;
        seenSeq.add(seqKey);
        const weight = DOC_KIND_WEIGHT[row.doc_kind] ?? 1.0;
        // SQLite bm25 is negative (more negative = better); invert and scale by doc_kind weight + subtle recency boost.
        const relevance = (-row.bm25_score + 1) * weight + (row.conv_status === "archived" ? 0 : 0.35);
        ranked.push({ row, score: relevance });
      }

      if (scope === "conversation") {
        // In-conversation ⌘F keeps exact chronological descending order (newest match first) + total count.
        ranked.sort((a, b) => b.row.seq - a.row.seq);
        totalMessages = ranked.length;
      } else {
        ranked.sort((a, b) => b.score - a.score || b.row.timestamp_ms - a.row.timestamp_ms);
      }

      for (const { row } of ranked.slice(0, limit)) {
        const { snippet, highlights } = buildSnippet(row.plain_text, parsed.verifyTerms);
        const role: SearchMessageHit["role"] = row.doc_kind === "tool_meta" ? "tool" : row.doc_kind;
        messages.push({
          conversationId: row.conversation_id,
          conversationTitle: row.conv_title || row.conversation_id,
          conversationKind: row.conv_kind,
          ...(row.conv_project ? { project: row.conv_project } : {}),
          archived: row.conv_status === "archived",
          seq: row.seq,
          entryId: row.entry_id,
          role,
          timestampMs: row.timestamp_ms,
          snippet,
          highlights,
        });
      }
    }

    const progress = this.progress();
    return {
      query: rawQuery,
      tookMs: Math.max(0, Math.round((performance.now() - started) * 10) / 10),
      ...(progress ? { indexing: progress } : {}),
      conversations,
      entities,
      messages,
      ...(totalMessages !== undefined ? { totalMessages } : {}),
    };
  }
}
