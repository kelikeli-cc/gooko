// SQLite persistence for unified `files`, `file_refs`, and `file_scans` tables.
// Helpers never open nested `BEGIN` transactions so they compose cleanly inside `Store.appendEntries` and draft writes.
import type { DatabaseSync } from "node:sqlite";
import { clientError } from "../client-errors.ts";
import {
  type ConversationFileItem,
  FILE_ID_RE,
  FILE_SCANNER_VERSION,
  type FileObject,
  type FileRefRow,
  type FileRole,
  type FileScanState,
  resolveDisplayMediaType,
  type StoredFileRecord,
  safeFileName,
  toFileObject,
} from "./types.ts";

export {
  initFilesTables,
  querySessionWorktreeOwners,
} from "./schema.ts";

export function bumpConversationMediaRev(db: DatabaseSync, conversationId: string): number {
  db.prepare("UPDATE conversations SET media_rev = media_rev + 1 WHERE id = ?").run(conversationId);
  const row = db.prepare("SELECT media_rev FROM conversations WHERE id = ?").get(conversationId) as { media_rev: number } | undefined;
  return row?.media_rev ?? 0;
}

export function getConversationMediaRev(db: DatabaseSync, conversationId: string): number {
  const row = db.prepare("SELECT media_rev FROM conversations WHERE id = ?").get(conversationId) as { media_rev: number } | undefined;
  return row?.media_rev ?? 0;
}

export interface UpsertFileInput {
  readonly id: string;
  readonly sniffedType?: string | null;
  readonly size: number;
  readonly width?: number | null;
  readonly height?: number | null;
  readonly durationMs?: number | null;
  readonly frames?: readonly number[] | null;
  readonly createdAt?: number;
}

export function upsertFile(db: DatabaseSync, input: UpsertFileInput): void {
  const now = input.createdAt ?? Date.now();
  const framesJson = input.frames?.length ? JSON.stringify(input.frames) : null;
  db.prepare(
    `INSERT INTO files (id, sniffed_type, size, width, height, duration_ms, frames_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       sniffed_type = COALESCE(files.sniffed_type, excluded.sniffed_type),
       width        = COALESCE(files.width, excluded.width),
       height       = COALESCE(files.height, excluded.height),
       duration_ms  = COALESCE(files.duration_ms, excluded.duration_ms),
       frames_json  = COALESCE(files.frames_json, excluded.frames_json),
       created_at   = MAX(files.created_at, excluded.created_at)`,
  ).run(input.id, input.sniffedType ?? null, input.size, input.width ?? null, input.height ?? null, input.durationMs ?? null, framesJson, now);
}

export function getStoredFile(db: DatabaseSync, id: string): StoredFileRecord | undefined {
  if (!FILE_ID_RE.test(id)) return undefined;
  const row = db.prepare("SELECT id, sniffed_type, size, width, height, duration_ms, frames_json, created_at FROM files WHERE id = ?").get(id) as
    | {
        id: string;
        sniffed_type: string | null;
        size: number;
        width: number | null;
        height: number | null;
        duration_ms: number | null;
        frames_json: string | null;
        created_at: number;
      }
    | undefined;
  if (!row) return undefined;
  return mapStoredFileRow(row);
}

function mapStoredFileRow(row: {
  id: string;
  sniffed_type: string | null;
  size: number;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  frames_json: string | null;
  created_at: number;
}): StoredFileRecord {
  let frames: readonly number[] | null = null;
  if (row.frames_json) {
    try {
      const parsed = JSON.parse(row.frames_json) as unknown;
      if (Array.isArray(parsed)) frames = parsed.filter((n): n is number => typeof n === "number" && Number.isFinite(n));
    } catch {
      frames = null;
    }
  }
  return {
    id: row.id,
    sniffedType: row.sniffed_type,
    size: row.size,
    width: row.width,
    height: row.height,
    durationMs: row.duration_ms,
    frames,
    createdAt: row.created_at,
  };
}

export interface InsertFileRefInput {
  readonly fileId: string | null;
  readonly conversationId: string;
  readonly entryId: string;
  readonly role: FileRole;
  readonly name: string;
  readonly mediaType: string;
  readonly target?: string | null;
  readonly sourcePath?: string | null;
  readonly createdAt?: number;
}

