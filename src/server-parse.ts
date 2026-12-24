// Wire-message parsing and validation for incoming WebSocket client frames (`src/server.ts`).

import { METHOD_ACCESS } from "./access.ts";
import { FILE_ID_RE, MAX_MESSAGE_FILES } from "./files/types.ts";
import type { AnswerItem, ClientMessage, Command, DevicePlatform, FileInputSpec, RequestMethod, SubscribeSpec } from "./protocol.ts";
import { parsePresenceState } from "./push/triggers.ts";
import { parseQuote } from "./shared/message-quote.ts";

/** Every request the app may make (METHOD_ACCESS lists each one with who may call it). */
const REQUEST_METHODS: ReadonlySet<string> = new Set(Object.keys(METHOD_ACCESS));

export const isString = (value: unknown, max = 100_000): value is string => typeof value === "string" && value.length <= max;
const isClientKey = (value: unknown): value is string => typeof value === "string" && value.length >= 1 && value.length <= 100 && !/[\s<>]/.test(value);
const DEVICE_PLATFORMS = new Set<DevicePlatform>(["macos", "ios", "android", "windows", "linux", "web", "unknown"]);
const parsePlatform = (value: unknown): DevicePlatform | undefined =>
  typeof value === "string" && DEVICE_PLATFORMS.has(value as DevicePlatform) ? (value as DevicePlatform) : undefined;

export function parseFileInputs(raw: unknown): FileInputSpec[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > MAX_MESSAGE_FILES) return undefined;
  const out: FileInputSpec[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
    const obj = item as Record<string, unknown>;
    if (!isString(obj.id, 64) || !FILE_ID_RE.test(obj.id)) return undefined;
    if (obj.name !== undefined && (!isString(obj.name, 256) || !obj.name.trim())) return undefined;
    if (seen.has(obj.id)) continue;
    seen.add(obj.id);
    const name = typeof obj.name === "string" ? obj.name.trim() : undefined;
    out.push(name ? { id: obj.id, name } : { id: obj.id });
  }
  return out;
}

function parseAnswerItems(raw: unknown): AnswerItem[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 32) return undefined;
  const out: AnswerItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
    const o = item as Record<string, unknown>;
    if (!isString(o.question, 400) || !o.question.trim() || !isString(o.answer, 2000) || !o.answer.trim()) return undefined;
    if (o.header !== undefined && !isString(o.header, 40)) return undefined;
    if (o.skipped !== undefined && typeof o.skipped !== "boolean") return undefined;
    const header = typeof o.header === "string" && o.header.trim() ? o.header.trim() : undefined;
    out.push({
      ...(header ? { header } : {}),
      question: o.question.trim(),
      answer: o.answer.trim(),
      ...(typeof o.skipped === "boolean" ? { skipped: o.skipped } : {}),
    });
  }
  return out;
}

function parseCommand(value: unknown): Command | undefined {
  const command = value as {
    type?: unknown;
    message?: unknown;
    fileIds?: unknown;
    quote?: unknown;
    request?: unknown;
    answers?: unknown;
    note?: unknown;
    next?: unknown;
  } | null;
  if (!command || typeof command !== "object") return undefined;
  if (command.type === "abort") return { type: "abort" };
  if (command.type === "answer") {
    if (!isString(command.request, 200) || !command.request.trim()) return undefined;
    const answers = parseAnswerItems(command.answers);
    if (!answers) return undefined;
    if (command.note !== undefined && !isString(command.note, 4000)) return undefined;
    const note = typeof command.note === "string" && command.note.trim() ? command.note.trim() : undefined;
    return { type: "answer", request: command.request.trim(), answers, ...(note ? { note } : {}) };
  }
  if ((command.type === "prompt" || command.type === "steer" || command.type === "follow_up") && isString(command.message, 1_000_000)) {
    const fileIds = command.fileIds === undefined ? undefined : parseFileInputs(command.fileIds);
    if (command.fileIds !== undefined && !fileIds) return undefined;
    const quote = parseQuote(command.quote);
    if (command.quote !== undefined && !quote) return undefined;
    // A tapped quick reply (`Dock.next`): only a prompt names one.
    if (command.next !== undefined && (command.type !== "prompt" || !isString(command.next, 200) || !command.next)) return undefined;
    if (command.message.trim() || (fileIds && fileIds.length > 0)) {
      const next = typeof command.next === "string" ? { next: command.next } : {};
      return { type: command.type, message: command.message, ...(fileIds?.length ? { fileIds } : {}), ...(quote ? { quote } : {}), ...next };
    }
  }
  return undefined;
}

