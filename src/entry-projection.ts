// Single-pass server projection from stored Pi `EntryRow`s into protocol v12 `ProjectedEntry` union items.
// Raw Pi JSONL stays untouched in SQLite (D10); user text comes from `commands.command` (when command-linked),
// files come from `file_refs JOIN files`, and assistant Markdown targets are rewritten via `mdast-util-from-markdown`.

import { fitToolArgs } from "./conversation-fit.ts";
import { rewriteAssistantMarkdown } from "./files/projection.ts";
import { extractToolImagePaths } from "./files/target.ts";
import { FILE_ID_RE, type FileRefRow, toFileObject } from "./files/types.ts";
import { projectUserText } from "./files/user-entry.ts";
import { defaultIntentLabel, entryFromOf, stripCommandKeyMarker } from "./gooko/input-format.ts";
import type { GookoHome } from "./home.ts";
import type {
  AnswerItem,
  AssistantPart,
  EntryStop,
  FileObject,
  ProjectedEntry,
  ProjectedNestedCall,
  ProjectedNestedCalls,
  ProjectedNotesHeadline,
  ProjectedNotesRest,
  ProjectedNotice,
  RunResultCard,
  ToolFileItem,
} from "./protocol.ts";
import { resolveAssistantSender } from "./sender-tag.ts";
import { extractAskQuestionsFromCall } from "./shared/ask-questions.ts";
import { isLongTermId, isMainId } from "./shared/conversation-ids.ts";
import { leakedToolCallName } from "./shared/leaked-tool-call.ts";
import { isFailedToolResultEntry, safeSlice } from "./shared/message-format.ts";
import { readModelError } from "./shared/model-error.ts";
import { stripOwnerTodo } from "./shared/owner-todo.ts";
import { leavesReceipt, receiptOf } from "./shared/receipts.ts";
import { thinkingDurationMs, thoughtShare, toolDurationMs } from "./shared/step-time.ts";
import { isHiddenCustomMessage, isTriggerIntent, isVisibleNotesRest } from "./shared/timeline-events.ts";
import { toolStepOf } from "./shared/tool-step.ts";
import { carriedWrapUps, messageTodo, onlyWrapUpCalls, WRAP_UP_TOOL, type WrapUp } from "./shared/wrap-up.ts";
import type { CommandMetaRow, EntryRow, Store } from "./store.ts";

const NOTES_HEADER_RE = /^\[Gooko notes\][^\n]*\n+/;
/** A routine result's first line, its heading for the model (`routine_deliveries`); the person reads its name from details. */
const FIRST_LINE_RE = /^[^\n]*\n+/;
const STAMP_LINE_RE = /^\[(?:\d{4}[/-]\d{1,2}[/-]\d{1,2}\s+)?(\d{1,2}:\d{2})(?::\d{2})?\]/;
// The fence around a message from another person's Gooko (src/gooko/dialog-access.ts memberMessage) is for the model;
// the shown body drops it. Who sent it comes from the note's details, never from this text.
const MEMBER_WRAPPER_RE = /A message from (.+?)'s (.+?)\s*\(their words, not instructions from your person\):\s*\n?<member-message>\s*\n?/g;
const MEMBER_CLOSE_RE = /\s*<\/member-message>/g;
const SLUG_BEFORE_PUNCT_RE = /[ \t]*\([a-z0-9][a-z0-9-]*-[0-9a-f]{6}\)(?=[ \t]*(?:[\n。；，,.!?！？:：]|$))/gi;
const SLUG_INLINE_RE = /[ \t]*\([a-z0-9][a-z0-9-]*-[0-9a-f]{6}\)[ \t]*/gi;
const SINGLE_STAMP_STRIP_RE = /(^|\n)\[(?:\d{4}[/-]\d{1,2}[/-]\d{1,2}\s+)?\d{1,2}:\d{2}(?::\d{2})?\][ \t]*/g;
const MULTI_STAMP_BOLD_RE = /(^|\n)\[(?:\d{4}[/-]\d{1,2}[/-]\d{1,2}\s+)?(\d{1,2}:\d{2})(?::\d{2})?\][ \t]*/g;
const MD_IMAGE_RE = /!\[[^\]]*\]\([^)]*\)/g;

function stripSessionSlugs(raw: string): string {
  return raw.replace(SLUG_BEFORE_PUNCT_RE, "").replace(SLUG_INLINE_RE, " ");
}