/** Inserts a `file_refs` row. Returns `true` when newly inserted (false on dedup no-op); refreshes `__staged__` TTL on re-upload. */
export function insertFileRef(db: DatabaseSync, input: InsertFileRefInput): boolean {
  const sourcePath = input.role === "upload" || input.role === "avatar" ? null : (input.sourcePath ?? null);
  const now = input.createdAt ?? Date.now();
  const res = db
    .prepare(
      `INSERT OR IGNORE INTO file_refs (file_id, conversation_id, entry_id, role, name, media_type, target, source_path, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(input.fileId, input.conversationId, input.entryId, input.role, input.name, input.mediaType, input.target ?? null, sourcePath, now);
  const inserted = Number(res.changes ?? 0) > 0;
  if (!inserted && input.entryId === "__staged__") {
    db.prepare(
      `UPDATE file_refs SET created_at = MAX(created_at, ?)
       WHERE conversation_id = ? AND entry_id = '__staged__' AND role = ?
         AND COALESCE(file_id, '') = COALESCE(?, '') AND COALESCE(target, '') = COALESCE(?, '') AND name = ?`,
    ).run(now, input.conversationId, input.role, input.fileId, input.target ?? null, input.name);
  }
  return inserted;
}

/** Replaces the avatar reference for a conversation (explicit DELETE + INSERT so old avatar rows never linger). */
export function replaceAvatarRef(db: DatabaseSync, conversationId: string, fileId: string | undefined, now = Date.now()): void {
  db.prepare("DELETE FROM file_refs WHERE conversation_id = ? AND entry_id = '__avatar__' AND role = 'avatar'").run(conversationId);
  if (!fileId) return;
  insertFileRef(db, {
    fileId,
    conversationId,
    entryId: "__avatar__",
    role: "avatar",
    name: "avatar.png",
    mediaType: "image/png",
    createdAt: now,
  });
}

/** Synchronizes a conversation's `__draft__` file_refs rows inside the caller's draft transaction. */
export function syncDraftFileRefs(
  db: DatabaseSync,
  conversationId: string,
  files: readonly { readonly id: string; readonly name: string; readonly mediaType: string }[],
  now = Date.now(),
): void {
  db.prepare("DELETE FROM file_refs WHERE conversation_id = ? AND entry_id = '__draft__'").run(conversationId);
  for (const file of files) {
    insertFileRef(db, {
      fileId: file.id,
      conversationId,
      entryId: "__draft__",
      role: "upload",
      name: file.name,
      mediaType: file.mediaType,
      createdAt: now,
    });
  }
}

/** Records `__cmd:<key>` upload references for a queued/in-flight command. */
export function setCommandFileRefs(
  db: DatabaseSync,
  conversationId: string,
  commandKey: string,
  files: readonly { readonly id: string; readonly name: string; readonly mediaType: string }[],
  now = Date.now(),
): void {
  const entryId = `__cmd:${commandKey}`;
  db.prepare("DELETE FROM file_refs WHERE conversation_id = ? AND entry_id = ?").run(conversationId, entryId);
  for (const file of files) {
    insertFileRef(db, {
      fileId: file.id,
      conversationId,
      entryId,
      role: "upload",
      name: file.name,
      mediaType: file.mediaType,
      createdAt: now,
    });
  }
}

export function deleteCommandFileRefs(db: DatabaseSync, conversationId: string, commandKey: string): void {
  db.prepare("DELETE FROM file_refs WHERE conversation_id = ? AND entry_id = ?").run(conversationId, `__cmd:${commandKey}`);
}

/** Copies `__cmd:<key>` refs onto the persisted Pi `entryId` and removes the temporary `__cmd:<key>` placeholders. */
export function bindCommandFileRefsToEntry(db: DatabaseSync, conversationId: string, commandKey: string, entryId: string, now = Date.now()): void {
  const cmdEntryId = `__cmd:${commandKey}`;
  const rows = db
    .prepare("SELECT file_id, name, media_type FROM file_refs WHERE conversation_id = ? AND entry_id = ? AND file_id IS NOT NULL ORDER BY id")
    .all(conversationId, cmdEntryId) as { file_id: string; name: string; media_type: string }[];
  for (const row of rows) {
    insertFileRef(db, {
      fileId: row.file_id,
      conversationId,
      entryId,
      role: "upload",
      name: row.name,
      mediaType: row.media_type,
      createdAt: now,
    });
  }
  db.prepare("DELETE FROM file_refs WHERE conversation_id = ? AND entry_id = ?").run(conversationId, cmdEntryId);
}

/** Records `__first__` upload references for a session's unsent initial prompt. */
export function setFirstAttachmentFileRefs(
  db: DatabaseSync,
  conversationId: string,
  files: readonly { readonly id: string; readonly name: string; readonly mediaType: string }[],
  now = Date.now(),
): void {
  db.prepare("DELETE FROM file_refs WHERE conversation_id = ? AND entry_id = '__first__'").run(conversationId);
  for (const file of files) {
    insertFileRef(db, {
      fileId: file.id,
      conversationId,
      entryId: "__first__",
      role: "upload",
      name: file.name,
      mediaType: file.mediaType,
      createdAt: now,
    });
  }
}

export function deleteTemporaryConversationRefs(db: DatabaseSync, conversationId: string): void {
  db.prepare("DELETE FROM file_refs WHERE conversation_id = ? AND (entry_id IN ('__staged__', '__draft__', '__first__') OR entry_id LIKE '__cmd:%')").run(
    conversationId,
  );
}

/** All user IDs whose conversations reference `fileId` (excludes directory rows where `file_id IS NULL`). */
export function queryFileOwners(db: DatabaseSync, fileId: string): string[] {
  if (!FILE_ID_RE.test(fileId)) return [];
  const rows = db
    .prepare("SELECT DISTINCT c.user_id AS user_id FROM file_refs r JOIN conversations c ON c.id = r.conversation_id WHERE r.file_id = ?")
    .all(fileId) as { user_id: string }[];
  return rows.map((row) => row.user_id);
}

/** Total bytes and row count of pending `__staged__` uploads for a user (used for upload DoS protection). */
export function queryUserStagedStats(db: DatabaseSync, userId: string): { readonly bytes: number; readonly count: number } {
  const bytesRow = db
    .prepare(
      `SELECT COALESCE(SUM(f.size), 0) AS total
       FROM (
         SELECT DISTINCT r.file_id
         FROM file_refs r
         JOIN conversations c ON c.id = r.conversation_id
         WHERE c.user_id = ? AND r.entry_id = '__staged__' AND r.file_id IS NOT NULL
       ) s
       JOIN files f ON f.id = s.file_id`,
    )
    .get(userId) as { total: number } | undefined;
  const countRow = db
    .prepare(
      `SELECT COUNT(*) AS n
       FROM file_refs r
       JOIN conversations c ON c.id = r.conversation_id
       WHERE c.user_id = ? AND r.entry_id = '__staged__'`,
    )
    .get(userId) as { n: number } | undefined;
  return { bytes: bytesRow?.total ?? 0, count: countRow?.n ?? 0 };
}

export interface FileInputSpec {
  readonly id: string;
  readonly name?: string;
}

/**
 * Centralized write-path file authorization & hydration (called by `command`, `save_draft`, `update_queue`,
 * `create_session`, `save_assistant`, `gooko_identity`). Never trusts client-supplied size, mediaType, or sourcePath.
 */
export function resolveOwnedFiles(db: DatabaseSync, userId: string, items: readonly FileInputSpec[]): FileObject[] {
  const out: FileObject[] = [];
  const seen = new Set<string>();
  const lookup = db.prepare(
    `SELECT r.name, r.media_type, f.id, f.sniffed_type, f.size, f.width, f.height, f.duration_ms, f.frames_json, f.created_at
     FROM file_refs r
     JOIN conversations c ON c.id = r.conversation_id
     JOIN files f ON f.id = r.file_id
     WHERE r.file_id = ? AND c.user_id = ?
     ORDER BY r.id DESC
     LIMIT 1`,
  );
  for (const item of items) {
    if (!FILE_ID_RE.test(item.id)) {
      throw clientError("Invalid file ID", "无效的文件 ID");
    }
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const row = lookup.get(item.id, userId) as
      | {
          name: string;
          media_type: string;
          id: string;
          sniffed_type: string | null;
          size: number;
          width: number | null;
          height: number | null;
          duration_ms: number | null;
          frames_json: string | null;
          created_at: number;
        }
      | undefined;
    if (!row) {
      throw clientError("File not found", "找不到这个文件");
    }
    const file = mapStoredFileRow(row);
    const displayName = item.name?.trim() ? safeFileName(item.name) : safeFileName(row.name);
    const mediaType = resolveDisplayMediaType(file.sniffedType, displayName);
    out.push({
      id: file.id,
      name: displayName,
      mediaType,
      size: file.size,
      ...(file.width && file.height ? { width: file.width, height: file.height } : {}),
      ...(file.durationMs ? { durationMs: file.durationMs } : {}),
      ...(file.frames?.length ? { frames: file.frames } : {}),
    });
  }
  return out;
}

/** Looks up the best display name and MIME type for `fileId` owned by `userId` (used by `GET /v1/files/:id`). */
export function queryOwnedFileMeta(
  db: DatabaseSync,
  userId: string,
  fileId: string,
): { readonly file: StoredFileRecord; readonly name: string; readonly mediaType: string } | undefined {
  if (!FILE_ID_RE.test(fileId)) return undefined;
  const row = db
    .prepare(
      `SELECT r.name, r.media_type, f.id, f.sniffed_type, f.size, f.width, f.height, f.duration_ms, f.frames_json, f.created_at
       FROM file_refs r
       JOIN conversations c ON c.id = r.conversation_id
       JOIN files f ON f.id = r.file_id
       WHERE r.file_id = ? AND c.user_id = ?
       ORDER BY r.id DESC
       LIMIT 1`,
    )
    .get(fileId, userId) as
    | {
        name: string;
        media_type: string;
        id: string;
        sniffed_type: string | null;
        size: number;
        width: number | null;
        height: number | null;
        duration_ms: number | null;
        frames_json: string | null;
        created_at: number;
      }
    | undefined;
  if (!row) return undefined;
  const file = mapStoredFileRow(row);
  return { file, name: row.name, mediaType: resolveDisplayMediaType(file.sniffedType, row.name) };
}

export interface ExportedFile {
  readonly id: string;
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
  readonly createdAt: number;
}

/** Not avatars, nor what waits to be sent (`__…`). */
const PERSON_FILE_REFS = `file_refs r JOIN conversations c ON c.id = r.conversation_id
       WHERE c.user_id = ? AND r.role != 'avatar' AND r.entry_id NOT LIKE '\\_\\_%' ESCAPE '\\'`;

/** How much every kept file in this person's messages takes, each counted once. */
export function personFilesBytes(db: DatabaseSync, userId: string): number {
  const row = db.prepare(`SELECT SUM(size) AS bytes FROM files WHERE id IN (SELECT r.file_id FROM ${PERSON_FILE_REFS})`).get(userId) as {
    bytes: number | null;
  };
  return row.bytes ?? 0;
}

/** Every kept file in this person's messages once, by its latest name. */
export function queryPersonFiles(db: DatabaseSync, userId: string): ExportedFile[] {
  const rows = db
    .prepare(
      `SELECT f.id, f.size, f.sniffed_type, f.created_at, l.name
       FROM files f JOIN (SELECT r.file_id, r.name, MAX(r.id) FROM ${PERSON_FILE_REFS} GROUP BY r.file_id) l ON l.file_id = f.id
       ORDER BY f.created_at, f.id`,
    )
    .all(userId) as { id: string; size: number; sniffed_type: string | null; created_at: number; name: string }[];
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    mediaType: resolveDisplayMediaType(row.sniffed_type, row.name),
    size: row.size,
    createdAt: row.created_at,
  }));
}

const SQLITE_IN_CHUNK = 500;

export function queryEntryFileRefs(db: DatabaseSync, conversationId: string, entryIds: readonly string[]): Map<string, FileRefRow[]> {
  const out = new Map<string, FileRefRow[]>();
  if (entryIds.length === 0) return out;
  for (let offset = 0; offset < entryIds.length; offset += SQLITE_IN_CHUNK) {
    const chunk = entryIds.slice(offset, offset + SQLITE_IN_CHUNK);
    const placeholders = chunk.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT r.id, r.file_id, r.conversation_id, r.entry_id, r.role, r.name, r.media_type, r.target, r.source_path, r.created_at,
                f.sniffed_type, f.size, f.width, f.height, f.duration_ms, f.frames_json, f.created_at AS file_created_at
         FROM file_refs r
         LEFT JOIN files f ON f.id = r.file_id
         WHERE r.conversation_id = ? AND r.entry_id IN (${placeholders})
         ORDER BY r.id ASC`,
      )
      .all(conversationId, ...chunk) as {
      id: number;
      file_id: string | null;
      conversation_id: string;
      entry_id: string;
      role: FileRole;
      name: string;
      media_type: string;
      target: string | null;
      source_path: string | null;
      created_at: number;
      sniffed_type: string | null;
      size: number | null;
      width: number | null;
      height: number | null;
      duration_ms: number | null;
      frames_json: string | null;
      file_created_at: number | null;
    }[];
    for (const row of rows) {
      let list = out.get(row.entry_id);
      if (!list) {
        list = [];
        out.set(row.entry_id, list);
      }
      list.push({
        id: row.id,
        fileId: row.file_id,
        conversationId: row.conversation_id,
        entryId: row.entry_id,
        role: row.role,
        name: row.name,
        mediaType: row.media_type,
        target: row.target,
        sourcePath: row.source_path,
        createdAt: row.created_at,
        ...(row.file_id && row.size !== null
          ? {
              file: mapStoredFileRow({
                id: row.file_id,
                sniffed_type: row.sniffed_type,
                size: row.size,
                width: row.width,
                height: row.height,
                duration_ms: row.duration_ms,
                frames_json: row.frames_json,
                created_at: row.file_created_at ?? row.created_at,
              }),
            }
          : {}),
      });
    }
  }
  return out;
}

