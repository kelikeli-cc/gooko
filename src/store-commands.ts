// Command table operations for Store: recording commands with origin/intent/details/run_id/file_ids,
// batch metadata lookups for projection, queue recovery, undelivered reconciliation, and cancel/interrupted queries.

import type { DatabaseSync } from "node:sqlite";
import { deleteCommandFileRefs, setCommandFileRefs } from "./files/store.ts";
import { extractCommandUserPayload } from "./files/user-entry.ts";
import { formatAnswerForModel, parseCommandKeyMarker, stripCommandKeyMarker } from "./gooko/input-format.ts";
import type { FileObject, InputDetails, InputIntent, InputOrigin, QueuedMessage } from "./protocol.ts";
import { parseQuote } from "./shared/message-quote.ts";
import type { CommandRecordMeta, CommandState } from "./store.ts";
import { type CommandMetaRow, parseInputDetails, textOf } from "./store-format.ts";

export function insertCommandRow(db: DatabaseSync, key: string, conversationId: string, command: unknown, meta?: CommandRecordMeta): boolean {
  const files = meta?.files;
  const fileIdsJson = files?.length ? JSON.stringify(files.map((f) => ({ id: f.id, name: f.name }))) : null;
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = db
      .prepare(
        "INSERT OR IGNORE INTO commands (key, conversation_id, command, state, origin, intent, details, run_id, file_ids, created_at) VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)",
      )
      .run(
        key,
        conversationId,
        JSON.stringify(command),
        meta?.origin ?? null,
        meta?.intent ?? null,
        meta?.details !== undefined ? JSON.stringify(meta.details) : null,
        meta?.runId ?? null,
        fileIdsJson,
        Date.now(),
      );
    const inserted = result.changes > 0;
    if (inserted && files?.length) {
      setCommandFileRefs(db, conversationId, key, files);
    }
    db.exec("COMMIT");
    return inserted;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function setCommandRunIdRow(db: DatabaseSync, key: string, runId: string | null): void {
  if (!key) return;
  db.prepare("UPDATE commands SET run_id = ? WHERE key = ?").run(runId, key);
}

export function queryCommandsForRun(
  db: DatabaseSync,
  runId: string,
): { readonly key: string; readonly origin: InputOrigin | null; readonly intent: InputIntent | null }[] {
  const rows = db
    .prepare(
      "SELECT key, origin, intent FROM commands WHERE run_id = ? AND state NOT IN ('cancelled', 'failed', 'dismissed', 'interrupted') ORDER BY created_at",
    )
    .all(runId) as { key: string; origin: string | null; intent: string | null }[];
  return rows.map((r) => ({
    key: r.key,
    origin: (r.origin as InputOrigin | null) ?? null,
    intent: (r.intent as InputIntent | null) ?? null,
  }));
}

export function queryCommandMetaBatch(db: DatabaseSync, keys: readonly string[]): Map<string, CommandMetaRow> {
  const out = new Map<string, CommandMetaRow>();
  const unique = [...new Set(keys.filter(Boolean))];
  for (let i = 0; i < unique.length; i += 400) {
    const slice = unique.slice(i, i + 400);
    const rows = db
      .prepare(`SELECT key, command, origin, intent, details, run_id, disposition FROM commands WHERE key IN (${slice.map(() => "?").join(",")})`)
      .all(...slice) as {
      key: string;
      command: string;
      origin: string | null;
      intent: string | null;
      details: string | null;
      run_id: string | null;
      disposition: string | null;
    }[];
    for (const r of rows) {
      const payload = extractCommandUserPayload(r.command);
      out.set(r.key, {
        key: r.key,
        origin: (r.origin as InputOrigin | null) ?? null,
        intent: (r.intent as InputIntent | null) ?? null,
        details: parseInputDetails(r.details),
        runId: r.run_id,
        disposition: r.disposition,
        ...(payload.message !== undefined ? { commandMessage: payload.message } : {}),
        ...(payload.quote ? { quote: payload.quote } : {}),
      });
    }
  }
  return out;
}

export interface QueuedCommandRow {
  readonly key: string;
  readonly command: unknown;
  readonly origin: InputOrigin | null;
  readonly intent: InputIntent | null;
  readonly details?: InputDetails;
  readonly createdAt: number;
}

export function queryQueuedCommands(db: DatabaseSync, conversationId: string): QueuedCommandRow[] {
  const rows = db
    .prepare(
      "SELECT key, command, origin, intent, details, created_at FROM commands WHERE conversation_id = ? AND state = 'sent' AND disposition = 'queued' ORDER BY created_at",
    )
    .all(conversationId) as { key: string; command: string; origin: string | null; intent: string | null; details: string | null; created_at: number }[];
  return rows.map((r) => ({
    key: r.key,
    command: JSON.parse(r.command),
    origin: (r.origin as InputOrigin | null) ?? null,
    intent: (r.intent as InputIntent | null) ?? null,
    details: parseInputDetails(r.details),
    createdAt: r.created_at,
  }));
}

export function updateQueuedCommandRow(
  db: DatabaseSync,
  key: string,
  next: { readonly type: "steer" | "follow_up"; readonly message: string; readonly files?: readonly FileObject[] },
): void {
  if (!key) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare("SELECT conversation_id, command FROM commands WHERE key = ? AND state = 'sent' AND disposition = 'queued'").get(key) as
      | { conversation_id: string; command: string }
      | undefined;
    if (!row) {
      db.exec("COMMIT");
      return;
    }
    let existing: Record<string, unknown>;
    try {
      existing = JSON.parse(row.command) as Record<string, unknown>;
    } catch {
      existing = {};
    }
    const updated: Record<string, unknown> = { ...existing, type: next.type, message: next.message };
    const fileIdsJson = next.files && next.files.length > 0 ? JSON.stringify(next.files.map((f) => ({ id: f.id, name: f.name }))) : null;
    delete updated.fileIds;
    if (next.files && next.files.length > 0) updated.files = [...next.files];
    else delete updated.files;
    db.prepare("UPDATE commands SET command = ?, file_ids = ? WHERE key = ? AND state = 'sent' AND disposition = 'queued'").run(
      JSON.stringify(updated),
      fileIdsJson,
      key,
    );
    setCommandFileRefs(db, row.conversation_id, key, next.files ?? []);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function fileNamesFallback(files: readonly FileObject[] | undefined, fileIdsJson: string | null | undefined): string {
  if (files?.length) return files.map((f) => f.name).join(", ");
  if (!fileIdsJson) return "";
  try {
    const parsed = JSON.parse(fileIdsJson) as { name?: unknown }[];
    if (!Array.isArray(parsed)) return "";
    return parsed
      .map((item) => (typeof item?.name === "string" ? item.name.trim() : ""))
      .filter(Boolean)
      .join(", ");
  } catch {
    return "";
  }
}

/** Commands Pi was sent with their key marker (`prepareCommandInput`). In any other message the marker is the person's own text. */
const MARKED_COMMAND = "((intent IS NOT NULL AND intent != 'chat') OR file_ids IS NOT NULL OR json_extract(command, '$.quote') IS NOT NULL)";

/** The command an entry with its marker belongs to: one still going, not yet bound to another entry. */
export const CLAIM_MARKED_COMMAND = `SELECT origin, intent, command, file_ids FROM commands WHERE key = ? AND conversation_id = ? AND ${MARKED_COMMAND} AND state NOT IN ('failed', 'cancelled', 'dismissed') AND NOT EXISTS (SELECT 1 FROM entries WHERE conversation_id = ? AND command_key = ?)`;

/** Conversation-scoped clean message lookup for a command-keyed prompt (used by `autoRecall`). */
export function queryConversationCommandMessage(db: DatabaseSync, conversationId: string, key: string): string | undefined {
  if (!key) return undefined;
  const row = db.prepare(`SELECT command FROM commands WHERE key = ? AND conversation_id = ? AND ${MARKED_COMMAND}`).get(key, conversationId) as
    | { command: string }
    | undefined;
  return row ? extractCommandUserPayload(row.command).message : undefined;
}

/**
 * The person wrote in this conversation at least once themselves: a chat message, not a trigger, a peer or an answer,
 * and not one that was refused or taken back before it was sent.
 */
export function queryOwnerWrote(db: DatabaseSync, conversationId: string): boolean {
  const sql =
    "SELECT 1 FROM commands WHERE conversation_id = ? AND (origin IS NULL OR origin = 'owner') AND (intent IS NULL OR intent = 'chat') AND json_extract(command, '$.type') IN ('prompt', 'steer', 'follow_up') AND state NOT IN ('failed', 'cancelled', 'dismissed') LIMIT 1";
  return db.prepare(sql).get(conversationId) !== undefined;
}

export function queryUndeliveredCommands(db: DatabaseSync, conversationId: string, inFlight: ReadonlySet<string>): { key: string; message: string }[] {
  const rows = db
    .prepare(
      `SELECT key, command, state, disposition, origin, intent, details, file_ids, created_at, ${MARKED_COMMAND} AS marked FROM commands WHERE conversation_id = ? AND state IN ('pending', 'sent', 'unknown') ORDER BY created_at`,
    )
    .all(conversationId) as {
    key: string;
    command: string;
    state: CommandState;
    disposition: string | null;
    origin: string | null;
    intent: string | null;
    details: string | null;
    file_ids: string | null;
    created_at: number;
    marked: number;
  }[];
  if (rows.length === 0) return [];
  const minCreatedAt = rows[0]!.created_at - 5000;
  const userRows = (
    db
      .prepare(
        "SELECT entry, command_key FROM entries WHERE conversation_id = ? AND ((entry_type = 'message' AND role = 'user') OR entry_type = 'custom_message') AND (timestamp_ms IS NULL OR timestamp_ms >= ?) ORDER BY seq DESC LIMIT 500",
      )
      .all(conversationId, minCreatedAt) as { entry: string; command_key: string | null }[]
  ).reverse();
  const stored = userRows.map((row) => {
    const entry = JSON.parse(row.entry) as { timestamp?: string; message?: { content?: unknown } };
    return { at: Date.parse(entry.timestamp ?? "") || 0, key: row.command_key, text: textOf(entry.message?.content).trim(), used: false };
  });
  const lost: { key: string; message: string }[] = [];
  const updateStmt = db.prepare("UPDATE commands SET state = ? WHERE key = ?");
  db.exec("BEGIN");
  try {
    for (const row of rows) {
      if (row.state === "pending" && inFlight.has(row.key)) continue;
      const command = JSON.parse(row.command) as { type: string; message?: string; language?: string; files?: FileObject[] };
      const details = parseInputDetails(row.details);
      const rawMessage =
        command.type === "answer" && details?.kind === "answer"
          ? formatAnswerForModel(details.answers, details.note, command.language)
          : (command.message ?? "");
      const files = Array.isArray(command.files) && command.files.length > 0 ? command.files : undefined;
      const trimmed = rawMessage.trim();
      if ((!trimmed && !files?.length && !row.file_ids) || row.disposition === "handled") {
        updateStmt.run("delivered", row.key);
        deleteCommandFileRefs(db, conversationId, row.key);
        continue;
      }
      // Match by recorded command_key first (exact for every marked command); text fallback ONLY for plain unmarked chat.
      const allowTextFallback = !row.marked && Boolean(trimmed);
      const match =
        stored.find((entry) => !entry.used && entry.key === row.key) ??
        (allowTextFallback
          ? stored.find((entry) => !entry.used && entry.key === null && entry.at >= row.created_at - 5000 && entry.text.includes(trimmed))
          : undefined);
      if (match) {
        match.used = true;
        updateStmt.run("delivered", row.key);
      } else if (trimmed.startsWith("/")) {
        updateStmt.run("unconfirmed", row.key);
        deleteCommandFileRefs(db, conversationId, row.key);
      } else if ((row.origin !== null && row.origin !== "owner") || row.intent === "handover") {
        updateStmt.run("interrupted", row.key);
        deleteCommandFileRefs(db, conversationId, row.key);
      } else {
        const display = stripCommandKeyMarker(trimmed) || fileNamesFallback(files, row.file_ids);
        lost.push({ key: row.key, message: display });
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return lost;
}

export function queryPersistedBackgroundIds(db: DatabaseSync, conversationId: string, customType: "gooko-job" | "gooko-pr-follow"): Set<string> {
  const rows = db
    .prepare("SELECT entry FROM entries WHERE conversation_id = ? AND custom_type = ? ORDER BY seq DESC LIMIT 40")
    .all(conversationId, customType) as { entry: string }[];
  const ids = new Set<string>();
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.entry) as { details?: { deliveryIds?: unknown } };
      if (Array.isArray(parsed.details?.deliveryIds)) {
        for (const id of parsed.details.deliveryIds) if (typeof id === "string") ids.add(id);
      }
    } catch {
      // ignore malformed entry json
    }
  }
  return ids;
}

/** Whether the model read the result of `callId`: a reply that neither failed nor was stopped came after it. */
export function queryToolResultRead(db: DatabaseSync, conversationId: string, callId: string): boolean {
  const sql = `SELECT EXISTS(
    SELECT 1 FROM entries result JOIN entries reply ON reply.conversation_id = result.conversation_id AND reply.seq > result.seq
    WHERE result.conversation_id = ? AND result.role = 'toolResult' AND json_extract(result.entry, '$.message.toolCallId') = ?
      AND reply.role = 'assistant' AND COALESCE(json_extract(reply.entry, '$.message.stopReason'), '') NOT IN ('error', 'aborted')
  ) AS found`;
  return (db.prepare(sql).get(conversationId, callId) as { found: number }).found === 1;
}

/** The person's own messages no agent got, whole, oldest first (`unsent` in a snapshot): each under its command's key. */
export function queryUnsentMessages(db: DatabaseSync, conversationId: string): QueuedMessage[] {
  return (
    db
      .prepare(
        "SELECT key, command, origin, intent, details, created_at FROM commands WHERE conversation_id = ? AND state = 'interrupted' ORDER BY created_at, rowid",
      )
      .all(conversationId) as {
      key: string;
      command: string;
      origin: string | null;
      intent: string | null;
      details: string | null;
      created_at: number;
    }[]
  )
    .filter((row) => (row.origin === null || row.origin === "owner") && row.intent !== "handover")
    .map((row): QueuedMessage => {
      const command = JSON.parse(row.command) as { type?: string; message?: string; language?: string; files?: FileObject[]; quote?: unknown };
      const details = command.type === "answer" ? parseInputDetails(row.details) : undefined;
      const text =
        details?.kind === "answer"
          ? formatAnswerForModel(details.answers, details.note, command.language)
          : stripCommandKeyMarker(command.message ?? "").trim();
      const quote = parseQuote(command.quote);
      return {
        id: row.key,
        mode: command.type === "steer" ? "steer" : "follow_up",
        text,
        ...(command.files?.length ? { files: command.files } : {}),
        ...(quote ? { quote } : {}),
        createdAt: row.created_at,
      };
    })
    .filter((message) => message.text || message.files);
}

export function cancelQueuedCommandRows(
  db: DatabaseSync,
  conversationId: string,
  texts: readonly string[],
  keys: readonly string[],
  setState: (key: string, state: CommandState) => void,
): void {
  if (texts.length === 0 || keys.length === 0) return;
  const wanted = new Set(keys);
  const rows = (
    db
      .prepare("SELECT key, command FROM commands WHERE conversation_id = ? AND state = 'sent' AND disposition = 'queued' ORDER BY created_at DESC")
      .all(conversationId) as { key: string; command: string }[]
  ).filter((row) => wanted.has(row.key));
  const used = new Set<string>();
  for (const text of texts) {
    const trimmed = text.trim();
    const markerKey = parseCommandKeyMarker(text);
    const match =
      (markerKey && rows.find((row) => !used.has(row.key) && row.key === markerKey)) ||
      (trimmed
        ? rows.find((row) => {
            if (used.has(row.key)) return false;
            const cmd = JSON.parse(row.command) as { message?: string };
            return (cmd.message ?? "").trim() === trimmed;
          }) ||
          rows.find((row) => {
            if (used.has(row.key)) return false;
            const cmd = JSON.parse(row.command) as { message?: string };
            const m = (cmd.message ?? "").trim();
            return Boolean(m) && trimmed.includes(m);
          })
        : undefined);
    if (match) {
      used.add(match.key);
      setState(match.key, "cancelled");
      deleteCommandFileRefs(db, conversationId, match.key);
    }
  }
}
