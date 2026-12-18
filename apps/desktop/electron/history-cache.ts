// Local SQLite (WAL) conversation history cache for the Electron main process.
// Mirrors the iOS HistoryCacheStore Postbox-style contiguous (min_seq, max_seq) range algebra so upward scrolling
// serves previously seen pages in ~1ms while detecting uncached holes accurately.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { ProjectedEntry } from "../../../src/protocol.ts";
import type { CachedHistorySlice, LocalCacheSearchResult } from "../src/clientTypes.ts";
import { contiguousRuns, extractSearchIndexFields, type SeqRun, safeSlice } from "./history-search.ts";
import { PROTOCOL_VERSION } from "./transport.ts";

export { contiguousRuns };

export const DEFAULT_MAX_BYTES = 100 * 1024 * 1024;
/** Raise it when the tables or what `extractSearchIndexFields` writes change: every device's cache is then rebuilt from the server. */
const CACHE_SCHEMA_VERSION = 5;
const KEEP_ACTIVE_TAIL = 200;

/** SQLITE_CORRUPT (11) and SQLITE_NOTADB (26), including their extended codes. */
function isCorruption(error: unknown): boolean {
  const errcode = typeof error === "object" && error !== null && "errcode" in error ? error.errcode : undefined;
  const code = typeof errcode === "number" ? errcode & 0xff : undefined;
  return code === 11 || code === 26;
}

type SearchRole = LocalCacheSearchResult["messages"][number]["role"];
/** The methods that touch the file: each runs under `#guard`, so a damaged cache is rebuilt instead of failing. */
const GUARDED = ["bindDevice", "loadLatest", "loadOlder", "adoptEpoch", "save", "replaceEntries", "searchLocal", "clearAll"] as const;

export class HistoryCache {
  #dbPath: string;
  #maxBytes: number;
  #db: DatabaseSync | null = null;
  #stmts = new Map<string, StatementSync>();
  #touchedAt = new Map<string, number>();
  #cachedTotalBytes: number | null = null;
  #writesSincePrune = 0;
  #boundDeviceId: string | null = null;

  constructor(dbPath: string, options: { readonly maxBytes?: number } = {}) {
    this.#dbPath = dbPath;
    this.#maxBytes = typeof options.maxBytes === "number" && options.maxBytes > 0 ? options.maxBytes : DEFAULT_MAX_BYTES;
  }