export interface ConversationFilesPage {
  readonly items: readonly ConversationFileItem[];
  readonly nextCursor?: string;
}

const CURSOR_RE = /^(\d+):(\d+)$/;

/** Keyset-paginated listing of persisted conversation files (excludes temporary/avatar placeholders and dir rows). */
export function queryConversationFiles(
  db: DatabaseSync,
  conversationId: string,
  options?: { readonly role?: FileRole; readonly limit?: number; readonly cursor?: string },
): ConversationFilesPage {
  const limit = Math.max(1, Math.min(options?.limit ?? 50, 200));
  let cursorAt: number | undefined;
  let cursorId: number | undefined;
  if (options?.cursor !== undefined) {
    const match = CURSOR_RE.exec(options.cursor);
    if (!match) throw clientError("Invalid pagination cursor", "无效的分页游标");
    const parsedAt = Number(match[1]);
    const parsedId = Number(match[2]);
    if (!Number.isSafeInteger(parsedAt) || !Number.isSafeInteger(parsedId)) {
      throw clientError("Invalid pagination cursor", "无效的分页游标");
    }
    cursorAt = parsedAt;
    cursorId = parsedId;
  }
  const conditions = [
    "r.conversation_id = ?",
    "r.file_id IS NOT NULL",
    "r.entry_id NOT IN ('__staged__', '__draft__', '__avatar__', '__first__')",
    "r.entry_id NOT LIKE '__cmd:%'",
  ];
  const params: (string | number)[] = [conversationId];
  if (options?.role) {
    conditions.push("r.role = ?");
    params.push(options.role);
  }
  if (cursorAt !== undefined && cursorId !== undefined) {
    conditions.push("(r.created_at < ? OR (r.created_at = ? AND r.id < ?))");
    params.push(cursorAt, cursorAt, cursorId);
  }
  params.push(limit + 1);
  const rows = db
    .prepare(
      `SELECT r.id, r.file_id, r.conversation_id, r.entry_id, r.role, r.name, r.media_type, r.target, r.source_path, r.created_at,
              f.sniffed_type, f.size, f.width, f.height, f.duration_ms, f.frames_json, f.created_at AS file_created_at
       FROM file_refs r
       JOIN files f ON f.id = r.file_id
       WHERE ${conditions.join(" AND ")}
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT ?`,
    )
    .all(...params) as {
    id: number;
    file_id: string;
    conversation_id: string;
    entry_id: string;
    role: FileRole;
    name: string;
    media_type: string;
    target: string | null;
    source_path: string | null;
    created_at: number;
    sniffed_type: string | null;
    size: number;
    width: number | null;
    height: number | null;
    duration_ms: number | null;
    frames_json: string | null;
    file_created_at: number;
  }[];

  const hasMore = rows.length > limit;
  const slice = hasMore ? rows.slice(0, limit) : rows;
  const items: ConversationFileItem[] = [];
  for (const row of slice) {
    const ref: FileRefRow = {
      id: row.id,
      fileId: row.file_id,
      conversationId: row.conversation_id,
      entryId: row.entry_id,
      role: row.role,
      name: row.name,
      mediaType: row.media_type,
      target: row.target,
      sourcePath: row.source_path,
      createdAt: row.created_at,
      file: mapStoredFileRow({
        id: row.file_id,
        sniffed_type: row.sniffed_type,
        size: row.size,
        width: row.width,
        height: row.height,
        duration_ms: row.duration_ms,
        frames_json: row.frames_json,
        created_at: row.file_created_at,
      }),
    };
    const file = toFileObject(ref);
    if (file) items.push({ refId: row.id, entryId: row.entry_id, role: row.role, createdAt: row.created_at, file });
  }
  const last = slice.at(-1);
  return {
    items,
    ...(hasMore && last ? { nextCursor: `${last.created_at}:${last.id}` } : {}),
  };
}

