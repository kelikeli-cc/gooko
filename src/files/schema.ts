// SQLite schema initialization for unified `files`, `file_refs`, and `file_scans`.
import type { DatabaseSync } from "node:sqlite";

export function initFilesTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS files (
      id           TEXT PRIMARY KEY,
      sniffed_type TEXT,
      size         INTEGER NOT NULL,
      width        INTEGER,
      height       INTEGER,
      duration_ms  INTEGER,
      frames_json  TEXT,
      created_at   INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS file_refs (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      file_id         TEXT,
      conversation_id TEXT NOT NULL,
      entry_id        TEXT NOT NULL,
      role            TEXT NOT NULL,
      name            TEXT NOT NULL,
      media_type      TEXT NOT NULL,
      target          TEXT,
      source_path     TEXT,
      created_at      INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_file_refs_file_id ON file_refs (file_id) WHERE file_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_file_refs_conv_entry ON file_refs (conversation_id, entry_id);
    CREATE INDEX IF NOT EXISTS idx_file_refs_conv_role ON file_refs (conversation_id, role, created_at DESC, id DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_file_refs_dedup
      ON file_refs (conversation_id, entry_id, role, COALESCE(file_id, ''), COALESCE(target, ''), name);
    CREATE TABLE IF NOT EXISTS file_scans (
      conversation_id TEXT NOT NULL,
      entry_id        TEXT NOT NULL,
      state           TEXT NOT NULL DEFAULT 'done',
      attempts        INTEGER NOT NULL DEFAULT 1,
      scanner         INTEGER NOT NULL DEFAULT 1,
      scanned_at      INTEGER,
      PRIMARY KEY (conversation_id, entry_id)
    );
    CREATE INDEX IF NOT EXISTS idx_file_scans_pending ON file_scans (conversation_id, entry_id) WHERE state = 'pending';
  `);
}

/** Reads `(userId, worktreePath)` pairs from `conversations` for fast session access checks. */
export function querySessionWorktreeOwners(db: DatabaseSync): { readonly userId: string; readonly path: string }[] {
  const rows = db.prepare("SELECT user_id, workspaces FROM conversations WHERE kind = 'session' AND workspaces IS NOT NULL").all() as {
    user_id: string;
    workspaces: string;
  }[];
  const out: { readonly userId: string; readonly path: string }[] = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.workspaces) as { worktree?: boolean; path?: string }[];
      if (!Array.isArray(parsed)) continue;
      for (const ws of parsed) if (ws.worktree && typeof ws.path === "string" && ws.path) out.push({ userId: row.user_id, path: ws.path });
    } catch {
      // ignore malformed workspaces json
    }
  }
  return out;
}