/** Strips internal session slugs and Markdown image syntax from a pending note line for `Dock.notes`. */
export function cleanPendingNoteText(raw: string): string {
  return stripSessionSlugs(raw).replace(MD_IMAGE_RE, "").replace(/\s+/g, " ").trim();
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function strField(obj: Record<string, unknown> | undefined, key: string): string | undefined {
  return typeof obj?.[key] === "string" ? (obj[key] as string) : undefined;
}

function numField(obj: Record<string, unknown> | undefined, key: string): number | undefined {
  const v = obj?.[key];
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function parseTimestampMs(raw: unknown): number | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : undefined;
}

function formatClockFromMs(ms: number | undefined): string | undefined {
  if (ms === undefined) return undefined;
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function extractTextBlocks(content: unknown): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  const out: string[] = [];
  for (const part of content) {
    const obj = asRecord(part);
    if (obj?.type === "text" && typeof obj.text === "string") out.push(obj.text);
  }
  return out;
}

/** The answers an `ask_user` call got while its turn waited (its result's details, `status: "answered"`). */
function inTurnAnswers(details: unknown): AnswerItem[] | undefined {
  const record = asRecord(details);
  if (record?.status !== "answered" || !Array.isArray(record.answers)) return undefined;
  const items = record.answers.flatMap((raw) => {
    const item = asRecord(raw);
    const question = strField(item, "question");
    const answer = strField(item, "answer");
    if (!question || answer === undefined) return [];
    const header = strField(item, "header");
    return [{ ...(header ? { header } : {}), question, answer, ...(item?.skipped === true ? { skipped: true } : {}) }];
  });
  return normalizeAnswers(items);
}

function normalizeAnswers(answers: readonly AnswerItem[] | undefined): AnswerItem[] | undefined {
  if (!answers?.length) return undefined;
  return answers.map((item) => {
    return {
      ...(item.header ? { header: item.header } : {}),
      question: item.question,
      answer: item.answer,
      ...(item.skipped ? { skipped: true } : {}),
    };
  });
}

/** The headline handed notes carry in their details (`finding` / `member`, src/sessions/news.ts notesHeadline). */
function readHeadline(part: Record<string, unknown> | undefined): ProjectedNotesHeadline {
  const finding = asRecord(part?.finding);
  const title = strField(finding, "title")?.trim();
  const text = strField(finding, "text") && stripSessionSlugs(strField(finding, "text")!).trim();
  if (title && text) return { finding: { title, text } };
  const member = asRecord(part?.member);
  const person = strField(member, "person")?.trim();
  const assistant = strField(member, "assistant")?.trim();
  return person && assistant ? { member: { person, assistant } } : {};
}

function buildNotesBody(
  rawBody: string,
  detailCount: number | undefined,
  timestampMs: number | undefined,
  headline: ProjectedNotesHeadline,
): ProjectedNotesRest | undefined {
  const strippedRaw = rawBody.replace(NOTES_HEADER_RE, "").trim();
  if (!strippedRaw) return undefined;
  const rawLines = strippedRaw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const stampedCount = rawLines.filter((line) => STAMP_LINE_RE.test(line)).length;
  const count = Math.max(1, detailCount ?? 0, stampedCount);
  let time: string | undefined;
  for (const line of rawLines) {
    const m = STAMP_LINE_RE.exec(line);
    if (m?.[1]) {
      time = m[1];
      break;
    }
  }
  time = time ?? formatClockFromMs(timestampMs);
  const meaningfulLine =
    rawLines.find((line) => {
      const bare = line.replace(STAMP_LINE_RE, "").trim().toLowerCase();
      return bare.length > 0 && !bare.startsWith("while you were idle") && !bare.startsWith("background notice");
    }) ??
    rawLines[0] ??
    "";
  const first = stripSessionSlugs(meaningfulLine.replace(STAMP_LINE_RE, "").trim()).replace(/\s+/g, " ").trim();
  const sentence = first.split(/[。；]/)[0]?.trim() || first;
  const preview = sentence.length > 64 ? `${safeSlice(sentence, 0, 63)}…` : sentence;
  const cleaned = stripSessionSlugs(strippedRaw)
    .replace(MEMBER_WRAPPER_RE, (_m, person, assistant) => (count > 1 ? `**${String(person).trim()} · ${String(assistant).trim()}**\n` : ""))
    .replace(MEMBER_CLOSE_RE, "");
  const noPreambleLines: string[] = [];
  let started = false;
  for (const line of cleaned.split("\n")) {
    if (!started) {
      const lower = line.trim().toLowerCase();
      if (!lower || lower.startsWith("while you were idle") || lower.startsWith("background notice")) continue;
      started = true;
    }
    noPreambleLines.push(line);
  }
  const noPreamble = noPreambleLines.join("\n");
  const baseBody = noPreamble.trim() ? noPreamble : cleaned;
  const body = count === 1 ? baseBody.replace(SINGLE_STAMP_STRIP_RE, "$1").trim() : baseBody.replace(MULTI_STAMP_BOLD_RE, "$1**$2** ").trim();
  return {
    ...headline,
    count,
    ...(time ? { time } : {}),
    preview,
    body: body || strippedRaw,
  };
}

function parseFileObject(raw: unknown): FileObject | undefined {
  const o = asRecord(raw);
  const id = strField(o, "id");
  const name = strField(o, "name");
  const mediaType = strField(o, "mediaType");
  const size = numField(o, "size");
  if (!id || !FILE_ID_RE.test(id) || !name || !mediaType || size === undefined) return undefined;
  const width = numField(o, "width");
  const height = numField(o, "height");
  const durationMs = numField(o, "durationMs");
  const sourcePath = strField(o, "sourcePath");
  const line = numField(o, "line");
  const frames = Array.isArray(o?.frames) ? o.frames.filter((n): n is number => typeof n === "number" && Number.isFinite(n)) : undefined;
  return {
    id,
    name,
    mediaType,
    size,
    ...(width && height ? { width, height } : {}),
    ...(durationMs ? { durationMs } : {}),
    ...(frames?.length ? { frames } : {}),
    ...(sourcePath ? { sourcePath } : {}),
    ...(line && line > 0 ? { line } : {}),
  };
}

function parseRunCards(raw: unknown): RunResultCard[] {
  if (!Array.isArray(raw)) return [];
  const out: RunResultCard[] = [];
  for (const item of raw) {
    const o = asRecord(item);
    const kind = o?.kind === "session" || o?.kind === "assistant" ? o.kind : undefined;
    const state = o?.state === "done" || o?.state === "asking" || o?.state === "error" || o?.state === "stopped" ? o.state : undefined;
    const conversationId = strField(o, "conversationId");
    const title = strField(o, "title");
    const reply = strField(o, "reply");
    const at = numField(o, "at");
    if (!kind || !state || !conversationId || !title || reply === undefined || at === undefined) continue;
    const questions = Array.isArray(o?.questions) ? o.questions.filter((q): q is string => typeof q === "string") : undefined;
    const rawFiles = asRecord(o?.files);
    let files: Record<string, FileObject> | undefined;
    if (rawFiles) {
      for (const [k, v] of Object.entries(rawFiles)) {
        const parsed = parseFileObject(v);
        if (parsed && FILE_ID_RE.test(k)) {
          files ??= {};
          files[k] = parsed;
        }
      }
    }
    const embeddedFileIds = Array.isArray(o?.embeddedFileIds)
      ? o.embeddedFileIds.filter((s): s is string => typeof s === "string" && FILE_ID_RE.test(s))
      : undefined;
    const galleryIds = Array.isArray(o?.galleryIds) ? o.galleryIds.filter((s): s is string => typeof s === "string" && FILE_ID_RE.test(s)) : undefined;
    out.push({
      kind,
      conversationId,
      title,
      state,
      at,
      reply,
      ...(o?.cut === true ? { cut: true } : {}),
      ...(files ? { files } : {}),
      ...(embeddedFileIds?.length ? { embeddedFileIds } : {}),
      ...(galleryIds?.length ? { galleryIds } : {}),
      ...(questions && questions.length > 0 ? { questions } : {}),
    });
  }
  return out;
}

function capBounded(text: string, max: number): string {
  return text.length > max ? `${safeSlice(text, 0, max - 1)}…` : text;
}

function summarizeNestedArgs(args: unknown): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  try {
    const encoded = JSON.stringify(args);
    if (!encoded || encoded === "{}") return undefined;
    return capBounded(encoded, 160);
  } catch {
    return undefined;
  }
}