export function queryFileScanStates(db: DatabaseSync, conversationId: string, entryIds: readonly string[]): Map<string, FileScanState> {
  const out = new Map<string, FileScanState>();
  if (entryIds.length === 0) return out;
  for (let offset = 0; offset < entryIds.length; offset += SQLITE_IN_CHUNK) {
    const chunk = entryIds.slice(offset, offset + SQLITE_IN_CHUNK);
    const rows = db
      .prepare(
        `SELECT entry_id, state, attempts, scanner, scanned_at FROM file_scans WHERE conversation_id = ? AND entry_id IN (${chunk.map(() => "?").join(",")})`,
      )
      .all(conversationId, ...chunk) as { entry_id: string; state: string; attempts: number; scanner: number; scanned_at: number | null }[];
    for (const row of rows) {
      out.set(row.entry_id, { state: row.state, attempts: row.attempts, scanner: row.scanner, scannedAt: row.scanned_at });
    }
  }
  return out;
}

export function queryPendingFileEntries(
  db: DatabaseSync,
  conversationId: string,
  maxAttempts = 5,
  maxAgeMs = 7 * 86_400_000,
  now = Date.now(),
): { readonly entryId: string; readonly entry: unknown }[] {
  const cutoff = now - maxAgeMs;
  const rows = db
    .prepare(
      `SELECT e.entry_id, e.entry
       FROM file_scans s
       CROSS JOIN entries e ON e.conversation_id = s.conversation_id AND e.entry_id = s.entry_id
       WHERE s.conversation_id = ? AND s.state = 'pending' AND s.attempts < ? AND (s.scanned_at IS NULL OR s.scanned_at > ?)
       ORDER BY e.seq ASC
       LIMIT 32`,
    )
    .all(conversationId, maxAttempts, cutoff) as { entry_id: string; entry: string }[];
  return rows.map((row) => ({ entryId: row.entry_id, entry: JSON.parse(row.entry) as unknown }));
}

