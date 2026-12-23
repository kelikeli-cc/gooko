// What one conversation holds, as its history panel lists it: its messages, the media and files sent or shown in it, and
// the links written in it, newest first, a page at a time, and narrowed by words or dates. Both apps draw this; neither
// works any of it out. Searching across conversations is src/search.ts, whose index and word rules this reads.
import type { StatementSync } from "node:sqlite";
import { clientError } from "./client-errors.ts";
import { mapStoredFileRow } from "./files/store.ts";
import { type FileRole, toFileObject } from "./files/types.ts";
import type {
  ConversationRecord,
  ConversationRecordsResponse,
  FileRecord,
  InputIntent,
  LinkRecord,
  MediaRecord,
  MessageRecord,
  RecordKind,
} from "./protocol.ts";
import { buildFtsQuery, buildSnippet, entityHaystack, escapeLike, matchesAllTerms, type SearchDocKind, type SearchIndex } from "./search.ts";
import { convKeyOf } from "./search-fts.ts";
import { isLongTermId } from "./shared/conversation-ids.ts";
import { INTENT_POLICIES, isHiddenCustomMessage, type TimelineEntryLike } from "./shared/timeline-events.ts";

export const RECORD_KINDS: readonly RecordKind[] = ["message", "media", "file", "link"];

export interface ConversationRecordsInput {
  readonly conversationId: string;
  readonly kind: RecordKind;
  readonly query?: string;
  /** From this moment on. */
  readonly sinceMs?: number;
  /** Before this moment. */
  readonly untilMs?: number;
  /** What the page before answered with. */
  readonly cursor?: string;
  readonly limit?: number;
}

type Prepare = (sql: string) => StatementSync;

/** A place in the newest-first order: the message, then the row within it. */
interface Place {
  readonly seq: number;
  readonly id: number;
}

const PAGE = 40;
const PAGE_MAX = 100;
const FIRST: Place = { seq: Number.MAX_SAFE_INTEGER, id: 0 };

function placeOf(cursor: string | undefined): Place {
  if (cursor === undefined) return FIRST;
  const [, seq, id] = /^(\d{1,15}):(\d{1,15})$/.exec(cursor) ?? [];
  if (!seq || !id) throw clientError("Invalid pagination cursor", "无效的分页游标");
  return { seq: Number(seq), id: Number(id) };
}

/** `sinceMs` and `untilMs` as bounds a query can always carry. */
const spanOf = (input: ConversationRecordsInput) => [input.sinceMs ?? 0, input.untilMs ?? Number.MAX_SAFE_INTEGER] as const;

/** Walks `rows` until the page is full; `read` gives nothing for a row that does not belong in the list. */
function page<Row extends { readonly seq: number; readonly id: number }>(
  rows: Iterable<unknown>,
  limit: number,
  read: (row: Row) => ConversationRecord | undefined,
): ConversationRecordsResponse {
  const records: ConversationRecord[] = [];
  let last: Place | undefined;
  for (const raw of rows) {
    const row = raw as Row;
    const record = read(row);
    if (!record) continue;
    if (records.length === limit && last) return { records, cursor: `${last.seq}:${last.id}` };
    records.push(record);
    last = { seq: row.seq, id: row.id };
  }
  return { records };
}

interface MessageRow {
  readonly seq: number;
  readonly id: number;
  readonly entry_id: string;
  readonly doc_kind: SearchDocKind;
  readonly timestamp_ms: number;
  readonly plain_text: string;
  readonly intent: InputIntent | null;
  readonly entry: string | null;
  readonly sender_name: string | null;
}

const MESSAGE_COLUMNS = `d.seq, d.doc_id AS id, d.entry_id, d.doc_kind, d.timestamp_ms, d.plain_text, e.intent,
  CASE WHEN d.doc_kind = 'notice' THEN e.entry END AS entry, p.title AS sender_name`;
// The places come sorted first (`o`), so only the rows of the page are read whole. CROSS JOIN keeps SQLite to that order.
const MESSAGE_JOINS = `CROSS JOIN search_docs d ON d.doc_id = o.doc_id
  CROSS JOIN entries e ON e.conversation_id = d.conversation_id AND e.seq = d.seq
  LEFT JOIN conversations p ON e.origin LIKE 'assistant:%' AND p.id = substr(e.origin, 11)`;

/** A person's words are theirs; what woke the agent on its own (a job that ended) is a notice. */
function messageRole(row: MessageRow): MessageRecord["role"] {
  if (row.doc_kind === "tool_meta") return "tool";
  if (row.doc_kind === "user" && row.intent && INTENT_POLICIES[row.intent]?.inAssistant !== "user") return "notice";
  return row.doc_kind;
}