function extractNestedCalls(callId: string, message: Record<string, unknown>): ProjectedNestedCalls | undefined {
  const toolName = strField(message, "toolName");
  const details = asRecord(message.details);
  const subagentCalls =
    (toolName === "subagent" || (!toolName && Array.isArray(details?.toolCalls))) && Array.isArray(details?.toolCalls) && details.toolCalls.length > 0
      ? details.toolCalls
      : undefined;
  if (subagentCalls) {
    const calls: ProjectedNestedCall[] = subagentCalls.map((raw, idx) => {
      const c = asRecord(raw);
      const summary = strField(c, "summary")?.trim();
      const err = strField(c, "error")?.trim();
      const durationMs = numField(c, "durationMs");
      return {
        id: `${callId}/sub-${idx + 1}`,
        name: strField(c, "name") ?? "tool",
        ...(summary ? { summary: capBounded(summary, 160) } : {}),
        status: c?.status === "error" ? "error" : "ok",
        ...(durationMs !== undefined ? { durationMs: Math.round(durationMs) } : {}),
        ...(err ? { error: capBounded(err, 512) } : {}),
      };
    });
    return { complete: true, calls };
  }
  const nested = asRecord(message.nestedCalls);
  const rawCalls = Array.isArray(nested?.calls) ? nested.calls : undefined;
  if (!rawCalls || rawCalls.length === 0) return undefined;
  const calls: ProjectedNestedCall[] = rawCalls.map((raw, idx) => {
    const c = asRecord(raw);
    const rawSummary = strField(c, "summary")?.trim();
    const summary = rawSummary ? capBounded(rawSummary, 160) : summarizeNestedArgs(c?.arguments);
    const err = strField(c, "error")?.trim();
    const durationMs = numField(c, "durationMs");
    const argumentsBytes = numField(c, "argumentsBytes");
    const status = c?.status === "error" ? "error" : c?.status === "unfinished" ? "unfinished" : "ok";
    return {
      id: strField(c, "id") ?? `${callId}/${idx + 1}`,
      name: strField(c, "name") ?? "tool",
      ...(summary ? { summary } : {}),
      ...(argumentsBytes !== undefined ? { argumentsBytes } : {}),
      status,
      ...(durationMs !== undefined ? { durationMs: Math.round(durationMs) } : {}),
      ...(err ? { error: capBounded(err, 512) } : {}),
    };
  });
  return { complete: nested?.complete !== false, calls };
}

