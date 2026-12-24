// The messages that wait for a running turn. The agent keeps what it sends the model (src/agent/message-queue.ts); what the
// apps show of each (clean text, files, sender) is kept here under the same id.
import { randomBytes } from "node:crypto";
import type { QueuedId } from "./agent/channel.ts";
import type { AgentProcess } from "./agent/process.ts";
import { cleanPendingNoteText } from "./entry-projection.ts";
import { loadPiImagesForFiles } from "./files/ingest.ts";
import { formatFilesForPiPrompt } from "./files/user-entry.ts";
import { formatCommandKeyMarker, formatPeerPromptBody, stripAssistantPrefix, stripCommandKeyMarker } from "./gooko/input-format.ts";
import type { GookoHome } from "./home.ts";
import type {
  AnswerItem,
  FileInputSpec,
  FileObject,
  InputDetails,
  InputIntent,
  InputOrigin,
  MessageQuote,
  PendingNoteSummary,
  QueuedMessage,
  QueuedSender,
  QueueMode,
} from "./protocol.ts";
import { parseFileInputs } from "./server-parse.ts";
import { cut, safeSlice } from "./shared/message-format.ts";
import { quoteForModel } from "./shared/message-quote.ts";
import { waitingTrigger } from "./shared/system-trigger.ts";
import { visiblePendingNotes } from "./shared/timeline-events.ts";

export interface QueueStoreLike {
  cancelQueued(conversationId: string, keys: readonly string[]): void;
  updateQueuedCommand?(key: string, next: { readonly type: "steer" | "follow_up"; readonly message: string; readonly files?: readonly FileObject[] }): void;
}

export interface TrackedQueuedItem {
  readonly id: string;
  readonly commandKey: string;
  readonly mode: QueueMode;
  /** User-visible clean text (stripped of hidden markers). */
  readonly text: string;
  /** What the agent gets: the text with its files, quote and hidden marker. */
  readonly rawMessage: string;
  readonly files?: readonly FileObject[];
  readonly quote?: MessageQuote;
  readonly sender?: QueuedSender;
  readonly origin?: InputOrigin;
  readonly intent?: InputIntent;
  readonly details?: InputDetails;
  readonly answers?: readonly AnswerItem[];
  /** Preserves the `[From assistant X]` prefix when re-serializing an edited inter-assistant prompt. */
  readonly hadAssistantPrefix?: boolean;
  /** Sent by the person from one of their devices (not an assistant, a routine or a PR follow-up): theirs to get back on Stop. */
  readonly fromPerson?: boolean;
  readonly createdAt: number;
}

export type QueueMutation =
  | { readonly action: "delete"; readonly itemId: string }
  | {
      readonly action: "edit";
      readonly itemId: string;
      readonly text: string;
      readonly files?: readonly FileObject[];
      readonly fileIds?: readonly FileInputSpec[];
    }
  | { readonly action: "steer_now"; readonly itemId: string }
  /** New order of the follow-up items, by id; ids no longer queued are ignored and unlisted items keep their order after the listed ones. */
  | { readonly action: "reorder"; readonly itemIds: readonly string[] }
  /** `keepSteer` leaves steer items queued: they are already on their way, only the waiting follow-ups are dropped. */
  | { readonly action: "clear_all"; readonly keepSteer?: boolean };

export interface QueueMutationOutcome {
  readonly nextItems: TrackedQueuedItem[];
  readonly removedItems: TrackedQueuedItem[];
  readonly targetFound: boolean;
}