  #open(): DatabaseSync {
    if (this.#db) return this.#db;
    if (this.#dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(this.#dbPath), { recursive: true, mode: 0o700 });
    }
    let db: DatabaseSync;
    try {
      db = this.#create();
    } catch (error) {
      if (!isCorruption(error) || this.#dbPath === ":memory:") throw error;
      this.#removeFiles();
      db = this.#create();
    }
    if (this.#dbPath !== ":memory:") {
      try {
        fs.chmodSync(this.#dbPath, 0o600);
      } catch {}
    }
    this.#db = db;
    this.#stmts = new Map();
    this.#touchedAt = new Map();
    this.#cachedTotalBytes = null;
    // A rebuilt file keeps the device binding, so pairing with another host later still wipes it.
    if (this.#boundDeviceId) this.#stmt(db, "INSERT OR REPLACE INTO meta (key, value) VALUES ('device_id', ?)").run(this.#boundDeviceId);
    return db;
  }

  #create(): DatabaseSync {
    let db = new DatabaseSync(this.#dbPath, { timeout: 5000 });
    try {
      // The cache only mirrors the server: one written by another version of this file is dropped, not converted.
      const version = Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0);
      const written = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'entries'").get();
      if (written && version !== CACHE_SCHEMA_VERSION && this.#dbPath !== ":memory:") {
        db.close();
        this.#removeFiles();
        db = new DatabaseSync(this.#dbPath, { timeout: 5000 });
      }
      this.#init(db);
    } catch (error) {
      try {
        db.close();
      } catch {}
      throw error;
    }
    return db;
  }

  #removeFiles(): void {
    for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(`${this.#dbPath}${suffix}`, { force: true });
  }

  /** The cache only mirrors the server: a damaged file is deleted and rebuilt instead of failing every call. */
  #guard<T>(run: () => T): T {
    try {
      return run();
    } catch (error) {
      if (!isCorruption(error) || this.#dbPath === ":memory:") throw error;
      this.close();
      this.#removeFiles();
      return run();
    }
  }

  static {
    const methods: Record<(typeof GUARDED)[number], (this: HistoryCache, ...args: never[]) => unknown> = HistoryCache.prototype;
    for (const name of GUARDED) {
      const method = methods[name];
      methods[name] = function (...args) {
        return this.#guard(() => method.apply(this, args));
      };
    }
  }

  #init(db: DatabaseSync): void {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS conversations (
        conversation_id TEXT PRIMARY KEY,
        epoch INTEGER NOT NULL,
        total INTEGER NOT NULL,
        media_rev INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS entries (
        conversation_id TEXT NOT NULL,
        epoch INTEGER NOT NULL,
        seq INTEGER NOT NULL,
        payload TEXT NOT NULL,
        byte_size INTEGER NOT NULL,
        search_role TEXT NOT NULL DEFAULT '',
        search_text TEXT NOT NULL DEFAULT '',
        search_ts INTEGER NOT NULL DEFAULT 0,
        entry_id TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (conversation_id, epoch, seq)
      );
      CREATE TABLE IF NOT EXISTS ranges (
        conversation_id TEXT NOT NULL,
        epoch INTEGER NOT NULL,
        min_seq INTEGER NOT NULL,
        max_seq INTEGER NOT NULL,
        PRIMARY KEY (conversation_id, epoch, min_seq)
      );
      CREATE INDEX IF NOT EXISTS idx_ranges_lookup ON ranges (conversation_id, epoch, max_seq);
      CREATE INDEX IF NOT EXISTS idx_entries_search ON entries (conversation_id, epoch, search_role, seq DESC);
      PRAGMA user_version = ${CACHE_SCHEMA_VERSION};
    `);
  }

  #stmt(db: DatabaseSync, sql: string): StatementSync {
    let stmt = this.#stmts.get(sql);
    if (!stmt) {
      stmt = db.prepare(sql);
      this.#stmts.set(sql, stmt);
    }
    return stmt;
  }

  #touchConversation(db: DatabaseSync, conversation: string): void {
    const now = Date.now();
    const prev = this.#touchedAt.get(conversation) ?? 0;
    if (now - prev < 60_000) return;
    this.#touchedAt.set(conversation, now);
    this.#stmt(db, "UPDATE conversations SET updated_at = ? WHERE conversation_id = ?").run(now, conversation);
  }

  /**
   * Associates the cache with one paired device and one generation of the server's history (stored as
   * `<device>/<generation>`); another device or generation wipes it. Without a generation (on connect, before the
   * server's welcome) only the device is compared.
   */
  bindDevice(deviceId: string, generation?: string): void {
    if (!deviceId || typeof deviceId !== "string") return;
    const key = generation === undefined ? undefined : `${deviceId}/${generation}`;
    if (this.#boundDeviceId === (key ?? deviceId)) return;
    const db = this.#open();
    const stored = this.#stmt(db, "SELECT value FROM meta WHERE key = 'device_id'").get()?.value;
    const sameDevice = typeof stored === "string" && stored.split("/")[0] === deviceId;
    const protocolMismatch = typeof stored === "string" && /\/p(\d+)$/.test(stored) && !stored.endsWith(`/p${PROTOCOL_VERSION}`);
    if (stored && (key ? stored !== key : !sameDevice || protocolMismatch)) this.clearAll();
    if (key || !sameDevice || protocolMismatch) this.#stmt(db, "INSERT OR REPLACE INTO meta (key, value) VALUES ('device_id', ?)").run(key ?? deviceId);
    this.#boundDeviceId = key ?? deviceId;
  }

  /** Loads the newest contiguous cached slice of a conversation for instant cold-start rendering. */
  loadLatest(conversation: string, limit = 100): CachedHistorySlice | undefined {
    if (!conversation || limit <= 0) return undefined;
    const db = this.#open();
    const meta = this.#stmt(db, "SELECT epoch, total, media_rev FROM conversations WHERE conversation_id = ?").get(conversation);
    if (!meta) return undefined;
    const epoch = Number(meta.epoch);
    const topRange = this.#stmt(db, "SELECT min_seq, max_seq FROM ranges WHERE conversation_id = ? AND epoch = ? ORDER BY max_seq DESC LIMIT 1").get(
      conversation,
      epoch,
    );
    if (!topRange) return undefined;
    const topMax = Number(topRange.max_seq);
    const entries = this.#fetchEntries(db, conversation, epoch, Number(topRange.min_seq), topMax + 1, limit);
    const first = entries[0];
    const last = entries.at(-1);
    if (!first || !last) return undefined;
    if (last.seq !== topMax || last.seq - first.seq + 1 !== entries.length) return undefined;
    this.#touchConversation(db, conversation);
    return {
      epoch,
      total: Math.max(Number(meta.total), topMax),
      mediaRev: Number(meta.media_rev ?? 0),
      entries,
    };
  }

  /**
   * Loads up to `limit` contiguous cached entries immediately preceding `beforeSeq`.
   * Returns `undefined` when `beforeSeq - 1` falls inside an uncached hole so the caller fetches from the server.
   */
  loadOlder(conversation: string, epoch: number, beforeSeq: number, limit = 160): ProjectedEntry[] | undefined {
    if (!conversation || typeof epoch !== "number" || beforeSeq <= 1 || limit <= 0) return undefined;
    const db = this.#open();
    const targetSeq = beforeSeq - 1;
    const covering = this.#stmt(
      db,
      "SELECT min_seq, max_seq FROM ranges WHERE conversation_id = ? AND epoch = ? AND min_seq <= ? AND max_seq >= ? LIMIT 1",
    ).get(conversation, epoch, targetSeq, targetSeq);
    if (!covering) return undefined;
    const entries = this.#fetchEntries(db, conversation, epoch, Number(covering.min_seq), beforeSeq, limit);
    const first = entries[0];
    const last = entries.at(-1);
    if (!first || !last) return undefined;
    if (last.seq !== targetSeq || last.seq - first.seq + 1 !== entries.length) return undefined;
    this.#touchConversation(db, conversation);
    return entries;
  }

  /**
   * Keeps what is cached under `epoch`, for a delta snapshot of that epoch: the host matched the last cached entry, and
   * an entry's seq stays the same entry across epochs, so a new Pi process (or server) does not make them stale.
   */
  adoptEpoch(conversation: string, epoch: number, mediaRev?: number): void {
    if (!conversation || typeof epoch !== "number") return;
    const db = this.#open();
    const existing = this.#stmt(db, "SELECT epoch, media_rev FROM conversations WHERE conversation_id = ?").get(conversation);
    if (!existing) return;
    const sameEpoch = Number(existing.epoch) === epoch;
    const nextMediaRev = typeof mediaRev === "number" ? Math.max(Number(existing.media_rev ?? 0), mediaRev) : Number(existing.media_rev ?? 0);
    if (sameEpoch && nextMediaRev === Number(existing.media_rev ?? 0)) return;
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!sameEpoch) {
        for (const table of ["entries", "ranges", "conversations"]) {
          this.#stmt(db, `UPDATE ${table} SET epoch = ? WHERE conversation_id = ?`).run(epoch, conversation);
        }
      }
      if (nextMediaRev !== Number(existing.media_rev ?? 0)) {
        this.#stmt(db, "UPDATE conversations SET media_rev = ?, updated_at = ? WHERE conversation_id = ?").run(nextMediaRev, Date.now(), conversation);
      }
      db.exec("COMMIT");
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {}
      throw error;
    }
  }

  /** Persists entries and merges their contiguous seq runs; an epoch or full-snapshot mediaRev change wipes stale rows atomically. */
  save(
    conversation: string,
    epoch: number,
    entries: readonly ProjectedEntry[],
    total?: number,
    mediaRev?: number,
    options: { readonly isDelta?: boolean } | undefined = undefined,
  ): void {
    if (!conversation || typeof epoch !== "number" || !Array.isArray(entries) || entries.length === 0) return;
    const sorted = [...entries].filter((e) => e && typeof e.seq === "number").sort((a, b) => a.seq - b.seq);
    const newest = sorted.at(-1);
    if (!newest) return;

    const db = this.#open();
    const existing = this.#stmt(db, "SELECT epoch, total, media_rev FROM conversations WHERE conversation_id = ?").get(conversation);
    const sameEpoch = Boolean(existing && Number(existing.epoch) === epoch);
    const prevMediaRev = sameEpoch ? Number(existing?.media_rev ?? 0) : 0;
    const isDelta = options?.isDelta === true;
    // A non-delta full snapshot whose mediaRev differs means background scans rewrote entries while offline: invalidate cached rows.
    const mediaRevInvalidated = sameEpoch && !isDelta && typeof mediaRev === "number" && mediaRev !== prevMediaRev;
    const shouldInvalidate = Boolean(existing && (!sameEpoch || mediaRevInvalidated));

    // Entries for `(conversation, epoch, seq)` are immutable on append: skip re-stringifying/rewriting seqs already covered by ranges.
    let toWrite = sorted;
    if (sameEpoch && !mediaRevInvalidated) {
      const ranges = this.#stmt(db, "SELECT min_seq, max_seq FROM ranges WHERE conversation_id = ? AND epoch = ? ORDER BY min_seq ASC").all(
        conversation,
        epoch,
      );
      if (ranges.length > 0) {
        toWrite = sorted.filter((item) => {
          for (const r of ranges) {
            if (item.seq >= Number(r.min_seq) && item.seq <= Number(r.max_seq)) return false;
          }
          return true;
        });
      }
    }

    const maxSeq = newest.seq;
    const knownTotal = typeof total === "number" ? Math.max(total, maxSeq) : sameEpoch ? Math.max(Number(existing?.total), maxSeq) : maxSeq;
    const nextMediaRev = typeof mediaRev === "number" ? (mediaRevInvalidated ? mediaRev : Math.max(prevMediaRev, mediaRev)) : prevMediaRev;
    if (toWrite.length === 0) {
      if (sameEpoch && (knownTotal > Number(existing?.total) || nextMediaRev > prevMediaRev)) {
        this.#stmt(db, "UPDATE conversations SET total = ?, media_rev = ?, updated_at = ? WHERE conversation_id = ?").run(
          knownTotal,
          nextMediaRev,
          Date.now(),
          conversation,
        );
        this.#touchedAt.set(conversation, Date.now());
      }
      return;
    }

    const encoded: { seq: number; payload: string; byteSize: number; searchRole: string; searchText: string; searchTs: number; entryId: string }[] = [];
    let batchBytes = 0;
    for (const item of toWrite) {
      const payload = JSON.stringify(item);
      const byteSize = Buffer.byteLength(payload, "utf8");
      batchBytes += byteSize;
      const idx = extractSearchIndexFields(item, item.seq);
      encoded.push({ seq: item.seq, payload, byteSize, ...idx });
    }

    db.exec("BEGIN IMMEDIATE");
    try {
      if (shouldInvalidate) {
        this.#deleteConversationRows(db, conversation);
        this.#cachedTotalBytes = null;
      }

      const upsertEntry = this.#stmt(
        db,
        "INSERT OR REPLACE INTO entries (conversation_id, epoch, seq, payload, byte_size, search_role, search_text, search_ts, entry_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const row of encoded) {
        upsertEntry.run(conversation, epoch, row.seq, row.payload, row.byteSize, row.searchRole, row.searchText, row.searchTs, row.entryId);
      }

      for (const run of contiguousRuns(encoded.map((r) => r.seq))) {
        this.#mergeRange(db, conversation, epoch, run.minSeq, run.maxSeq);
      }

      const now = Date.now();
      this.#stmt(db, "INSERT OR REPLACE INTO conversations (conversation_id, epoch, total, media_rev, updated_at) VALUES (?, ?, ?, ?, ?)").run(
        conversation,
        epoch,
        knownTotal,
        nextMediaRev,
        now,
      );
      this.#touchedAt.set(conversation, now);
      db.exec("COMMIT");
      if (this.#cachedTotalBytes !== null) this.#cachedTotalBytes += batchBytes;
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {}
      throw error;
    }

    this.#writesSincePrune += 1;
    if (this.#writesSincePrune >= 20 || batchBytes >= 256 * 1024) {
      this.#writesSincePrune = 0;
      this.#pruneIfOverBudget(db, conversation);
    }
  }

  /**
   * In-place replacement for already-cached entries (used for `entry_updated` after deferred file archiving).
   * Strictly updates existing rows only and never inserts out-of-range holes.
   */
  replaceEntries(conversation: string, epoch: number, entries: readonly ProjectedEntry[], mediaRev?: number): void {
    if (!conversation || typeof epoch !== "number" || !Array.isArray(entries) || entries.length === 0) return;
    const valid = entries.filter((e) => e && typeof e.seq === "number");
    if (valid.length === 0) return;
    const db = this.#open();
    const existing = this.#stmt(db, "SELECT epoch, media_rev FROM conversations WHERE conversation_id = ?").get(conversation);
    if (!existing || Number(existing.epoch) !== epoch) return;

    const selectRow = this.#stmt(db, "SELECT byte_size FROM entries WHERE conversation_id = ? AND epoch = ? AND seq = ?");
    const updateRow = this.#stmt(
      db,
      "UPDATE entries SET payload = ?, byte_size = ?, search_role = ?, search_text = ?, search_ts = ?, entry_id = ? WHERE conversation_id = ? AND epoch = ? AND seq = ?",
    );
    let deltaBytes = 0;
    let updatedCount = 0;
    const prevMediaRev = Number(existing.media_rev ?? 0);
    const nextMediaRev = typeof mediaRev === "number" ? Math.max(prevMediaRev, mediaRev) : prevMediaRev;

    db.exec("BEGIN IMMEDIATE");
    try {
      for (const item of valid) {
        const cur = selectRow.get(conversation, epoch, item.seq);
        if (!cur) continue;
        const payload = JSON.stringify(item);
        const byteSize = Buffer.byteLength(payload, "utf8");
        const idx = extractSearchIndexFields(item, item.seq);
        updateRow.run(payload, byteSize, idx.searchRole, idx.searchText, idx.searchTs, idx.entryId, conversation, epoch, item.seq);
        deltaBytes += byteSize - Number(cur.byte_size ?? 0);
        updatedCount += 1;
      }
      if (nextMediaRev > prevMediaRev || updatedCount > 0) {
        const now = Date.now();
        this.#stmt(db, "UPDATE conversations SET media_rev = ?, updated_at = ? WHERE conversation_id = ?").run(nextMediaRev, now, conversation);
        this.#touchedAt.set(conversation, now);
      }
      db.exec("COMMIT");
      if (this.#cachedTotalBytes !== null) this.#cachedTotalBytes = Math.max(0, this.#cachedTotalBytes + deltaBytes);
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {}
      throw error;
    }

    if (deltaBytes > 0) {
      this.#writesSincePrune += 1;
      if (this.#writesSincePrune >= 20 || deltaBytes >= 256 * 1024) {
        this.#writesSincePrune = 0;
        this.#pruneIfOverBudget(db, conversation);
      }
    }
  }

  cachedRanges(conversation: string, epoch: number): SeqRun[] {
    const db = this.#open();
    return db
      .prepare("SELECT min_seq, max_seq FROM ranges WHERE conversation_id = ? AND epoch = ? ORDER BY min_seq ASC")
      .all(conversation, epoch)
      .map((r) => ({ minSeq: Number(r.min_seq), maxSeq: Number(r.max_seq) }));
  }

  /** Local offline substring search across cached entries (falls back seamlessly when server is unreachable). */
  searchLocal(rawQuery: unknown, options: { readonly conversationId?: string; readonly limit?: number } = {}): LocalCacheSearchResult {
    const started = performance.now();
    const query = String(rawQuery ?? "")
      .trim()
      .slice(0, 120);
    if (!query) return { query: "", tookMs: 0, messages: [] };
    const limit = typeof options.limit === "number" && Number.isFinite(options.limit) ? Math.max(1, Math.min(200, Math.floor(options.limit))) : 25;
    const conversationId = typeof options.conversationId === "string" && options.conversationId ? options.conversationId : undefined;
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    if (terms.length === 0) return { query, tookMs: 0, messages: [] };

    const escapeLike = (s: string) => s.replace(/[\\%_]/g, "\\$&");
    const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    // Pick the longest query term to prune candidates directly against the pre-flattened plain-text column.
    const primary = [...terms].sort((a, b) => b.length - a.length)[0] ?? "";
    const likePattern = `%${escapeLike(primary)}%`;

    const db = this.#open();
    const rows = conversationId
      ? this.#stmt(
          db,
          `SELECT e.conversation_id, e.seq, e.search_role, e.search_text, e.search_ts, e.entry_id
           FROM entries e
           JOIN conversations c ON c.conversation_id = e.conversation_id AND c.epoch = e.epoch
           WHERE e.conversation_id = ? AND e.search_role != '' AND LOWER(e.search_text) LIKE ? ESCAPE '\\'
           ORDER BY e.seq DESC
           LIMIT 1000`,
        ).all(conversationId, likePattern)
      : this.#stmt(
          db,
          `SELECT e.conversation_id, e.seq, e.search_role, e.search_text, e.search_ts, e.entry_id
           FROM entries e
           JOIN conversations c ON c.conversation_id = e.conversation_id AND c.epoch = e.epoch
           WHERE e.search_role != '' AND LOWER(e.search_text) LIKE ? ESCAPE '\\'
           ORDER BY c.updated_at DESC, e.seq DESC
           LIMIT 1000`,
        ).all(likePattern);

    const termRegexes = [...new Set(terms)].sort((a, b) => b.length - a.length).map((t) => new RegExp(escapeRegExp(t), "gi"));
    const messages: LocalCacheSearchResult["messages"][number][] = [];
    for (const row of rows) {
      const flat = String(row.search_text ?? "");
      if (!flat) continue;
      const lower = flat.toLowerCase();
      if (!terms.every((t) => lower.includes(t))) continue;

      let firstHit = -1;
      for (const re of termRegexes) {
        re.lastIndex = 0;
        const m = re.exec(flat);
        if (m && (firstHit === -1 || m.index < firstHit)) firstHit = m.index;
      }
      const maxLen = 148;
      let start = 0;
      let end = Math.min(flat.length, maxLen);
      if (firstHit > 42 && flat.length > maxLen) {
        start = Math.max(0, firstHit - 42);
        end = Math.min(flat.length, start + maxLen);
        if (end - start < maxLen) start = Math.max(0, end - maxLen);
      }
      const snippet = `${start > 0 ? "…" : ""}${safeSlice(flat, start, end)}${end < flat.length ? "…" : ""}`;
      const spans: [number, number][] = [];
      for (const re of termRegexes) {
        re.lastIndex = 0;
        let m = re.exec(snippet);
        while (m !== null) {
          if (m[0].length === 0) break;
          spans.push([m.index, m.index + m[0].length]);
          m = re.exec(snippet);
        }
      }
      spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
      const highlights: [number, number][] = [];
      for (const span of spans) {
        const prev = highlights[highlights.length - 1];
        if (prev && span[0] <= prev[1]) {
          if (span[1] > prev[1]) prev[1] = span[1];
        } else {
          highlights.push(span);
        }
      }
      const ts = Number(row.search_ts);
      messages.push({
        conversationId: String(row.conversation_id),
        seq: Number(row.seq),
        entryId: String(row.entry_id || row.seq),
        // Written by `save` from `extractSearchIndexFields`, and the query leaves out rows without a role.
        role: row.search_role as SearchRole,
        timestampMs: ts > 0 ? ts : Date.now(),
        snippet,
        highlights,
      });
    }

    const totalMessages = conversationId ? messages.length : undefined;
    return {
      query,
      tookMs: Math.max(0, Math.round((performance.now() - started) * 10) / 10),
      messages: messages.slice(0, limit),
      ...(totalMessages !== undefined ? { totalMessages } : {}),
    };
  }

  totalCachedBytes(): number {
    const db = this.#open();
    return this.#queryTotalBytes(db);
  }

  clearAll(): void {
    const db = this.#open();
    db.exec("BEGIN IMMEDIATE; DELETE FROM entries; DELETE FROM ranges; DELETE FROM conversations; DELETE FROM meta; COMMIT;");
    this.#boundDeviceId = null;
    this.#cachedTotalBytes = 0;
    this.#touchedAt.clear();
    try {
      db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } catch {}
  }

  close(): void {
    if (!this.#db) return;
    try {
      this.#db.close();
    } catch {}
    this.#db = null;
    this.#stmts.clear();
    this.#cachedTotalBytes = null;
    this.#touchedAt.clear();
  }

  #fetchEntries(db: DatabaseSync, conversation: string, epoch: number, minSeq: number, upperExclusiveSeq: number, limit: number): ProjectedEntry[] {
    const rows = db
      .prepare("SELECT payload FROM entries WHERE conversation_id = ? AND epoch = ? AND seq >= ? AND seq < ? ORDER BY seq DESC LIMIT ?")
      .all(conversation, epoch, minSeq, upperExclusiveSeq, limit);
    const out: ProjectedEntry[] = [];
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      try {
        // A payload is a `ProjectedEntry` as `save` stringified it.
        out.push(JSON.parse(String(rows[i]?.payload)) as ProjectedEntry);
      } catch {}
    }
    return out;
  }

  #mergeRange(db: DatabaseSync, conversation: string, epoch: number, minSeq: number, maxSeq: number): void {
    const overlapping = db
      .prepare("SELECT min_seq, max_seq FROM ranges WHERE conversation_id = ? AND epoch = ? AND max_seq >= ? AND min_seq <= ?")
      .all(conversation, epoch, minSeq - 1, maxSeq + 1);

    let mergedMin = minSeq;
    let mergedMax = maxSeq;
    const delStmt = db.prepare("DELETE FROM ranges WHERE conversation_id = ? AND epoch = ? AND min_seq = ?");
    for (const row of overlapping) {
      const existingMin = Number(row.min_seq);
      const existingMax = Number(row.max_seq);
      mergedMin = Math.min(mergedMin, existingMin);
      mergedMax = Math.max(mergedMax, existingMax);
      delStmt.run(conversation, epoch, existingMin);
    }
    db.prepare("INSERT OR REPLACE INTO ranges (conversation_id, epoch, min_seq, max_seq) VALUES (?, ?, ?, ?)").run(conversation, epoch, mergedMin, mergedMax);
  }

  #deleteConversationRows(db: DatabaseSync, conversation: string): void {
    db.prepare("DELETE FROM entries WHERE conversation_id = ?").run(conversation);
    db.prepare("DELETE FROM ranges WHERE conversation_id = ?").run(conversation);
  }

  #queryTotalBytes(db: DatabaseSync): number {
    if (this.#cachedTotalBytes !== null) return this.#cachedTotalBytes;
    const row = this.#stmt(db, "SELECT COALESCE(SUM(byte_size), 0) AS total FROM entries").get();
    this.#cachedTotalBytes = Number(row?.total ?? 0);
    return this.#cachedTotalBytes;
  }

  #pruneIfOverBudget(db: DatabaseSync, activeConversation: string): void {
    let total = this.#queryTotalBytes(db);
    if (total <= this.#maxBytes) return;
    const target = Math.floor(this.#maxBytes * 0.8);

    const others = this.#stmt(db, "SELECT conversation_id FROM conversations WHERE conversation_id != ? ORDER BY updated_at ASC").all(activeConversation);
    for (const row of others) {
      if (total <= target) break;
      const other = String(row.conversation_id);
      // Subtract what this conversation held: summing the whole table again after every delete stalls the main process.
      const freed = Number(this.#stmt(db, "SELECT COALESCE(SUM(byte_size), 0) AS total FROM entries WHERE conversation_id = ?").get(other)?.total ?? 0);
      db.exec("BEGIN IMMEDIATE");
      try {
        this.#deleteConversationRows(db, other);
        this.#stmt(db, "DELETE FROM conversations WHERE conversation_id = ?").run(other);
        db.exec("COMMIT");
      } catch {
        try {
          db.exec("ROLLBACK");
        } catch {}
        return;
      }
      total -= freed;
      this.#cachedTotalBytes = total;
    }

    if (total <= target) return;
    const meta = db.prepare("SELECT epoch FROM conversations WHERE conversation_id = ?").get(activeConversation);
    if (!meta) return;
    const epoch = Number(meta.epoch);
    const ranges = this.cachedRanges(activeConversation, epoch);

    for (let i = 0; i < ranges.length - 1 && total > target; i += 1) {
      const r = ranges[i];
      if (!r) break;
      const freed = Number(
        this.#stmt(db, "SELECT COALESCE(SUM(byte_size), 0) AS total FROM entries WHERE conversation_id = ? AND epoch = ? AND seq >= ? AND seq <= ?").get(
          activeConversation,
          epoch,
          r.minSeq,
          r.maxSeq,
        )?.total ?? 0,
      );
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("DELETE FROM entries WHERE conversation_id = ? AND epoch = ? AND seq >= ? AND seq <= ?").run(activeConversation, epoch, r.minSeq, r.maxSeq);
        db.prepare("DELETE FROM ranges WHERE conversation_id = ? AND epoch = ? AND min_seq = ?").run(activeConversation, epoch, r.minSeq);
        db.exec("COMMIT");
      } catch {
        try {
          db.exec("ROLLBACK");
        } catch {}
        return;
      }
      total -= freed;
      this.#cachedTotalBytes = total;
    }

    const newest = ranges.at(-1);
    if (total <= target || !newest) return;
    const maxTrimEnd = newest.maxSeq - KEEP_ACTIVE_TAIL;
    if (maxTrimEnd < newest.minSeq) return;

    const scanRows = db
      .prepare("SELECT seq, byte_size FROM entries WHERE conversation_id = ? AND epoch = ? AND seq >= ? AND seq <= ? ORDER BY seq ASC")
      .all(activeConversation, epoch, newest.minSeq, maxTrimEnd);
    let bytesToFree = total - target;
    let trimThroughSeq: number | null = null;
    for (const row of scanRows) {
      if (bytesToFree <= 0) break;
      trimThroughSeq = Number(row.seq);
      bytesToFree -= Number(row.byte_size);
    }
    if (trimThroughSeq === null) return;

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM entries WHERE conversation_id = ? AND epoch = ? AND seq >= ? AND seq <= ?").run(
        activeConversation,
        epoch,
        newest.minSeq,
        trimThroughSeq,
      );
      db.prepare("DELETE FROM ranges WHERE conversation_id = ? AND epoch = ? AND min_seq = ?").run(activeConversation, epoch, newest.minSeq);
      if (trimThroughSeq + 1 <= newest.maxSeq) {
        db.prepare("INSERT OR REPLACE INTO ranges (conversation_id, epoch, min_seq, max_seq) VALUES (?, ?, ?, ?)").run(
          activeConversation,
          epoch,
          trimThroughSeq + 1,
          newest.maxSeq,
        );
      }
      db.exec("COMMIT");
      this.#cachedTotalBytes = null;
    } catch {
      try {
        db.exec("ROLLBACK");
      } catch {}
    }
  }
}
