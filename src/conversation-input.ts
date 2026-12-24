// Command input preparation, one-way Pi prompt rendering, and SQLite-backed queue recovery.
// Plain-text owner chat carries zero markers; inputs with files or a quote and non-chat inputs use `<!--gooko:cmd <key>-->`.

import type { CommandActor } from "./conversation-fit.ts";
import { formatFilesForPiPrompt } from "./files/user-entry.ts";
import {
  formatAnswerForModel,
  formatCommandKeyMarker,
  formatPeerPromptBody,
  senderFromInput,
  stripAssistantPrefix,
  stripCommandKeyMarker,
} from "./gooko/input-format.ts";
import type { GookoHome } from "./home.ts";
import type {
  AnswerItem,
  ClientContext,
  Command,
  FileObject,
  InputDetails,
  InputIntent,
  InputOrigin,
  MessageQuote,
  QueuedSender,
  ServerMessage,
} from "./protocol.ts";
import { quoteForModel } from "./shared/message-quote.ts";
import type { CommandRecordMeta } from "./store.ts";

export interface CommandInputMeta {
  readonly origin?: InputOrigin;
  readonly intent?: InputIntent;
  readonly details?: InputDetails;
  readonly sender?: QueuedSender;
  /** True when Pi should receive `[From assistant X]\n` before the peer prompt body. */
  readonly includeAssistantPrefix?: boolean;
  /** If true, refuse cleanly at delivery time (`not_running`) unless the conversation is currently running a turn. */
  readonly onlyIfRunning?: boolean;
  /** Refused rather than taking up again what its person finished, also when that is while it waits (they did not ask for it). */
  readonly onlyIfOpen?: boolean;
}

export interface PreparedCommand {
  readonly origin: InputOrigin;
  readonly intent: InputIntent;
  readonly details?: InputDetails;
  readonly sender?: QueuedSender;
  readonly answers?: readonly AnswerItem[];
  readonly files?: readonly FileObject[];
  readonly quote?: MessageQuote;
  /** Clean display text (without key marker or `[From assistant X]` prefix). */
  readonly displayText: string;
  /** Exact prompt text sent to Pi (before materialized file paths). Plain-text owner chat carries zero markers. */
  readonly piMessage: string;
  /** Exact raw prompt string sent to Pi (including one-way materialized file paths, zero `<!--gooko:files-->`). */
  readonly rawMessage: string;
  readonly includeAssistantPrefix?: boolean;
  readonly onlyIfRunning?: boolean;
  readonly onlyIfOpen?: boolean;
  readonly recordMeta: CommandRecordMeta;
}

export type MessageCommand = Exclude<Command, { readonly type: "abort" }>;