function messageRecords(prepare: Prepare, input: ConversationRecordsInput, from: Place, limit: number): ConversationRecordsResponse {
  const { conversationId } = input;
  const query = buildFtsQuery(input.query ?? "");
  const searching = query.verifyTerms.length > 0;
  const longTerm = isLongTermId(conversationId);
  const seen = new Set<number>();

  const read = (row: MessageRow): MessageRecord | undefined => {
    // A message that matches in its words and in its tool calls is one row.
    if (seen.has(row.seq)) return undefined;
    if (row.intent && INTENT_POLICIES[row.intent]?.inAssistant === "hidden") return undefined;
    if (row.entry && isHiddenCustomMessage(JSON.parse(row.entry) as TimelineEntryLike, longTerm)) return undefined;
    if (searching && !matchesAllTerms(row.plain_text.toLowerCase(), query.verifyTerms)) return undefined;
    const role = messageRole(row);
    if (!searching && role === "notice" && row.doc_kind === "user") return undefined;
    seen.add(row.seq);
    return {
      kind: "message",
      seq: row.seq,
      entryId: row.entry_id,
      timestampMs: row.timestamp_ms,
      role,
      ...(role === "user" && row.sender_name ? { senderName: row.sender_name } : {}),
      ...buildSnippet(row.plain_text, query.verifyTerms),
    };
  };

  const [since, until] = spanOf(input);
  if (!searching) {
    // Nothing searched for: what was asked and where each answer ended, without the words said between steps.
    const rows = prepare(`
      SELECT ${MESSAGE_COLUMNS}
      FROM (
        SELECT doc_id, seq, doc_kind, LEAD(doc_kind) OVER (ORDER BY seq) AS next_kind
        FROM search_docs WHERE conversation_id = ? AND doc_kind != 'tool_meta'
      ) o
      ${MESSAGE_JOINS}
      WHERE (o.doc_kind != 'assistant' OR o.next_kind IS NOT 'assistant')
        AND o.seq < ? AND d.timestamp_ms >= ? AND d.timestamp_ms < ?
      ORDER BY o.seq DESC`).iterate(conversationId, from.seq, since, until);
    return page<MessageRow>(rows, limit, read);
  }
  if (query.ftsMatch) {
    const rows = prepare(`
      SELECT ${MESSAGE_COLUMNS}
      FROM (
        SELECT m.doc_id, m.seq
        FROM search_fts CROSS JOIN search_docs m ON m.doc_id = search_fts.rowid
        WHERE search_fts MATCH ? AND m.conversation_id = ? AND m.seq < ? AND m.timestamp_ms >= ? AND m.timestamp_ms < ?
        ORDER BY m.seq DESC, m.doc_id ASC
        LIMIT -1
      ) o
      ${MESSAGE_JOINS}
      ORDER BY o.seq DESC, o.doc_id ASC`).iterate(
      `conv_key:"${convKeyOf(conversationId)}" AND {tokens}:(${query.ftsMatch})`,
      conversationId,
      from.seq,
      since,
      until,
    );
    return page<MessageRow>(rows, limit, read);
  }
  // Only symbols or emoji, which the index has no words for: the messages themselves are read.
  const likes = query.verifyTerms.map((term) => `%${escapeLike(term)}%`);
  const rows = prepare(`
    SELECT ${MESSAGE_COLUMNS}
    FROM search_docs o
    ${MESSAGE_JOINS}
    WHERE o.conversation_id = ? AND o.seq < ? AND o.timestamp_ms >= ? AND o.timestamp_ms < ?${" AND o.plain_text LIKE ? ESCAPE '\\'".repeat(likes.length)}
    ORDER BY o.seq DESC, o.doc_id ASC`).iterate(conversationId, from.seq, since, until, ...likes);
  return page<MessageRow>(rows, limit, read);
}

// What the chat shows as a picture or a video; an SVG is a file there too.
const IS_MEDIA = "((r.media_type LIKE 'image/%' AND r.media_type != 'image/svg+xml') OR r.media_type LIKE 'video/%')";
/** Sent by a person, or shown in a reply; not what a tool read or an unsent draft holds. */
const SHOWN_ROLES = "('upload', 'markdown_media', 'markdown_file')";