export function writeFileScan(
  db: DatabaseSync,
  conversationId: string,
  entryId: string,
  options?: { readonly state?: "done" | "pending"; readonly scanner?: number; readonly bumpAttempt?: boolean; readonly now?: number },
): void {
  const state = options?.state ?? "done";
  const scanner = options?.scanner ?? FILE_SCANNER_VERSION;
  const bump = options?.bumpAttempt === false ? 0 : 1;
  const now = options?.now ?? Date.now();
  db.prepare(
    `INSERT INTO file_scans (conversation_id, entry_id, state, attempts, scanner, scanned_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (conversation_id, entry_id) DO UPDATE SET
       state      = excluded.state,
       attempts   = CASE WHEN file_scans.scanner < excluded.scanner THEN excluded.attempts ELSE file_scans.attempts + excluded.attempts END,
       scanner    = MAX(file_scans.scanner, excluded.scanner),
       scanned_at = excluded.scanned_at`,
  ).run(conversationId, entryId, state, bump, scanner, now);
}

export function queryReferencedFileIds(db: DatabaseSync): Set<string> {
  const rows = db.prepare("SELECT DISTINCT file_id FROM file_refs WHERE file_id IS NOT NULL AND file_id != ''").all() as { file_id: string }[];
  return new Set(rows.map((r) => r.file_id));
}

