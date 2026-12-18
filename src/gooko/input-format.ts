// Server-side formatting, key-marker tagging, and projection stripping for structured conversation inputs (P2).
// D9: owner chat carries zero markers; non-chat prompt inputs carry only `<!--gooko:cmd <key>-->` (no JSON in body).
// D10: stored entry JSON stays untouched; projection attaches `from`/`details`/`answers` and strips markers before send.
// D11: decision answers are formatted into model-facing text on the server from structured `AnswerItem[]`.

import type { ClientLanguage } from "../client-errors.ts";
import type { AnswerItem, EntryFrom, InputDetails, InputIntent, InputOrigin, QueuedSender } from "../protocol.ts";

/** Leading key-only marker attached to non-chat prompt commands sent to Pi (`<!--gooko:cmd <key>-->`). */
const CMD_KEY_RE = /^\s*<!--gooko:cmd\s+([^\s>]+)\s*-->\r?\n?/;
/** Model-facing `[From assistant X]` prefix added to peer assistant prompts, stripped on projection when `from` carries the sender. */
const ASSISTANT_PREFIX_RE = /^\[From assistant\s+([^\]]+)\]\r?\n/;

/** Prepends the minimal key-only marker to a non-chat prompt body (no JSON in text). */
export function formatCommandKeyMarker(key: string, body: string): string {
  const safeKey = key.replace(/[\s<>]+/g, "");
  return `<!--gooko:cmd ${safeKey}-->\n${body}`;
}

/** Extracts the command key from a leading `<!--gooko:cmd <key>-->` marker, if present. */
export function parseCommandKeyMarker(raw: string): string | undefined {
  const match = CMD_KEY_RE.exec(raw);
  return match?.[1] || undefined;
}

/** Strips any leading `<!--gooko:cmd <key>-->` marker from a prompt or message body. */
export function stripCommandKeyMarker(raw: string): string {
  return raw.replace(CMD_KEY_RE, "");
}

/** Whether a prompt body begins with the `[From assistant X]\n` model-facing peer prefix. */
export function hasAssistantPrefix(raw: string): boolean {
  return ASSISTANT_PREFIX_RE.test(raw);
}

/** Strips the `[From assistant X]\n` model-facing prefix from a peer assistant prompt body. */
export function stripAssistantPrefix(raw: string): string {
  return raw.replace(ASSISTANT_PREFIX_RE, "");
}

/** Formats a peer assistant prompt body for Pi (`[From assistant Name]\n...` when `includeAssistantPrefix` is set). */
export function formatPeerPromptBody(body: string, assistantName: string, includeAssistantPrefix?: boolean): string {
  const clean = stripAssistantPrefix(stripCommandKeyMarker(body));
  return includeAssistantPrefix ? `[From assistant ${assistantName}]\n${clean}` : clean;
}

/** Formats structured decision answers into concise model-facing text in the person's interface language (D11). */
export function formatAnswerForModel(answers: readonly AnswerItem[], note?: string, language?: ClientLanguage | string): string {
  const en = !language?.startsWith("zh");
  const valid = answers.filter((item) => item.question.trim() && item.answer.trim());
  if (valid.length === 0) return note?.trim() ?? "";

  const formatLine = (it: AnswerItem): string => {
    const topic = it.header && it.header !== it.question ? (en ? `${it.header} (${it.question})` : `${it.header}（${it.question}）`) : it.question;
    return en ? `${topic}: ${it.answer}` : `${topic}：${it.answer}`;
  };

  const body =
    valid.length === 1
      ? en
        ? `Replied: ${formatLine(valid[0]!)}`
        : `已回复 ${formatLine(valid[0]!)}`
      : en
        ? `Replied:\n${valid.map((it) => `- ${formatLine(it)}`).join("\n")}`
        : `已回复以上问题：\n${valid.map((it) => `- ${formatLine(it)}`).join("\n")}`;

  const extra = note?.trim();
  return extra ? `${body}\n\n${extra}` : body;
}

