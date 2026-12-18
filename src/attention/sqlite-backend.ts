// SQLite backend for `AttentionStore` (schema v9 `attention` table).
import type { DatabaseSync } from "node:sqlite";
import type { AttentionKind, AttentionResolution } from "../protocol.ts";
import type { AttentionBackend, StoredAttentionRecord } from "./backend.ts";

export const ATTENTION_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS attention (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    kind            TEXT NOT NULL,
    payload         TEXT NOT NULL,
    run_id          TEXT,
    held_for        TEXT,
    created_at      INTEGER NOT NULL,
    expires_at      INTEGER,
    resolved_at     INTEGER,
    resolution      TEXT,
    resolved_by     TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_attention_conv_open ON attention (conversation_id, created_at) WHERE resolved_at IS NULL;
`;

export function initAttentionTable(db: DatabaseSync): void {
  db.exec(ATTENTION_TABLE_SQL);
}

function fromSql(r: Record<string, unknown>): StoredAttentionRecord {
  return {
    id: String(r.id),
    conversationId: String(r.conversation_id),
    kind: r.kind as AttentionKind,
    payloadJson: String(r.payload),
    runId: typeof r.run_id === "string" ? r.run_id : null,
    heldForJson: typeof r.held_for === "string" ? r.held_for : null,
    createdAt: Number(r.created_at),
    expiresAt: typeof r.expires_at === "number" ? r.expires_at : null,
    resolvedAt: typeof r.resolved_at === "number" ? r.resolved_at : null,
    resolution: typeof r.resolution === "string" ? (r.resolution as AttentionResolution) : null,
    resolvedBy: typeof r.resolved_by === "string" ? r.resolved_by : null,
  };
}

export class SqliteAttentionBackend implements AttentionBackend {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  get(id: string): StoredAttentionRecord | undefined {
    const row = this.#db.prepare("SELECT * FROM attention WHERE id = ?").get(id);
    return row ? fromSql(row) : undefined;
  }

  selectOpen(conversationId: string): StoredAttentionRecord[] {
    const rows = this.#db.prepare("SELECT * FROM attention WHERE conversation_id = ? AND resolved_at IS NULL ORDER BY created_at").all(conversationId);
    return rows.map(fromSql);
  }

  selectAllOpenUpdates(): StoredAttentionRecord[] {
    const rows = this.#db.prepare("SELECT * FROM attention WHERE kind = 'update' AND resolved_at IS NULL ORDER BY created_at").all();
    return rows.map(fromSql);
  }

  selectDueExpired(now: number): StoredAttentionRecord[] {
    const rows = this.#db
      .prepare("SELECT * FROM attention WHERE resolved_at IS NULL AND expires_at IS NOT NULL AND expires_at <= ? ORDER BY created_at")
      .all(now);
    return rows.map(fromSql);
  }

  hasOpen(conversationId: string): boolean {
    return Boolean(this.#db.prepare("SELECT 1 FROM attention WHERE conversation_id = ? AND resolved_at IS NULL LIMIT 1").get(conversationId));
  }

  openKinds(conversationId: string): AttentionKind[] {
    const rows = this.#db.prepare("SELECT DISTINCT kind FROM attention WHERE conversation_id = ? AND resolved_at IS NULL").all(conversationId) as {
      kind: AttentionKind;
    }[];
    const present = new Set(rows.map((r) => r.kind));
    return (["question", "update", "secret"] as const).filter((k) => present.has(k));
  }

  earliestOpenExpiry(): number | null {
    const row = this.#db.prepare("SELECT MIN(expires_at) AS next_at FROM attention WHERE resolved_at IS NULL AND expires_at IS NOT NULL").get() as
      | { next_at: number | null }
      | undefined;
    return row?.next_at ?? null;
  }

  insert(record: StoredAttentionRecord): void {
    this.#db
      .prepare(
        "INSERT INTO attention (id, conversation_id, kind, payload, run_id, held_for, created_at, expires_at, resolved_at, resolution, resolved_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        record.id,
        record.conversationId,
        record.kind,
        record.payloadJson,
        record.runId,
        record.heldForJson,
        record.createdAt,
        record.expiresAt,
        record.resolvedAt,
        record.resolution,
        record.resolvedBy,
      );
  }

  markResolved(id: string, resolution: AttentionResolution, by: string, now: number): boolean {
    const res = this.#db
      .prepare("UPDATE attention SET resolved_at = ?, resolution = ?, resolved_by = ? WHERE id = ? AND resolved_at IS NULL")
      .run(now, resolution, by, id);
    return res.changes > 0;
  }

  updateHeldFor(id: string, heldForJson: string): void {
    this.#db.prepare("UPDATE attention SET held_for = ? WHERE id = ? AND resolved_at IS NULL").run(heldForJson, id);
  }

  transaction<T>(fn: () => T): T {
    this.#db.exec("BEGIN");
    try {
      const result = fn();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }
}