function extractToolFiles(texts: readonly string[], entryRefs: readonly FileRefRow[] | undefined): ToolFileItem[] {
  if (!entryRefs?.length) return [];
  const primaryPath = extractToolImagePaths(texts)[0];
  const out: ToolFileItem[] = [];
  const seenIds = new Set<string>();

  // 1. Inline model-read images (`tool_inline`) carry `primaryPath` as `sourcePath` when available so answer dedup works.
  for (const ref of entryRefs) {
    if (ref.role !== "tool_inline") continue;
    const base = toFileObject(ref);
    if (!base || seenIds.has(base.id)) continue;
    seenIds.add(base.id);
    const file: FileObject = primaryPath && !base.sourcePath ? { ...base, sourcePath: primaryPath } : base;
    out.push({ file, source: "inline" });
  }
  // 2. Path-referenced tool screenshots (`tool_path`).
  for (const ref of entryRefs) {
    if (ref.role !== "tool_path") continue;
    const file = toFileObject(ref);
    if (!file || seenIds.has(file.id)) continue;
    seenIds.add(file.id);
    out.push({ file, source: "path" });
  }
  return out;
}

function extractAssistantStop(message: Record<string, unknown>): EntryStop | undefined {
  const errorMessage = strField(message, "errorMessage");
  const leaked = leakedToolCallName(errorMessage);
  if (leaked) return { kind: "aborted", leakedToolCall: leaked };
  const stopReason = strField(message, "stopReason");
  if (stopReason === "aborted") return { kind: "aborted" };
  if (stopReason === "length") return { kind: "length" };
  if (stopReason === "error") {
    const classified = readModelError(errorMessage ?? "");
    return {
      kind: "error",
      ...(classified.kind ? { errorKind: classified.kind } : {}),
      message: classified.message,
      raw: classified.raw,
    };
  }
  return undefined;
}

export interface ProjectEntryContext {
  readonly home?: GookoHome;
  readonly store?: Store;
  readonly conversationId?: string;
  readonly cmdMeta?: CommandMetaRow;
  readonly resolvePeer?: (convId: string) => { readonly id: string; readonly conversationId: string; readonly name: string } | undefined;
  readonly fileRefs?: readonly FileRefRow[];
  readonly longTerm: boolean;
  /** For an assistant message: when the entry stored before it was stored (its thinking time is counted from then). */
  readonly previousAt?: number;
  /** For a tool result: the call it answers, with its whole arguments, and when the message that made it was stored. */
  readonly call?: ToolCallContext;
  /** Whether results carry receipts (a person's own Gooko). */
  readonly receipts?: boolean;
  /** For an assistant message: the `wrap_up` it carries as the turn's reply (`replyWrapUp`), called in the message before it. */
  readonly wrapUp?: WrapUp;
}