function fileRecords(prepare: Prepare, input: ConversationRecordsInput, from: Place, limit: number): ConversationRecordsResponse {
  const media = input.kind === "media";
  const terms = buildFtsQuery(input.query ?? "").verifyTerms;
  const [since, until] = spanOf(input);
  const rows = prepare(`
    SELECT e.seq, r.id, r.file_id, r.conversation_id, r.entry_id, r.role, r.name, r.media_type, r.target, r.source_path,
           r.created_at, COALESCE(e.timestamp_ms, r.created_at) AS timestamp_ms,
           f.sniffed_type, f.size, f.width, f.height, f.duration_ms, f.frames_json, f.created_at AS file_created_at
    FROM file_refs r
    JOIN files f ON f.id = r.file_id
    JOIN entries e ON e.conversation_id = r.conversation_id AND e.entry_id = r.entry_id
    WHERE r.conversation_id = ? AND r.role IN ${SHOWN_ROLES} AND ${media ? "" : "NOT "}${IS_MEDIA}
      AND (e.seq < ? OR (e.seq = ? AND r.id < ?))
      AND COALESCE(e.timestamp_ms, r.created_at) >= ? AND COALESCE(e.timestamp_ms, r.created_at) < ?
      AND NOT EXISTS (
        SELECT 1 FROM file_refs later
        JOIN entries le ON le.conversation_id = later.conversation_id AND le.entry_id = later.entry_id
        WHERE later.file_id = r.file_id AND later.conversation_id = r.conversation_id AND later.role IN ${SHOWN_ROLES}
          AND (le.seq > e.seq OR (le.seq = e.seq AND later.id > r.id))
          AND COALESCE(le.timestamp_ms, later.created_at) < ?
      )
    ORDER BY e.seq DESC, r.id DESC`).iterate(input.conversationId, from.seq, from.seq, from.id, since, until, until);

  type Row = {
    seq: number;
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
    timestamp_ms: number;
    sniffed_type: string | null;
    size: number;
    width: number | null;
    height: number | null;
    duration_ms: number | null;
    frames_json: string | null;
    file_created_at: number;
  };
  return page<Row>(rows, limit, (row): MediaRecord | FileRecord | undefined => {
    if (terms.length > 0 && !matchesAllTerms(`${row.name} ${row.source_path ?? ""}`.toLowerCase(), terms)) return undefined;
    const file = toFileObject({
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
      file: mapStoredFileRow({ ...row, id: row.file_id, created_at: row.file_created_at }),
    });
    return file && { kind: media ? "media" : "file", seq: row.seq, entryId: row.entry_id, timestampMs: row.timestamp_ms, file };
  });
}

/** Written in a message, by anyone; not one that only a tool call names, nor the session's own PR (`seq` 0). */
const isWrittenLink = (alias: string) =>
  `${alias}.kind IN ('link', 'pr', 'ticket') AND ${alias}.url IS NOT NULL AND ${alias}.seq > 0 AND json_extract(${alias}.meta_json, '$.tool') IS NULL`;

function linkRecords(prepare: Prepare, input: ConversationRecordsInput, from: Place, limit: number): ConversationRecordsResponse {
  const terms = buildFtsQuery(input.query ?? "").verifyTerms;
  const [since, until] = spanOf(input);
  const rows = prepare(`
    SELECT l.seq, l.id, l.entry_id, l.timestamp_ms, l.key, l.title, l.subtitle, l.url, l.icon_kind
    FROM search_entities l
    WHERE l.conversation_id = ? AND ${isWrittenLink("l")}
      AND (l.seq < ? OR (l.seq = ? AND l.id < ?)) AND l.timestamp_ms >= ? AND l.timestamp_ms < ?
      AND NOT EXISTS (
        SELECT 1 FROM search_entities later
        WHERE later.key = l.key AND later.kind = l.kind AND later.conversation_id = l.conversation_id AND ${isWrittenLink("later")}
          AND later.seq > l.seq AND later.timestamp_ms < ?
      )
    ORDER BY l.seq DESC, l.id DESC`).iterate(input.conversationId, from.seq, from.seq, from.id, since, until, until);

  type Row = {
    seq: number;
    id: number;
    entry_id: string;
    timestamp_ms: number;
    key: string;
    title: string;
    subtitle: string;
    url: string;
    icon_kind: string | null;
  };
  return page<Row>(rows, limit, (row): LinkRecord | undefined => {
    if (terms.length > 0 && !matchesAllTerms(entityHaystack(row.key, row.title, row.subtitle, row.url, row.icon_kind), terms)) return undefined;
    return {
      kind: "link",
      seq: row.seq,
      entryId: row.entry_id,
      timestampMs: row.timestamp_ms,
      url: row.url,
      title: row.title || row.url,
      host: URL.parse(row.url)?.hostname.replace(/^www\./, "") ?? row.subtitle,
      ...(row.icon_kind ? { iconKind: row.icon_kind } : {}),
    };
  });
}

export function conversationRecords(index: SearchIndex, input: ConversationRecordsInput): ConversationRecordsResponse {
  const indexing = index.progress();
  return { ...pageOf((sql) => index.statement(sql), input), ...(indexing ? { indexing } : {}) };
}

function pageOf(prepare: Prepare, input: ConversationRecordsInput): ConversationRecordsResponse {
  const from = placeOf(input.cursor);
  const limit = Math.max(1, Math.min(PAGE_MAX, Math.floor(input.limit ?? PAGE)));
  switch (input.kind) {
    case "message":
      return messageRecords(prepare, input, from, limit);
    case "media":
    case "file":
      return fileRecords(prepare, input, from, limit);
    case "link":
      return linkRecords(prepare, input, from, limit);
  }
}
