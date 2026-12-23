// FTS5 helpers and schema setup for conversation-scoped message search (`conv_key`) and structured entity FTS indexing/querying.
import type { DatabaseSync } from "node:sqlite";
import type { LinkIconKind } from "./shared/link-icons.ts";

/** Collision-free single-token FTS5 conversation key (pure ASCII hex, never split by unicode61). */
export function convKeyOf(conversationId: string): string {
  return `c_${Buffer.from(conversationId, "utf8").toString("hex")}`;
}

/**
 * A `search_entities_fts` MATCH for the terms: each of 3+ characters as a trigram phrase, so it finds any substring
 * (`hub` in `github`) as the `LIKE` it stands for does. Shorter terms cannot be one (trigram): they are returned for
 * `LIKE`. `normalize` folds a term the way the indexed text was folded.
 */
export function buildEntityFtsMatch(
  terms: readonly string[],
  normalize: (term: string) => string,
): { readonly match: string | undefined; readonly short: readonly string[] } {
  const phrases: string[] = [];
  const short: string[] = [];
  for (const term of terms) {
    const folded = normalize(term);
    // A NUL would end the MATCH string early (a syntax error): such a term is left to `LIKE`.
    if ([...folded].length >= 3 && !folded.includes("\u0000")) phrases.push(`"${folded.replace(/"/g, '""')}"`);
    else short.push(term);
  }
  return { match: phrases.length > 0 ? phrases.join(" AND ") : undefined, short };
}

/** Creates `search_docs`, `search_fts` (with `conv_key` + `prefix`), `search_entities`, and `search_entities_fts`. */
export function initSearchSchema(
  db: DatabaseSync,
  indexRow: (rowId: number | bigint, key: string, title: string, subtitle: string, url: string | null, iconKind: string | null) => void,
): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS search_docs (
      doc_id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      entry_id TEXT NOT NULL,
      doc_kind TEXT NOT NULL,
      timestamp_ms INTEGER NOT NULL,
      plain_text TEXT NOT NULL,
      UNIQUE (conversation_id, seq, doc_kind)
    );
    CREATE INDEX IF NOT EXISTS idx_search_docs_conv_seq ON search_docs (conversation_id, seq);
    CREATE INDEX IF NOT EXISTS idx_search_docs_ts ON search_docs (timestamp_ms DESC);

    CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
      conv_key,
      tokens,
      content='',
      prefix='1 2 3',
      tokenize="unicode61 remove_diacritics 2 tokenchars '-_#'"
    );

    CREATE TABLE IF NOT EXISTS search_entities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      entry_id TEXT NOT NULL,
      timestamp_ms INTEGER NOT NULL,
      kind TEXT NOT NULL,
      key TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      subtitle TEXT NOT NULL DEFAULT '',
      url TEXT,
      icon_kind TEXT,
      meta_json TEXT,
      UNIQUE (conversation_id, seq, kind, key)
    );
    CREATE INDEX IF NOT EXISTS idx_search_entities_kind_ts ON search_entities (kind, timestamp_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_search_entities_ts ON search_entities (timestamp_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_search_entities_key ON search_entities (key);
    CREATE INDEX IF NOT EXISTS idx_search_entities_conv ON search_entities (conversation_id, seq);
    CREATE INDEX IF NOT EXISTS idx_search_entities_conv_ts ON search_entities (conversation_id, timestamp_ms DESC);

    CREATE VIRTUAL TABLE IF NOT EXISTS search_entities_fts USING fts5(tokens, tokenize='trigram');
  `);
  const ftsCount = (db.prepare("SELECT COUNT(*) AS n FROM search_entities_fts").get() as { n: number }).n;
  if (ftsCount > 0) return;
  db.exec("BEGIN");
  try {
    rebuildEntityFts(db, indexRow);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export const NON_TICKET_PREFIXES = new Set([
  "UTF",
  "SHA",
  "MD",
  "HTTP",
  "HTTPS",
  "TLS",
  "SSL",
  "ISO",
  "RFC",
  "ECMA",
  "ES",
  "CSS",
  "HTML",
  "SQL",
  "JSON",
  "XML",
  "YAML",
  "BASE",
  "UUID",
  "ASCII",
  "ANSI",
  "POSIX",
  "IEEE",
  "IOS",
  "IPADOS",
  "MACOS",
  "WATCHOS",
  "TVOS",
  "WIN",
  "ARM",
  "X86",
  "AMD",
  "V",
  "GPT",
  "CLAUDE",
  "GEMINI",
  "QWEN",
  "LLAMA",
  "DEEPSEEK",
  "NODE",
  "REACT",
  "VITE",
  "SWIFT",
  "NEXT",
  "NUXT",
  "H",
  "L",
  "P",
  "O",
  "E",
  "M",
  "K",
  "X",
  "S",
  "R",
  "T",
  "A",
  "B",
  "C",
  "D",
]);

export const ICON_KIND_ALIASES: Readonly<Partial<Record<LinkIconKind, readonly string[]>>> = {
  feishu: ["飞书", "feishu", "lark"],
  bilibili: ["b站", "哔哩哔哩", "bilibili"],
  github: ["github", "pr", "issue"],
  gitlab: ["gitlab", "mr"],
  jira: ["jira", "工单", "issue"],
  confluence: ["confluence", "wiki", "文档"],
  figma: ["figma", "设计"],
  notion: ["notion", "笔记"],
  linear: ["linear", "issue"],
  youtube: ["youtube", "视频"],
  slack: ["slack"],
  x: ["twitter", "推特"],
  pdf: ["pdf", "文档"],
  document: ["文档", "doc", "word"],
  spreadsheet: ["表格", "excel", "sheet", "csv"],
  slides: ["演示", "ppt", "slide"],
};

export function matchingIconKindsForTerm(term: string): string[] {
  if (!term) return [];
  if (term.length < 2 && !/[\p{Script=Han}]/u.test(term)) return [];
  const matched: string[] = [];
  for (const [iconKind, aliases] of Object.entries(ICON_KIND_ALIASES)) {
    if (aliases.some((alias) => alias.includes(term) || term.includes(alias))) matched.push(iconKind);
  }
  return matched;
}

/** Rebuilds `search_entities_fts` from all rows currently stored in `search_entities`. */
export function rebuildEntityFts(
  db: DatabaseSync,
  indexRow: (rowId: number | bigint, key: string, title: string, subtitle: string, url: string | null, iconKind: string | null) => void,
): void {
  const rows = db.prepare("SELECT id, key, title, subtitle, url, icon_kind FROM search_entities").all() as {
    id: number;
    key: string;
    title: string;
    subtitle: string;
    url: string | null;
    icon_kind: string | null;
  }[];
  if (rows.length === 0) return;
  for (const r of rows) indexRow(r.id, r.key, r.title, r.subtitle, r.url, r.icon_kind);
}