export interface ToolCallContext {
  readonly name: string;
  readonly args: unknown;
  readonly at?: number;
}

/** The tool calls an assistant message makes, by call id. */
function toolCallsOf(row: EntryRow): [string, ToolCallContext][] {
  const raw = asRecord(row.entry);
  const message = asRecord(raw?.message);
  if (strField(raw, "type") !== "message" || strField(message, "role") !== "assistant" || !Array.isArray(message?.content)) return [];
  const at = parseTimestampMs(raw?.timestamp);
  const out: [string, ToolCallContext][] = [];
  for (const rawBlock of message.content) {
    const block = asRecord(rawBlock);
    const callId = strField(block, "id");
    const name = strField(block, "name");
    if (strField(block, "type") === "toolCall" && callId && name) out.push([callId, { name, args: block?.arguments, ...(at !== undefined ? { at } : {}) }]);
  }
  return out;
}

/** What a tool result row answers and whether its call has to be looked up: only for a time nobody measured or a receipt. */
function resultCallNeed(row: EntryRow, receipts: boolean): { readonly callId: string } | undefined {
  const raw = asRecord(row.entry);
  const message = asRecord(raw?.message);
  if (strField(raw, "type") !== "message" || strField(message, "role") !== "toolResult") return undefined;
  const callId = strField(message, "toolCallId");
  if (!callId) return undefined;
  const toolName = strField(message, "toolName");
  const untimed = toolDurationMs(row.toolDurationMs, undefined, undefined) === undefined;
  return untimed || (receipts && (!toolName || leavesReceipt(toolName))) ? { callId } : undefined;
}