/** Default human-readable label for a system/non-owner intent when no richer `details` exist (D21 fallback). */
export function defaultIntentLabel(intent: InputIntent): string {
  switch (intent) {
    case "job":
      return "Background command";
    case "pr_follow":
      return "PR follow-up";
    case "handover":
      return "Task handed over";
    case "secret_resume":
      return "Secret";
    case "notes_wake":
      return "Notes";
    case "greet":
      return "Greeting";
    case "peer":
      return "Assistant";
    default:
      return "System";
  }
}

/** Builds a `QueuedSender` view for queue/handoff/eyebrow rendering from structured `origin`/`intent`/`details`. */
export function senderFromInput(
  origin: InputOrigin,
  intent: InputIntent,
  details?: InputDetails,
  conversationId = "",
  fallbackName?: string,
): QueuedSender | undefined {
  if (intent === "chat" || intent === "answer") return undefined;
  if (origin.startsWith("assistant:")) {
    const convId = details?.kind === "peer" ? details.conversationId : origin.slice("assistant:".length);
    const id = details?.kind === "peer" ? details.assistantId : convId;
    const name = details?.kind === "peer" ? details.name : fallbackName || id;
    return { kind: "assistant", id, conversationId: convId, name };
  }
  const id =
    intent === "job" ? "jobs" : intent === "pr_follow" ? "pr-follow" : intent === "handover" ? "task-handover" : intent === "secret_resume" ? "secret" : intent;
  return { kind: "system", id, conversationId, name: fallbackName || defaultIntentLabel(intent) };
}

/** Builds `ProjectedEntry.from` from stored `origin`, `intent`, and optional `details`. Omitted for plain owner chat. */
export function entryFromOf(
  origin: InputOrigin | null | undefined,
  intent: InputIntent | null | undefined,
  details?: InputDetails,
  resolvePeer?: (conversationId: string) => { readonly id: string; readonly name: string } | undefined,
): EntryFrom | undefined {
  const effectiveOrigin: InputOrigin = origin ?? "owner";
  const effectiveIntent: InputIntent = intent ?? "chat";
  if (effectiveOrigin === "owner" && effectiveIntent === "chat") return undefined;
  if (effectiveOrigin.startsWith("assistant:")) {
    const convId = details?.kind === "peer" ? details.conversationId : effectiveOrigin.slice("assistant:".length);
    const resolved = details?.kind === "peer" ? { id: details.assistantId, name: details.name } : resolvePeer?.(convId);
    return {
      origin: effectiveOrigin,
      intent: effectiveIntent,
      id: resolved?.id ?? convId,
      conversationId: convId,
      name: resolved?.name ?? convId,
    };
  }
  if (effectiveIntent === "answer") {
    return { origin: "owner", intent: "answer" };
  }
  return {
    origin: effectiveOrigin,
    intent: effectiveIntent,
    name: defaultIntentLabel(effectiveIntent),
  };
}

/** Extracts `commandKey` from a Pi entry: `<!--gooko:cmd <key>-->` on user messages or `details.commandKey` on custom messages. */
export function extractEntryCommandKey(entry: unknown): string | undefined {
  if (!entry || typeof entry !== "object") return undefined;
  const e = entry as { type?: unknown; details?: { commandKey?: unknown }; message?: { role?: unknown; content?: unknown } };
  if (e.type === "custom_message") {
    return typeof e.details?.commandKey === "string" && e.details.commandKey.trim() ? e.details.commandKey.trim() : undefined;
  }
  if (e.type === "message" && e.message?.role === "user") {
    const content = e.message.content;
    if (typeof content === "string") return parseCommandKeyMarker(content);
    if (Array.isArray(content)) {
      for (const part of content) {
        if (part && typeof part === "object" && (part as { type?: unknown }).type === "text" && typeof (part as { text?: unknown }).text === "string") {
          return parseCommandKeyMarker((part as { text: string }).text);
        }
      }
    }
  }
  return undefined;
}