/** Resolves origin, intent, details, display text, and one-way Pi prompt string for a non-abort command. */
export function prepareCommandInput(
  home: Pick<GookoHome, "root" | "sessionsDir">,
  key: string,
  conversationId: string,
  command: MessageCommand,
  actor: CommandActor,
  client?: ClientContext,
  meta?: CommandInputMeta,
  resolvedFiles?: readonly FileObject[],
): PreparedCommand {
  if (command.type === "answer") {
    const displayText = formatAnswerForModel(command.answers, command.note, client?.language);
    const details: InputDetails = {
      kind: "answer",
      request: command.request,
      answers: command.answers,
      ...(command.note ? { note: command.note } : {}),
    };
    const piMessage = formatCommandKeyMarker(key, displayText);
    return {
      origin: "owner",
      intent: "answer",
      details,
      answers: command.answers,
      displayText,
      piMessage,
      rawMessage: piMessage,
      recordMeta: { origin: "owner", intent: "answer", details },
    };
  }

  const origin: InputOrigin = meta?.origin ?? (actor.kind === "assistant" ? `assistant:${actor.conversationId}` : actor.kind === "system" ? "system" : "owner");
  const intent: InputIntent = meta?.intent ?? (origin.startsWith("assistant:") ? "peer" : origin === "system" ? "job" : "chat");
  const details = meta?.details;
  const sender = meta?.sender ?? senderFromInput(origin, intent, details, conversationId);
  const files = resolvedFiles?.length ? resolvedFiles : undefined;

  if (intent === "chat" && origin === "owner") {
    const { quote } = command;
    if (!files && !quote) {
      // Plain-text owner chat carries zero markers.
      return {
        origin,
        intent,
        displayText: command.message,
        piMessage: command.message,
        rawMessage: command.message,
        recordMeta: { origin, intent },
      };
    }
    // Owner chat WITH files or a quote reuses the sole `<!--gooko:cmd <key>-->` marker so UI & server readers project clean text from `commands.command`.
    const cleanText = stripCommandKeyMarker(command.message);
    const withPaths = files ? formatFilesForPiPrompt(home, conversationId, cleanText, files) : cleanText;
    return {
      origin,
      intent,
      ...(files ? { files } : {}),
      ...(quote ? { quote } : {}),
      displayText: cleanText,
      piMessage: formatCommandKeyMarker(key, quoteForModel(quote, cleanText)),
      rawMessage: formatCommandKeyMarker(key, quoteForModel(quote, withPaths)),
      recordMeta: { origin, intent, ...(files ? { files } : {}) },
    };
  }

  const bodyForPi =
    intent === "peer" && sender ? formatPeerPromptBody(command.message, sender.name, meta?.includeAssistantPrefix) : stripCommandKeyMarker(command.message);
  const withPaths = files ? formatFilesForPiPrompt(home, conversationId, bodyForPi, files) : bodyForPi;
  const rawMessage = formatCommandKeyMarker(key, withPaths);
  const piMessage = formatCommandKeyMarker(key, bodyForPi);
  const displayText = intent === "peer" ? stripAssistantPrefix(stripCommandKeyMarker(command.message)) : stripCommandKeyMarker(command.message);
  return {
    origin,
    intent,
    ...(details ? { details } : {}),
    ...(sender ? { sender } : {}),
    ...(files ? { files } : {}),
    displayText,
    piMessage,
    rawMessage,
    ...(meta?.includeAssistantPrefix ? { includeAssistantPrefix: true } : {}),
    ...(meta?.onlyIfRunning ? { onlyIfRunning: true } : {}),
    ...(meta?.onlyIfOpen ? { onlyIfOpen: true } : {}),
    recordMeta: { origin, intent, ...(details ? { details } : {}), ...(files ? { files } : {}) },
  };
}

/** Maps Pi's raw `disposition` + command type into the wire ack disposition (`started` | `queued` | `steered`). */
export function ackDispositionOf(disposition: string | undefined, commandType: Command["type"]): "started" | "queued" | "steered" | undefined {
  if (disposition === "started") return "started";
  if (disposition === "queued") return commandType === "steer" ? "steered" : "queued";
  return undefined;
}

/** Human-visible text for an interrupted late-failed command (empty for system wakes, handovers, and peer prompts). */
export function interruptedFallbackText(prepared: PreparedCommand): string {
  if (prepared.origin !== "owner" || prepared.intent === "handover") return "";
  if (prepared.displayText.trim()) return prepared.displayText;
  return prepared.files?.length ? prepared.files.map((file) => file.name).join(", ") : "";
}

/** Answers a retried command key from its stored state, before checking live refusal conditions. */
export function previousCommandAck(
  key: string,
  previous: { readonly state: string; readonly error: string | null },
  inFlight: ReadonlySet<string>,
  notSent: () => ServerMessage,
  unconfirmed: () => ServerMessage,
  failed: (error: string) => ServerMessage,
): ServerMessage {
  if (previous.state === "sent" || previous.state === "delivered" || (previous.state === "pending" && inFlight.has(key))) {
    return { t: "ack", key, status: "duplicate" };
  }
  if (previous.state === "failed" || previous.state === "cancelled") return previous.error ? failed(previous.error) : notSent();
  return unconfirmed();
}