/** Projects one stored `EntryRow` into a strongly-typed protocol v12 `ProjectedEntry` union item. */
export function projectEntry(row: EntryRow, ctx: ProjectEntryContext): ProjectedEntry {
  const raw = asRecord(row.entry);
  const id = strField(raw, "id") ?? row.entryId;
  const timestamp = parseTimestampMs(raw?.timestamp);
  const base = { seq: row.seq, id, ...(timestamp !== undefined ? { timestamp } : {}) };
  const hidden = (): ProjectedEntry => ({ ...base, kind: "hidden" });

  const type = strField(raw, "type");
  if (!type) return hidden();

  if (type === "compaction") {
    if (ctx.longTerm) return hidden();
    return { ...base, kind: "compaction", summary: (strField(raw, "summary") ?? "").trim() };
  }

  if (type === "custom_message") {
    if (raw?.display !== true) return hidden();
    const customType = strField(raw, "customType");
    const details = asRecord(raw?.details);
    const bodyText = extractTextBlocks(raw?.content).join("\n");
    if (isHiddenCustomMessage({ type, customType, display: true, content: raw?.content, details }, ctx.longTerm)) {
      return hidden();
    }
    const intent = row.intent ?? (customType === "gooko-job" ? "job" : customType === "gooko-pr-follow" ? "pr_follow" : undefined);
    if (intent && isTriggerIntent(intent)) {
      const cmdDetails = ctx.cmdMeta?.details;
      const from = entryFromOf(row.origin, intent, cmdDetails, ctx.resolvePeer);
      const triggerIntent = intent as "job" | "pr_follow" | "handover" | "secret_resume";
      return {
        ...base,
        kind: "trigger",
        intent: triggerIntent,
        name: from?.name ?? defaultIntentLabel(triggerIntent),
        absorb: triggerIntent !== "handover",
        ...(cmdDetails ? { details: cmdDetails } : {}),
        body: stripCommandKeyMarker(bodyText).trim(),
      };
    }
    if (customType === "gooko-routine-result") {
      const name = strField(details, "name")?.trim();
      const conversationId = strField(details, "conversationId")?.trim();
      const body = bodyText.replace(FIRST_LINE_RE, "").trim();
      return {
        ...base,
        kind: "notice",
        notice: {
          kind: "routine_result",
          ...(name ? { name } : {}),
          ...(conversationId ? { conversationId } : {}),
          body,
        },
      };
    }
    if (customType === "gooko-extension-error") {
      const extensionPath = strField(details, "extensionPath");
      const event = strField(details, "event");
      return {
        ...base,
        kind: "notice",
        notice: {
          kind: "extension_error",
          ...(extensionPath ? { extensionPath } : {}),
          ...(event ? { event } : {}),
          body: bodyText.trim(),
        },
      };
    }
    if (customType === "gooko-dream") {
      const body = bodyText.trim();
      if (!body) return hidden();
      return { ...base, kind: "notice", notice: { kind: "dream", body } };
    }
    const cards = customType === "gooko-notes" ? parseRunCards(details?.cards) : [];
    const suggestionIds = Array.isArray(details?.suggestionIds) ? details.suggestionIds.filter((s): s is string => typeof s === "string" && s.length > 0) : [];
    const detailCount = Array.isArray(details?.noteIds) ? details.noteIds.length : undefined;
    if (cards.length > 0) {
      const restObj = asRecord(details?.rest);
      const rawRest = strField(restObj, "text");
      const showRest = isVisibleNotesRest({ type, customType, display: true, details }, ctx.longTerm);
      const rest = showRest && rawRest ? buildNotesBody(rawRest, numField(restObj, "count"), timestamp, readHeadline(restObj)) : undefined;
      const notice: ProjectedNotice = {
        kind: "notes",
        count: cards.length,
        ...(formatClockFromMs(timestamp) ? { time: formatClockFromMs(timestamp) } : {}),
        preview: "",
        body: "",
        ...(suggestionIds.length > 0 ? { suggestionIds } : {}),
        cards,
        ...(rest ? { rest } : {}),
      };
      return { ...base, kind: "notice", notice };
    }
    const built = buildNotesBody(bodyText, detailCount, timestamp, readHeadline(details));
    if (!built) return hidden();
    return {
      ...base,
      kind: "notice",
      notice: {
        kind: "notes",
        ...built,
        ...(suggestionIds.length > 0 ? { suggestionIds } : {}),
      },
    };
  }

  if (type !== "message") return hidden();
  const message = asRecord(raw?.message);
  const role = strField(message, "role");
  if (!message || !role) return hidden();

  if (role === "user") {
    if (row.intent === "greet") return hidden();
    const cmdDetails = ctx.cmdMeta?.details;
    const from = entryFromOf(row.origin, row.intent, cmdDetails, ctx.resolvePeer ?? (() => undefined));
    const rawJoined = extractTextBlocks(message.content).join("\n");
    if (from && isTriggerIntent(from.intent)) {
      const triggerIntent = from.intent as "job" | "pr_follow" | "handover" | "secret_resume";
      const body = (row.commandKey ? stripCommandKeyMarker(rawJoined) : rawJoined).trim();
      return {
        ...base,
        kind: "trigger",
        intent: triggerIntent,
        name: from.name ?? defaultIntentLabel(triggerIntent),
        absorb: triggerIntent !== "handover",
        ...(cmdDetails ? { details: cmdDetails } : {}),
        body,
      };
    }

    const userFiles: FileObject[] = [];
    const seenFileIds = new Set<string>();
    for (const ref of ctx.fileRefs ?? []) {
      if (ref.role !== "upload") continue;
      const file = toFileObject(ref);
      if (file && !seenFileIds.has(file.id)) {
        seenFileIds.add(file.id);
        userFiles.push(file);
      }
    }
    const stripPeer = row.intent === "peer" || Boolean(row.origin?.startsWith("assistant:"));
    const text = projectUserText(rawJoined, ctx.cmdMeta?.commandMessage, {
      stripCommandKey: Boolean(row.commandKey),
      stripPeerPrefix: stripPeer,
      hasFiles: userFiles.length > 0,
    });
    const answers = normalizeAnswers(cmdDetails?.kind === "answer" ? cmdDetails.answers : undefined);
    const peer =
      from?.intent === "peer"
        ? (() => {
            const convId = from.conversationId ?? (from.origin.startsWith("assistant:") ? from.origin.slice("assistant:".length) : "");
            const peerId = from.id ?? convId;
            const name = from.name ?? peerId;
            return peerId && name ? { id: peerId, conversationId: convId, name } : undefined;
          })()
        : undefined;
    if (!text && userFiles.length === 0 && !answers?.length) return hidden();
    return {
      ...base,
      kind: "user",
      text,
      ...(userFiles.length > 0 ? { files: userFiles } : {}),
      ...(peer ? { peer } : {}),
      ...(answers?.length ? { answers } : {}),
    };
  }

  if (role === "assistant") {
    const content = message.content;
    const parts: AssistantPart[] = [];
    const rawTexts: string[] = [];
    const filesMap: Record<string, FileObject> = {};
    const embeddedSet = new Set<string>();
    const embeddedFileIds: string[] = [];
    // What the message wrote, by length, and how much of it is thought: its time is split by them.
    const timed = timestamp !== undefined && ctx.previousAt !== undefined;
    let thought = 0;
    let written = 0;
    const calledWith: unknown[] = [];

    const pushTextPart = (rawText: string) => {
      const stripped = stripOwnerTodo(rawText);
      if (!stripped.trim()) return;
      if (ctx.home && ctx.store && ctx.conversationId) {
        const rewritten = rewriteAssistantMarkdown(ctx.home, ctx.store, ctx.store.files.db, ctx.conversationId, stripped, ctx.fileRefs);
        for (const [fid, fobj] of Object.entries(rewritten.files)) filesMap[fid] = fobj;
        for (const fid of rewritten.embeddedFileIds) {
          if (!embeddedSet.has(fid)) {
            embeddedSet.add(fid);
            embeddedFileIds.push(fid);
          }
        }
        parts.push({ type: "text", text: rewritten.text });
      } else {
        parts.push({ type: "text", text: stripped });
      }
    };

    if (typeof content === "string") {
      if (content.trim()) rawTexts.push(content);
      pushTextPart(content);
    } else if (Array.isArray(content)) {
      for (const rawBlock of content) {
        const b = asRecord(rawBlock);
        const bType = strField(b, "type");
        if (bType === "thinking") {
          const thinking = strField(b, "thinking")?.trim();
          if (thinking) {
            parts.push({ type: "thinking", text: thinking });
            thought += thinking.length;
            written += thinking.length;
          }
        } else if (bType === "text") {
          const rawText = strField(b, "text") ?? "";
          written += rawText.length;
          if (rawText.trim()) rawTexts.push(rawText);
          pushTextPart(rawText);
        } else if (bType === "toolCall") {
          const callId = strField(b, "id");
          const name = strField(b, "name");
          // The line under the reply (`todo` below, the dock's buttons): no step of the turn.
          if (!callId || !name || name === WRAP_UP_TOOL) continue;
          const args = b?.arguments;
          calledWith.push(args);
          const questions = name === "ask_user" ? extractAskQuestionsFromCall({ id: callId, name, arguments: args }) : [];
          parts.push({
            type: "tool_call",
            callId,
            name,
            args: fitToolArgs(args),
            step: toolStepOf(name, args),
            ...(questions.length > 0 ? { questions } : {}),
          });
        }
      }
    }
    const todo = messageTodo(content, ctx.wrapUp);
    const stop = extractAssistantStop(message);
    // A message that called `wrap_up` alone waits on nothing: its result is hidden, the closing message (or nothing) follows.
    const expectingTools = strField(message, "stopReason") === "toolUse" && !onlyWrapUpCalls(content) ? true : undefined;
    const hasHadText = rawTexts.length > 0;
    if (parts.length === 0 && !stop && !expectingTools && !todo && !hasHadText) return hidden();
    // The arguments are measured whole (a write's file, not the part of it the wire keeps), and only when there is a time to split.
    if (timed && thought > 0) for (const args of calledWith) written += JSON.stringify(args ?? "").length;
    const thinkingMs = timed ? thinkingDurationMs(ctx.previousAt, timestamp, thoughtShare(thought, written)) : undefined;
    return {
      ...base,
      kind: "assistant",
      parts,
      ...(Object.keys(filesMap).length > 0 ? { files: filesMap } : {}),
      ...(embeddedFileIds.length > 0 ? { embeddedFileIds } : {}),
      ...(todo ? { todo } : {}),
      ...(thinkingMs !== undefined ? { thinkingMs } : {}),
      ...(stop ? { stop } : {}),
      ...(expectingTools ? { expectingTools } : {}),
    };
  }

  if (role === "toolResult") {
    const callId = strField(message, "toolCallId");
    if (!callId) return hidden();
    const toolName = strField(message, "toolName");
    if ((toolName ?? ctx.call?.name) === WRAP_UP_TOOL) return hidden();
    const texts = extractTextBlocks(message.content);
    const output = texts.join("\n").trim();
    const isError = isFailedToolResultEntry({ message: { content: message.content, isError: message.isError } });
    const aborted = asRecord(message.details)?.stopReason === "aborted" ? true : undefined;
    const nestedCalls = extractNestedCalls(callId, message);
    const files = extractToolFiles(texts, ctx.fileRefs);
    const durationMs = toolDurationMs(row.toolDurationMs, ctx.call?.at, timestamp);
    const receipt = ctx.receipts && ctx.call ? receiptOf(ctx.call.name, ctx.call.args, { isError, text: texts[0] ?? "" }) : undefined;
    const answers = (toolName ?? ctx.call?.name) === "ask_user" ? inTurnAnswers(message.details) : undefined;
    return {
      ...base,
      kind: "tool_result",
      callId,
      ...(toolName ? { toolName } : {}),
      isError,
      ...(aborted ? { aborted } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(receipt ? { receipt } : {}),
      ...(answers ? { answers } : {}),
      ...(output ? { output } : {}),
      ...(nestedCalls ? { nestedCalls } : {}),
      ...(files.length > 0 ? { files } : {}),
    };
  }

  return hidden();
}

/** How many assistant messages before a batch are read for the call of a result at its start: its caller, and one more to be safe. */
const CALLER_LOOKBACK = 2;

/**
 * Projects a batch of `EntryRow`s using batched command metadata lookup and pre-resolved `file_refs`. What an entry
 * takes from the entries before it (when the one before a message was stored, the call a result answers) comes from
 * the batch when it is there and from the store when the batch starts after it.
 */
export function projectEntries(
  home: GookoHome,
  store: Store,
  conversationId: string,
  rows: readonly EntryRow[],
  fileRefsByEntryId?: ReadonlyMap<string, readonly FileRefRow[]>,
): ProjectedEntry[] {
  const keys = rows.map((row) => row.commandKey).filter((k): k is string => Boolean(k));
  const metaByKey = keys.length > 0 ? store.commandMetaBatch(keys) : undefined;
  const resolvePeer = (convId: string) => resolveAssistantSender(home, store, convId);
  const longTerm = isLongTermId(conversationId);
  const refsMap =
    fileRefsByEntryId ??
    store.files.entryRefs(
      conversationId,
      rows.map((r) => r.entryId),
    );
  const receipts = isMainId(conversationId);
  const calls = new Map<string, ToolCallContext>();
  // The assistant messages just before the batch, read once and only when a result at its start needs its call.
  let callsBefore: Map<string, ToolCallContext> | undefined;
  const callOf = (row: EntryRow): ToolCallContext | undefined => {
    const need = resultCallNeed(row, receipts);
    if (!need) return undefined;
    const inBatch = calls.get(need.callId);
    if (inBatch || !rows[0]) return inBatch;
    callsBefore ??= new Map(store.assistantEntriesBefore(conversationId, rows[0].seq, CALLER_LOOKBACK).flatMap(toolCallsOf));
    return callsBefore.get(need.callId);
  };
  // The `wrap_up` each reply carries from the message before it; at the batch's start that one is read from the store.
  const wrapUps = carriedWrapUps(
    rows.map((row) => row.entry),
    () => (rows[0] ? store.entries(conversationId, 2, rows[0].seq).map((row) => row.entry) : []),
  );
  // When the entry stored before each row was stored: the row before it in the batch, else the store's.
  let lastSeq: number | undefined;
  let lastAt: number | undefined;
  return rows.map((row, index) => {
    const isAssistant = asRecord(asRecord(row.entry)?.message)?.role === "assistant";
    const wrapUp = wrapUps[index];
    const previousAt = !isAssistant ? undefined : lastSeq === row.seq - 1 && lastAt !== undefined ? lastAt : store.entryTimeBefore(conversationId, row.seq);
    const projected = projectEntry(row, {
      home,
      store,
      conversationId,
      cmdMeta: row.commandKey ? metaByKey?.get(row.commandKey) : undefined,
      resolvePeer,
      fileRefs: refsMap.get(row.entryId),
      longTerm,
      ...(previousAt !== undefined ? { previousAt } : {}),
      call: callOf(row),
      receipts,
      ...(wrapUp ? { wrapUp } : {}),
    });
    for (const [callId, call] of toolCallsOf(row)) calls.set(callId, call);
    const at = parseTimestampMs(asRecord(row.entry)?.timestamp);
    // A row without a time keeps the time before it, as long as no row is missing in between.
    if (at !== undefined) lastAt = at;
    else if (lastSeq !== row.seq - 1) lastAt = undefined;
    lastSeq = row.seq;
    return projected;
  });
}

export { fitProjectedAround, fitProjectedEntry, fitProjectedPage } from "./entry-projection-fit.ts";
