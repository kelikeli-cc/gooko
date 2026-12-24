// The notes table of the Store: what a conversation's next run is told (Gooko's main conversation hears about sessions
// this way), claimed for one hand-over and delivered once the message carrying them is stored.
import type { DatabaseSync } from "node:sqlite";

export type NotePriority = "action" | "info";

/**
 * Where a note about a run's end can find that run again: the conversation (a session or a delegated assistant) and its
 * entries after `fromSeq` up to `toSeq`. The person sees the run's reply from there (`src/sessions/result-cards.ts`).
 */
export interface RunNoteDetails {
  readonly kind: "session" | "assistant";
  readonly conversationId: string;
  readonly title: string;
  readonly state: "done" | "asking" | "error" | "stopped";
  readonly fromSeq: number;
  readonly toSeq: number;
  readonly questions?: readonly string[];
}

/**
 * What a session told an assistant it has to act on (its `send_to_assistant`), as it wrote it. A request, not a report
 * on its run: nothing the session does later overtakes it.
 */
export interface RequestNoteDetails {
  readonly kind: "request";
  readonly conversationId: string;
  readonly title: string;
  readonly message: string;
}

/** A note from a routine (a finding, or its runs failing): its name, and a suggestion the person can accept inline. */
export interface RoutineNoteDetails {
  readonly kind: "routine";
  readonly routine: string;
  readonly suggestionId?: string;
}

/** A message another person's Gooko passed on (`send_to_member`): who sent it. */
export interface MemberNoteDetails {
  readonly kind: "member";
  readonly person: string;
  readonly assistant: string;
}

export type NoteDetails = RunNoteDetails | RequestNoteDetails | RoutineNoteDetails | MemberNoteDetails;

export interface NoteRow {
  readonly id: number;
  readonly conversationId: string;
  /** What it is about (a session id): coalesced per subject while preserving actionable notes. */
  readonly subject: string | null;
  readonly text: string;
  readonly priority: NotePriority;
  readonly createdAt: number;
  readonly details?: NoteDetails;
}

export function insertNote(
  db: DatabaseSync,
  conversationId: string,
  text: string,
  subject: string | undefined,
  priority: NotePriority,
  details?: NoteDetails,
): void {
  db.prepare("INSERT INTO notes (conversation_id, subject, text, priority, created_at, details) VALUES (?, ?, ?, ?, ?, ?)").run(
    conversationId,
    subject ?? null,
    text,
    priority,
    Date.now(),
    details ? JSON.stringify(details) : null,
  );
}

function parseDetails(raw: string | null): NoteDetails | undefined {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<RunNoteDetails> & Partial<RequestNoteDetails> & Partial<RoutineNoteDetails> & Partial<MemberNoteDetails>;
    if (value?.kind === "routine" && typeof value.routine === "string" && value.routine.trim()) {
      const suggestionId = typeof value.suggestionId === "string" && value.suggestionId ? value.suggestionId : undefined;
      return { kind: "routine", routine: value.routine.trim(), ...(suggestionId ? { suggestionId } : {}) };
    }
    if (value?.kind === "member") {
      const person = typeof value.person === "string" ? value.person.trim() : "";
      const assistant = typeof value.assistant === "string" ? value.assistant.trim() : "";
      return person && assistant ? { kind: "member", person, assistant } : undefined;
    }
    if (value?.kind === "request") {
      const { conversationId, title, message } = value;
      return typeof conversationId === "string" && typeof title === "string" && typeof message === "string"
        ? { kind: "request", conversationId, title, message }
        : undefined;
    }
    return typeof value?.conversationId === "string" && typeof value.fromSeq === "number" && typeof value.toSeq === "number"
      ? (value as RunNoteDetails)
      : undefined;
  } catch {
    return undefined;
  }
}

