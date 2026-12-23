// Cloud composer draft SQLite storage helpers (14-day TTL, latest 50, LWW timestamp guard with deletion tombstones).
// A draft is its text, what it replies to, and the uploaded FileObjects already in `~/.gooko/files/`, kept in sync with `file_refs ('__draft__')`.
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { syncDraftFileRefs } from "./files/store.ts";
import { FILE_ID_RE } from "./files/types.ts";
import type { DraftRecord, FileObject, MessageQuote } from "./protocol.ts";
import { parseQuote } from "./shared/message-quote.ts";

const DRAFT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_DRAFT_CHARS = 64 * 1024;
const DRAFT_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

interface DraftStatements {
  readonly expiredIds: StatementSync;
  readonly prune: StatementSync;
  readonly list: StatementSync;
  readonly get: StatementSync;
  readonly upsert: StatementSync;
  lastPrunedAt: number;
}

const stmtCache = new WeakMap<DatabaseSync, DraftStatements>();

function stmts(db: DatabaseSync): DraftStatements {
  let cached = stmtCache.get(db);
  if (!cached) {
    cached = {
      expiredIds: db.prepare("SELECT conversation_id FROM drafts WHERE updated_at < ?"),
      prune: db.prepare("DELETE FROM drafts WHERE updated_at < ?"),
      list: db.prepare(
        "SELECT conversation_id, text, attachments, quote, updated_at FROM drafts WHERE (text != '' OR attachments IS NOT NULL OR quote IS NOT NULL) AND updated_at >= ? ORDER BY updated_at DESC",
      ),
      get: db.prepare("SELECT text, attachments, quote, updated_at FROM drafts WHERE conversation_id = ?"),
      upsert: db.prepare(
        "INSERT INTO drafts (conversation_id, text, attachments, quote, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(conversation_id) DO UPDATE SET text = excluded.text, attachments = excluded.attachments, quote = excluded.quote, updated_at = excluded.updated_at",
      ),
      lastPrunedAt: 0,
    };
    stmtCache.set(db, cached);
  }
  return cached;
}

export function initDraftsTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS drafts (
      conversation_id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      attachments TEXT,
      quote TEXT
    );
  `);
}

function parseFilesColumn(raw: string | null | undefined): FileObject[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return undefined;
    const out: FileObject[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const o = item as Record<string, unknown>;
      if (typeof o.id !== "string" || !FILE_ID_RE.test(o.id) || typeof o.name !== "string" || typeof o.mediaType !== "string" || typeof o.size !== "number") {
        continue;
      }
      out.push({
        id: o.id,
        name: o.name,
        mediaType: o.mediaType,
        size: o.size,
        ...(typeof o.width === "number" && typeof o.height === "number" ? { width: o.width, height: o.height } : {}),
        ...(typeof o.durationMs === "number" ? { durationMs: o.durationMs } : {}),
        ...(Array.isArray(o.frames) ? { frames: o.frames.filter((n): n is number => typeof n === "number" && Number.isFinite(n)) } : {}),
      });
    }
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

function parseQuoteColumn(raw: string | null | undefined): MessageQuote | undefined {
  if (!raw) return undefined;
  try {
    return parseQuote(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

/** The 50 newest drafts; with `keep`, the newest 50 of those it keeps (one person's: another's many never crowd them out). */
export function listDraftRecords(db: DatabaseSync, now = Date.now(), keep?: (conversationId: string) => boolean): Record<string, DraftRecord> {
  const s = stmts(db);
  const cutoff = now - DRAFT_TTL_MS;
  if (now - s.lastPrunedAt >= DRAFT_PRUNE_INTERVAL_MS || now < s.lastPrunedAt) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const expired = s.expiredIds.all(cutoff) as { conversation_id: string }[];
      for (const row of expired) syncDraftFileRefs(db, row.conversation_id, [], now);
      if (expired.length > 0) s.prune.run(cutoff);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    s.lastPrunedAt = now;
  }
  const rows = s.list.all(cutoff) as {
    conversation_id: string;
    text: string;
    attachments: string | null;
    quote: string | null;
    updated_at: number;
  }[];
  const out: Record<string, DraftRecord> = {};
  let count = 0;
  for (const r of rows) {
    if (keep && !keep(r.conversation_id)) continue;
    if (++count > 50) break;
    const files = parseFilesColumn(r.attachments);
    const quote = parseQuoteColumn(r.quote);
    out[r.conversation_id] = { text: r.text, updatedAt: r.updated_at, ...(files ? { files } : {}), ...(quote ? { quote } : {}) };
  }
  return out;
}

/** The files a draft holds, or how to work them out once the write is sure to happen. */
export type DraftFiles = readonly FileObject[] | (() => readonly FileObject[]);

export interface SavedDraft {
  readonly applied: boolean;
  readonly text: string;
  readonly updatedAt: number;
  readonly files?: readonly FileObject[];
  readonly quote?: MessageQuote;
}

/**
 * `files` left out: the draft keeps the ones it has. `quote` left out: it replies to nothing (any more). Synchronizes `file_refs ('__draft__')` in the same transaction.
 * Accepts a lazy `() => readonly FileObject[]` resolver so LWW rejection runs before rejecting GC'd staged `fileId`s.
 */
export function setDraftRecord(
  db: DatabaseSync,
  conversationId: string,
  text: string,
  updatedAt = Date.now(),
  files?: DraftFiles,
  quote?: MessageQuote,
): SavedDraft {
  const s = stmts(db);
  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = s.get.get(conversationId) as { text: string; attachments: string | null; quote: string | null; updated_at: number } | undefined;
    if (existing && existing.updated_at > updatedAt) {
      db.exec("COMMIT");
      const kept = parseFilesColumn(existing.attachments);
      const keptQuote = parseQuoteColumn(existing.quote);
      return {
        applied: false,
        text: existing.text,
        updatedAt: existing.updated_at,
        ...(kept ? { files: kept } : {}),
        ...(keptQuote ? { quote: keptQuote } : {}),
      };
    }
    const clamped = text.slice(0, MAX_DRAFT_CHARS);
    // Store an empty tombstone row on clear so older dirty drafts from offline devices cannot resurrect cleared text.
    const storedText = clamped.trim() ? clamped : "";
    const resolved = typeof files === "function" ? files() : files;
    const stored = resolved === undefined ? parseFilesColumn(existing?.attachments) : resolved.length > 0 ? resolved : undefined;
    s.upsert.run(conversationId, storedText, stored ? JSON.stringify(stored) : null, quote ? JSON.stringify(quote) : null, updatedAt);
    syncDraftFileRefs(db, conversationId, stored ?? [], updatedAt);
    db.exec("COMMIT");
    return { applied: true, text: storedText, updatedAt, ...(stored ? { files: stored } : {}), ...(quote ? { quote } : {}) };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function deleteDraftRecord(db: DatabaseSync, conversationId: string, updatedAt = Date.now()): number {
  const s = stmts(db);
  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = s.get.get(conversationId) as { text: string; updated_at: number } | undefined;
    const ts = existing && existing.updated_at >= updatedAt ? existing.updated_at + 1 : updatedAt;
    s.upsert.run(conversationId, "", null, null, ts);
    syncDraftFileRefs(db, conversationId, [], ts);
    db.exec("COMMIT");
    return ts;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