export function makeQueueItemId(): string {
  return `q-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
}

/** Builds a tracked queued item from an outgoing user/assistant/system command. */
export function buildTrackedQueuedItem(input: {
  readonly id?: string;
  readonly commandKey: string;
  readonly mode: QueueMode;
  readonly rawMessage: string;
  readonly originalMessage: string;
  readonly files?: readonly FileObject[];
  readonly quote?: MessageQuote;
  readonly sender?: QueuedSender;
  readonly origin?: InputOrigin;
  readonly intent?: InputIntent;
  readonly details?: InputDetails;
  readonly answers?: readonly AnswerItem[];
  readonly hadAssistantPrefix?: boolean;
  readonly fromPerson?: boolean;
  readonly createdAt?: number;
}): TrackedQueuedItem {
  const stripped = stripCommandKeyMarker(input.originalMessage);
  const cleanText = input.intent === "peer" ? stripAssistantPrefix(stripped) : stripped;
  return {
    id: input.id ?? makeQueueItemId(),
    commandKey: input.commandKey,
    mode: input.mode,
    text: cleanText,
    rawMessage: input.rawMessage,
    ...(input.files?.length ? { files: [...input.files] } : {}),
    ...(input.quote ? { quote: input.quote } : {}),
    ...(input.sender ? { sender: input.sender } : {}),
    ...(input.origin ? { origin: input.origin } : {}),
    ...(input.intent ? { intent: input.intent } : {}),
    ...(input.details ? { details: input.details } : {}),
    ...(input.answers?.length ? { answers: input.answers } : {}),
    ...(input.hadAssistantPrefix ? { hadAssistantPrefix: true } : {}),
    ...(input.fromPerson && !input.sender ? { fromPerson: true } : {}),
    createdAt: input.createdAt ?? Date.now(),
  };
}

/** The queue as the agent says it is. `known`: what may be in it, an item on its way there included. */
export function arrangeAs(waiting: readonly QueuedId[], known: readonly TrackedQueuedItem[]): TrackedQueuedItem[] {
  return waiting.flatMap(({ id, mode }) => {
    const item = known.find((one) => one.id === id);
    return item ? [{ ...item, mode: mode === "steer" ? ("steer" as const) : ("follow_up" as const) }] : [];
  });
}

/** What the agent gets for an item whose text or files were edited. */
function serializeItemPrompt(
  home: Pick<GookoHome, "root" | "sessionsDir"> | undefined,
  conversationId: string | undefined,
  item: {
    readonly commandKey?: string;
    readonly text: string;
    readonly files?: readonly FileObject[];
    readonly quote?: MessageQuote;
    readonly sender?: QueuedSender;
    readonly intent?: InputIntent;
    readonly hadAssistantPrefix?: boolean;
  },
): string {
  const isPlainOwnerChat = !item.sender && (!item.intent || item.intent === "chat");
  if (isPlainOwnerChat && !item.files?.length && !item.quote) return item.text;
  const body = item.intent === "peer" && item.sender ? formatPeerPromptBody(item.text, item.sender.name, item.hadAssistantPrefix) : item.text;
  const withPaths = item.files?.length && home && conversationId ? formatFilesForPiPrompt(home, conversationId, body, item.files) : body;
  const whole = quoteForModel(item.quote, withPaths);
  return item.commandKey ? formatCommandKeyMarker(item.commandKey, whole) : whole;
}

/** Applies a delete, in-place order-preserving edit, promote-to-steer, or clear-all mutation. */
export function applyQueueMutation(
  items: readonly TrackedQueuedItem[],
  mutation: QueueMutation,
  options?: { readonly personOnly?: boolean; readonly home?: Pick<GookoHome, "root" | "sessionsDir">; readonly conversationId?: string },
): QueueMutationOutcome {
  const personOnly = options?.personOnly === true;
  if (mutation.action === "clear_all") {
    const kept = items.filter((item) => (mutation.keepSteer && item.mode === "steer") || (personOnly && Boolean(item.sender)));
    const removed = items.filter((item) => !kept.includes(item));
    return { nextItems: kept, removedItems: removed, targetFound: removed.length > 0 };
  }
  if (mutation.action === "reorder") {
    const steer = items.filter((item) => item.mode === "steer");
    const follow = items.filter((item) => item.mode === "follow_up");
    if (personOnly) {
      const own = follow.filter((item) => !item.sender);
      const listed = [...new Set(mutation.itemIds)].map((id) => own.find((item) => item.id === id)).filter((item): item is TrackedQueuedItem => Boolean(item));
      const orderedOwn = [...listed, ...own.filter((item) => !listed.includes(item))];
      let cursor = 0;
      const merged = follow.map((item) => (item.sender ? item : orderedOwn[cursor++]!));
      return { nextItems: [...steer, ...merged], removedItems: [], targetFound: true };
    }
    const listed = [...new Set(mutation.itemIds)].map((id) => follow.find((item) => item.id === id)).filter((item): item is TrackedQueuedItem => Boolean(item));
    const rest = follow.filter((item) => !listed.includes(item));
    return { nextItems: [...steer, ...listed, ...rest], removedItems: [], targetFound: true };
  }
  const idx = items.findIndex((item) => item.id === mutation.itemId);
  if (idx === -1) {
    return { nextItems: [...items], removedItems: [], targetFound: false };
  }
  const target = items[idx]!;
  if (personOnly && (target.sender || (mutation.action === "edit" && target.intent && target.intent !== "chat"))) {
    return { nextItems: [...items], removedItems: [], targetFound: false };
  }

  if (mutation.action === "delete") {
    const nextItems = [...items.slice(0, idx), ...items.slice(idx + 1)];
    return { nextItems, removedItems: [target], targetFound: true };
  }

  if (mutation.action === "edit") {
    const nextText = mutation.text.trim();
    const nextFiles = mutation.files !== undefined ? [...mutation.files] : target.files ? [...target.files] : [];
    // Submitting empty text with no files deletes the queued item cleanly.
    if (!nextText && nextFiles.length === 0) {
      const nextItems = [...items.slice(0, idx), ...items.slice(idx + 1)];
      return { nextItems, removedItems: [target], targetFound: true };
    }
    const updated: TrackedQueuedItem = {
      ...target,
      text: nextText,
      files: nextFiles.length > 0 ? nextFiles : undefined,
      rawMessage: serializeItemPrompt(options?.home, options?.conversationId, {
        commandKey: target.commandKey,
        text: nextText,
        files: nextFiles.length > 0 ? nextFiles : undefined,
        quote: target.quote,
        sender: target.sender,
        intent: target.intent,
        hadAssistantPrefix: target.hadAssistantPrefix,
      }),
    };
    const nextItems = [...items.slice(0, idx), updated, ...items.slice(idx + 1)];
    return { nextItems, removedItems: [], targetFound: true };
  }

  if (target.mode === "steer") {
    return { nextItems: [...items], removedItems: [], targetFound: true };
  }
  const promoted: TrackedQueuedItem = { ...target, mode: "steer" };
  const without = [...items.slice(0, idx), ...items.slice(idx + 1)];
  const steerItems = without.filter((item) => item.mode === "steer");
  const followItems = without.filter((item) => item.mode === "follow_up");
  return { nextItems: [...steerItems, promoted, ...followItems], removedItems: [], targetFound: true };
}

/** Text of a waiting message sent to the apps at most. */
const PUBLIC_TEXT_CHARS = 8000;

/** What the queue and the hand-off both send of a waiting message: long texts capped, to keep a dock frame small. */
export function publicMessage(item: TrackedQueuedItem): Omit<QueuedMessage, "mode"> {
  const trigger = waitingTrigger(item);
  return {
    id: item.id,
    text: cut(item.text, PUBLIC_TEXT_CHARS),
    ...(item.files?.length ? { files: item.files } : {}),
    ...(item.quote ? { quote: item.quote } : {}),
    ...(item.sender ? { sender: item.sender } : {}),
    ...(item.intent ? { intent: item.intent } : {}),
    ...(item.details ? { details: item.details } : {}),
    ...(item.answers?.length ? { answers: item.answers } : {}),
    ...(trigger ? { trigger: { ...trigger, body: cut(trigger.body, PUBLIC_TEXT_CHARS) } } : {}),
    createdAt: item.createdAt,
  };
}

/** Public wire projection of queued items. */
export function toPublicQueue(items: readonly TrackedQueuedItem[]): QueuedMessage[] {
  return items.slice(0, 50).map((item) => ({ ...publicMessage(item), mode: item.mode }));
}

/** Filters, cleans (stripping internal slugs and image markup), and caps pending notes for `Dock.notes`. */
export function fitPendingNotes(notes: readonly PendingNoteSummary[], longTerm = false): PendingNoteSummary[] {
  return visiblePendingNotes(notes, longTerm)
    .slice(0, 20)
    .map((note) => {
      const cleaned = cleanPendingNoteText(note.text);
      return {
        ...note,
        text: cleaned.length > 400 ? `${safeSlice(cleaned, 0, 400)}…` : cleaned,
      };
    });
}

/** Parses and validates `update_queue` request params into a typed `QueueMutation`. */
export function parseQueueMutation(params: Readonly<Record<string, unknown>>): QueueMutation {
  const action = params.action;
  if (action === "clear_all") return params.keepSteer === true ? { action: "clear_all", keepSteer: true } : { action: "clear_all" };
  if (action === "reorder") {
    const ids = params.itemIds;
    if (!Array.isArray(ids) || ids.length > 200 || !ids.every((id): id is string => typeof id === "string" && Boolean(id))) {
      throw new Error("itemIds must be an array of ids");
    }
    return { action: "reorder", itemIds: ids };
  }
  const itemId = typeof params.itemId === "string" && params.itemId.trim() ? params.itemId.trim() : "";
  if (!itemId) throw new Error("itemId is required");
  if (action === "delete") return { action: "delete", itemId };
  if (action === "steer_now") return { action: "steer_now", itemId };
  if (action === "edit") {
    if (typeof params.text !== "string" || params.text.length > 200_000) throw new Error("text must be a string (<= 200 KB)");
    const fileIds = parseFileInputs(params.fileIds);
    if (params.fileIds !== undefined && !fileIds) throw new Error("fileIds is invalid");
    return { action: "edit", itemId, text: params.text, ...(fileIds !== undefined ? { fileIds } : {}) };
  }
  throw new Error(`unknown queue action ${String(action)}`);
}

/** The agent's name for how a message waits. */
export const agentMode = (mode: QueueMode): QueuedId["mode"] => (mode === "steer" ? "steer" : "followUp");

/** A person's plain chat carries no key of its command: when it is stored, it is known by being expected. */
export const isUnmarkedOwnerChat = (item: TrackedQueuedItem): boolean =>
  item.fromPerson === true && (item.intent === undefined || item.intent === "chat") && !item.rawMessage.includes("<!--gooko:cmd");

export interface QueueChanged {
  /** The model had the message before it could be changed. */
  readonly alreadySent: boolean;
  readonly withdrawn: readonly TrackedQueuedItem[];
}

/**
 * Changes the messages that wait, in one step in the agent: none is lost, sent twice or brought back when the model gets
 * one meanwhile. `queue` changes before the agent hears of it: what it says from then on is about the new items.
 */
export async function executeQueueMutation(input: {
  readonly home: GookoHome;
  readonly store: QueueStoreLike;
  readonly agent: Pick<AgentProcess, "call">;
  readonly conversationId: string;
  readonly queue: { queuedItems: TrackedQueuedItem[] };
  readonly mutation: QueueMutation;
  readonly personOnly?: boolean;
}): Promise<QueueChanged> {
  const { home, store, agent, conversationId, queue, mutation, personOnly } = input;
  const items = queue.queuedItems;
  const { nextItems, targetFound } = applyQueueMutation(items, mutation, { personOnly, home, conversationId });
  const target = "itemId" in mutation ? mutation.itemId : undefined;
  if (target !== undefined && !targetFound) return { alreadySent: true, withdrawn: [] };
  const before = new Map(items.map((item) => [item.id, item]));
  if (nextItems.length === items.length && nextItems.every((item, at) => item === items[at])) return { alreadySent: false, withdrawn: [] };
  queue.queuedItems = nextItems;
  const order = nextItems.map((item) => {
    const place = { id: item.id, mode: agentMode(item.mode) } as const;
    if (item.id !== target || mutation.action !== "edit") return place;
    return { ...place, message: item.rawMessage, images: loadPiImagesForFiles(home, item.files ?? []) };
  });
  const answer = await agent.call({ type: "arrange_queue", order }).catch((error) => {
    // Nothing is known to have changed: what was to go still waits.
    const wanted = new Set(nextItems.map((item) => item.id));
    const waiting = new Set(queue.queuedItems.map((item) => item.id));
    queue.queuedItems = items.filter((item) => waiting.has(item.id) || !wanted.has(item.id));
    throw error;
  });
  // Never more than is there now: the model may have got one more since the agent answered.
  queue.queuedItems = arrangeAs(answer.waiting, queue.queuedItems);
  const withdrawn = answer.withdrawn.flatMap(({ id }) => before.get(id) ?? []);
  store.cancelQueued(
    conversationId,
    withdrawn.map((item) => item.commandKey),
  );
  const changed = target === undefined ? undefined : nextItems.find((item) => item.id === target);
  if (!changed) return { alreadySent: target !== undefined && !withdrawn.some((item) => item.id === target), withdrawn };
  if (!answer.waiting.some(({ id }) => id === target)) return { alreadySent: true, withdrawn };
  if (changed.intent !== "answer") {
    const { mode: type, text: message, files } = changed;
    store.updateQueuedCommand?.(changed.commandKey, { type, message, ...(files?.length ? { files } : {}) });
  }
  return { alreadySent: false, withdrawn };
}