/** See `Store.claimNotes`. */
export function claimNoteRows(db: DatabaseSync, conversationId: string, expireMs: number, claim: boolean): NoteRow[] {
  const now = Date.now();
  const rows = db
    .prepare(
      "SELECT id, conversation_id, subject, text, priority, created_at, details FROM notes WHERE conversation_id = ? AND delivered_at IS NULL AND (claimed_at IS NULL OR claimed_at <= ?) ORDER BY id",
    )
    .all(conversationId, now - expireMs) as {
    id: number;
    conversation_id: string;
    subject: string | null;
    text: string;
    priority: string | null;
    created_at: number;
    details: string | null;
  }[];
  if (claim && rows.length) db.prepare(`UPDATE notes SET claimed_at = ? WHERE id IN (${rows.map(() => "?").join(",")})`).run(now, ...rows.map((row) => row.id));
  return rows.map((row) => {
    const details = parseDetails(row.details);
    return {
      id: row.id,
      conversationId: row.conversation_id,
      subject: row.subject,
      text: row.text,
      priority: row.priority === "action" ? "action" : "info",
      createdAt: row.created_at,
      ...(details ? { details } : {}),
    };
  });
}

export function reconcileNoteRows(db: DatabaseSync, conversationId: string): void {
  const openRows = db.prepare("SELECT id FROM notes WHERE conversation_id = ? AND claimed_at IS NOT NULL AND delivered_at IS NULL").all(conversationId) as {
    id: number;
  }[];
  if (openRows.length === 0) return;
  const openIds = new Set(openRows.map((r) => r.id));
  const rows = db
    .prepare(
      "SELECT json_extract(entry, '$.details.noteIds') AS note_ids FROM entries WHERE conversation_id = ? AND custom_type = 'gooko-notes' AND json_type(entry, '$.details.noteIds') = 'array' ORDER BY seq DESC",
    )
    .iterate(conversationId) as Iterable<{ note_ids: string }>;
  const matched: number[] = [];
  for (const row of rows) {
    const noteIds = JSON.parse(row.note_ids) as unknown[];
    for (const id of noteIds) {
      if (typeof id === "number" && openIds.delete(id)) matched.push(id);
    }
    if (openIds.size === 0) break;
  }
  if (matched.length) {
    db.prepare(`UPDATE notes SET delivered_at = COALESCE(delivered_at, ?) WHERE delivered_at IS NULL AND id IN (${matched.map(() => "?").join(",")})`).run(
      Date.now(),
      ...matched,
    );
  }
}

export function hasUnclaimedActionNoteRows(db: DatabaseSync, conversationId: string, expireMs: number): boolean {
  const row = db
    .prepare(
      "SELECT 1 FROM notes WHERE conversation_id = ? AND delivered_at IS NULL AND priority = 'action' AND (claimed_at IS NULL OR claimed_at <= ?) LIMIT 1",
    )
    .get(conversationId, Date.now() - expireMs);
  return Boolean(row);
}

export function demoteNotesToInfoRows(db: DatabaseSync, ids: readonly number[]): void {
  if (ids.length) {
    db.prepare(`UPDATE notes SET priority = 'info' WHERE id IN (${ids.map(() => "?").join(",")}) AND delivered_at IS NULL`).run(...ids);
  }
}

/** See `Store.pendingNotes`. */
export function pendingNoteRows(
  db: DatabaseSync,
  conversationId: string,
  limit: number,
): {
  readonly id: number;
  readonly subject?: string;
  readonly text: string;
  readonly priority: NotePriority;
  readonly createdAt: number;
  readonly routine?: string;
  readonly suggestionId?: string;
}[] {
  const rows = db
    .prepare("SELECT id, subject, text, priority, created_at, details FROM notes WHERE conversation_id = ? AND delivered_at IS NULL ORDER BY id LIMIT ?")
    .all(conversationId, Math.max(1, Math.min(50, limit))) as {
    id: number;
    subject: string | null;
    text: string;
    priority: string | null;
    created_at: number;
    details: string | null;
  }[];
  return rows.map((row) => {
    const details = parseDetails(row.details);
    return {
      id: row.id,
      ...(row.subject ? { subject: row.subject } : {}),
      text: row.text,
      priority: row.priority === "action" ? "action" : "info",
      createdAt: row.created_at,
      ...(details?.kind === "routine" ? { routine: details.routine, ...(details.suggestionId ? { suggestionId: details.suggestionId } : {}) } : {}),
    };
  });
}