/** Thin OOP facade attached as `store.files` so `src/store.ts` stays compact and well within its line budget. */
export class FilesStore {
  readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  upsertFile(input: UpsertFileInput): void {
    upsertFile(this.db, input);
  }

  getFile(id: string): StoredFileRecord | undefined {
    return getStoredFile(this.db, id);
  }

  insertRef(input: InsertFileRefInput): boolean {
    return insertFileRef(this.db, input);
  }

  replaceAvatarRef(conversationId: string, fileId: string | undefined, now = Date.now()): void {
    replaceAvatarRef(this.db, conversationId, fileId, now);
  }

  syncDraftRefs(conversationId: string, files: readonly { readonly id: string; readonly name: string; readonly mediaType: string }[], now = Date.now()): void {
    syncDraftFileRefs(this.db, conversationId, files, now);
  }

  setCommandRefs(
    conversationId: string,
    commandKey: string,
    files: readonly { readonly id: string; readonly name: string; readonly mediaType: string }[],
    now = Date.now(),
  ): void {
    setCommandFileRefs(this.db, conversationId, commandKey, files, now);
  }

  deleteCommandRefs(conversationId: string, commandKey: string): void {
    deleteCommandFileRefs(this.db, conversationId, commandKey);
  }

  bindCommandRefsToEntry(conversationId: string, commandKey: string, entryId: string, now = Date.now()): void {
    bindCommandFileRefsToEntry(this.db, conversationId, commandKey, entryId, now);
  }