function parseSubscribeSpec(raw: unknown): SubscribeSpec | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (!isString(obj.conversation, 200)) return undefined;
  let since: { readonly seq: number; readonly entryId: string; readonly mediaRev?: number } | undefined;
  if (obj.since !== undefined) {
    if (!obj.since || typeof obj.since !== "object" || Array.isArray(obj.since)) return undefined;
    const s = obj.since as Record<string, unknown>;
    if (!Number.isSafeInteger(s.seq) || Number(s.seq) <= 0 || !isString(s.entryId, 200)) return undefined;
    if (s.mediaRev !== undefined && (!Number.isSafeInteger(s.mediaRev) || Number(s.mediaRev) < 0)) return undefined;
    since = {
      seq: Number(s.seq),
      entryId: s.entryId,
      ...(typeof s.mediaRev === "number" ? { mediaRev: s.mediaRev } : {}),
    };
  }
  return since ? { conversation: obj.conversation, since } : { conversation: obj.conversation };
}

/** The message if it has the expected shape, otherwise undefined. */
export function parseMessage(data: unknown): ClientMessage | undefined {
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(String(data));
  } catch {
    return undefined;
  }
  if (!value || typeof value !== "object") return undefined;
  switch (value.t) {
    case "machine":
      return isString(value.token, 200) && typeof value.on === "boolean" ? { t: "machine", token: value.token, on: value.on } : undefined;
    case "hello": {
      if (!isString(value.token, 200)) return undefined;
      const platform = parsePlatform(value.platform);
      if (value.platform !== undefined && !platform) return undefined;
      const subscribe = value.subscribe === undefined ? undefined : parseSubscribeSpec(value.subscribe);
      if (value.subscribe !== undefined && !subscribe) return undefined;
      const language = isString(value.language, 35) ? value.language : undefined;
      const protocol = typeof value.protocol === "number" && Number.isInteger(value.protocol) && value.protocol >= 0 ? value.protocol : undefined;
      const state = parsePresenceState(value.state);
      const conversationId = isString(value.conversationId, 200) && value.conversationId.trim() ? value.conversationId.trim() : undefined;
      const canNotify = typeof value.canNotify === "boolean" ? value.canNotify : undefined;
      // Empty from an app that holds no credential: it still says the app knows the field.
      const localSecret = isString(value.localSecret, 200) ? value.localSecret : undefined;
      // Checked against Intl where it is kept (src/time-zone.ts); a zone that is not known is ignored, not refused.
      const timeZone = isString(value.timeZone, 100) ? value.timeZone : undefined;
      return {
        t: "hello",
        token: value.token,
        ...(platform ? { platform } : {}),
        ...(subscribe ? { subscribe } : {}),
        ...(language ? { language } : {}),
        ...(protocol !== undefined ? { protocol } : {}),
        ...(state ? { state } : {}),
        ...(conversationId ? { conversationId } : {}),
        ...(canNotify !== undefined ? { canNotify } : {}),
        ...(localSecret !== undefined ? { localSecret } : {}),
        ...(timeZone !== undefined ? { timeZone } : {}),
      };
    }
    case "pair":
      return isString(value.code, 32) && isString(value.name, 200) ? { t: "pair", code: value.code, name: value.name } : undefined;
    case "pair_code":
      return isString(value.sid, 64) && isString(value.share, 64) ? { t: "pair_code", sid: value.sid, share: value.share } : undefined;
    case "pair_proof":
      return isString(value.proof, 128) && isString(value.name, 200) ? { t: "pair_proof", proof: value.proof, name: value.name } : undefined;
    case "pair_local":
      return isString(value.secret, 200) && isString(value.name, 200) ? { t: "pair_local", secret: value.secret, name: value.name } : undefined;
    case "subscribe": {
      const spec = parseSubscribeSpec(value);
      return spec ? { t: "subscribe", ...spec } : undefined;
    }
    case "unsubscribe":
      return isString(value.conversation, 200) ? { t: "unsubscribe", conversation: value.conversation } : undefined;
    case "history":
      return isString(value.conversation, 200) &&
        Number.isSafeInteger(value.beforeSeq) &&
        Number(value.beforeSeq) >= 0 &&
        (value.limit === undefined || (Number.isSafeInteger(value.limit) && Number(value.limit) >= 1 && Number(value.limit) <= 200))
        ? {
            t: "history",
            conversation: value.conversation,
            beforeSeq: Number(value.beforeSeq),
            limit: value.limit === undefined ? undefined : Number(value.limit),
          }
        : undefined;
    case "command": {
      const command = parseCommand(value.command);
      return isClientKey(value.key) && isString(value.conversation, 200) && command
        ? { t: "command", key: value.key, conversation: value.conversation, command, ...(isString(value.language, 35) ? { language: value.language } : {}) }
        : undefined;
    }
    case "request":
      return isClientKey(value.key) &&
        isString(value.method, 40) &&
        REQUEST_METHODS.has(value.method) &&
        value.params &&
        typeof value.params === "object" &&
        !Array.isArray(value.params)
        ? {
            t: "request",
            key: value.key,
            method: value.method as RequestMethod,
            params: value.params as Record<string, unknown>,
            ...(isString(value.language, 35) ? { language: value.language } : {}),
          }
        : undefined;
    default:
      return undefined;
  }
}