  setFirstAttachmentRefs(
    conversationId: string,
    files: readonly { readonly id: string; readonly name: string; readonly mediaType: string }[],
    now = Date.now(),
  ): void {
    setFirstAttachmentFileRefs(this.db, conversationId, files, now);
  }

  deleteTemporaryConversationRefs(conversationId: string): void {
    deleteTemporaryConversationRefs(this.db, conversationId);
  }

  owners(fileId: string): string[] {
    return queryFileOwners(this.db, fileId);
  }

  resolveOwned(userId: string, items: readonly FileInputSpec[]): FileObject[] {
    return resolveOwnedFiles(this.db, userId, items);
  }

  ownedMeta(userId: string, fileId: string): { readonly file: StoredFileRecord; readonly name: string; readonly mediaType: string } | undefined {
    return queryOwnedFileMeta(this.db, userId, fileId);
  }

  entryRefs(conversationId: string, entryIds: readonly string[]): Map<string, FileRefRow[]> {
    return queryEntryFileRefs(this.db, conversationId, entryIds);
  }

  conversationFiles(conversationId: string, options?: { readonly role?: FileRole; readonly limit?: number; readonly cursor?: string }): ConversationFilesPage {
    return queryConversationFiles(this.db, conversationId, options);
  }

  scanStates(conversationId: string, entryIds: readonly string[]): Map<string, FileScanState> {
    return queryFileScanStates(this.db, conversationId, entryIds);
  }

  pendingEntries(conversationId: string, maxAttempts = 5, maxAgeMs = 7 * 86_400_000, now = Date.now()) {
    return queryPendingFileEntries(this.db, conversationId, maxAttempts, maxAgeMs, now);
  }

  writeScan(
    conversationId: string,
    entryId: string,
    options?: { readonly state?: "done" | "pending"; readonly scanner?: number; readonly bumpAttempt?: boolean; readonly now?: number },
  ): void {
    writeFileScan(this.db, conversationId, entryId, options);
  }

  referencedIds(): Set<string> {
    return queryReferencedFileIds(this.db);
  }

  mediaRev(conversationId: string): number {
    return getConversationMediaRev(this.db, conversationId);
  }

  bumpMediaRev(conversationId: string): number {
    return bumpConversationMediaRev(this.db, conversationId);
  }
}
