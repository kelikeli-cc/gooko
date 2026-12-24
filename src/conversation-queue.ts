// The messages that wait for a running turn. The agent keeps what it sends the model (src/agent/message-queue.ts); what the
// apps show of each (clean text, files, sender) is kept here under the same id, and beside it in the agent's store, so
// that both are there after a crash.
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
import { compactCommand } from "./shared/compact-command.ts";
import { cut, safeSlice } from "./shared/message-format.ts";
import { quoteForModel } from "./shared/message-quote.ts";
import { waitingTrigger } from "./shared/system-trigger.ts";
import { visiblePendingNotes } from "./shared/timeline-events.ts";
import type { Store } from "./store.ts";

/** The agent stores it as it is beside the message, so a later version of the server may read one from this version. */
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

/** Builds a tracked queued item from an outgoing user/assistant/system command. */
export function buildTrackedQueuedItem(
  input: Omit<TrackedQueuedItem, "id" | "text" | "createdAt"> & { readonly id?: string; readonly originalMessage: string; readonly createdAt?: number },
): TrackedQueuedItem {
  const stripped = stripCommandKeyMarker(input.originalMessage);
  return {
    id: input.id ?? `q-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`,
    commandKey: input.commandKey,
    mode: input.mode,
    text: input.intent === "peer" ? stripAssistantPrefix(stripped) : stripped,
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
function serializeItemPrompt(item: TrackedQueuedItem, home: Pick<GookoHome, "root" | "sessionsDir"> | undefined, conversationId: string | undefined): string {
  const isPlainOwnerChat = !item.sender && (!item.intent || item.intent === "chat");
  if (isPlainOwnerChat && !item.files?.length && !item.quote) return item.text;
  const body = item.intent === "peer" && item.sender ? formatPeerPromptBody(item.text, item.sender.name, item.hadAssistantPrefix) : item.text;
  const withPaths = item.files?.length && home && conversationId ? formatFilesForPiPrompt(home, conversationId, body, item.files) : body;
  return formatCommandKeyMarker(item.commandKey, quoteForModel(item.quote, withPaths));
}

/** The queue after a change. `targetFound` is false when the item is not there, or not the person's to change. */
export function applyQueueMutation(
  items: readonly TrackedQueuedItem[],
  mutation: QueueMutation,
  options?: { readonly personOnly?: boolean; readonly home?: Pick<GookoHome, "root" | "sessionsDir">; readonly conversationId?: string },
): { readonly nextItems: readonly TrackedQueuedItem[]; readonly targetFound: boolean } {
  const personOnly = options?.personOnly === true;
  const notTheirs = (item: TrackedQueuedItem) => personOnly && item.sender !== undefined;
  const steers = items.filter((item) => item.mode === "steer");
  const followUps = items.filter((item) => item.mode === "follow_up");
  if (mutation.action === "clear_all") {
    const nextItems = items.filter((item) => (mutation.keepSteer && item.mode === "steer") || notTheirs(item));
    return { nextItems, targetFound: nextItems.length < items.length };
  }
  if (mutation.action === "reorder") {
    const own = followUps.filter((item) => !notTheirs(item));
    const listed = [...new Set(mutation.itemIds)].flatMap((id) => own.find((item) => item.id === id) ?? []);
    const ordered = [...listed, ...own.filter((item) => !listed.includes(item))];
    return { nextItems: [...steers, ...followUps.map((item) => (notTheirs(item) ? item : ordered.shift()!))], targetFound: true };
  }
  const target = items.find((item) => item.id === mutation.itemId);
  if (!target || notTheirs(target) || (personOnly && mutation.action === "edit" && target.intent && target.intent !== "chat"))
    return { nextItems: items, targetFound: false };
  const without = items.filter((item) => item !== target);
  if (mutation.action === "delete") return { nextItems: without, targetFound: true };
  if (mutation.action === "edit") {
    const files = mutation.files ?? target.files;
    const edited = { ...target, text: mutation.text.trim(), files: files?.length ? [...files] : undefined };
    // Nothing is left of it: that deletes it.
    if (!edited.text && !edited.files) return { nextItems: without, targetFound: true };
    const updated = { ...edited, rawMessage: serializeItemPrompt(edited, options?.home, options?.conversationId) };
    return { nextItems: items.map((item) => (item === target ? updated : item)), targetFound: true };
  }
  if (target.mode === "steer") return { nextItems: items, targetFound: true };
  return { nextItems: [...steers, { ...target, mode: "steer" }, ...followUps.filter((item) => item !== target)], targetFound: true };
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

/** A person's plain chat carries no key of its command: when it is stored, it is known by being expected. A `/compact` never is stored. */
export const isUnmarkedOwnerChat = (item: TrackedQueuedItem): boolean =>
  item.origin === "owner" && item.intent === "chat" && !item.rawMessage.includes("<!--gooko:cmd") && !compactCommand(item.rawMessage);

export interface QueueChangeInput {
  readonly home: GookoHome;
  readonly store: Pick<Store, "cancelQueued" | "updateQueuedCommand">;
  readonly agent: Pick<AgentProcess, "call">;
  readonly conversationId: string;
  readonly queue: { queuedItems: TrackedQueuedItem[] };
  readonly mutation: QueueMutation;
  readonly personOnly?: boolean;
}

/** Brings the command's record in line with a message as the agent has it: what a person gets back later is read there. */
export function recordAsWaits(store: Pick<Store, "updateQueuedCommand">, { commandKey, intent, mode: type, text: message, files }: TrackedQueuedItem): void {
  if (intent !== "answer") store.updateQueuedCommand(commandKey, { type, message, ...(files?.length ? { files } : {}) });
}

export interface QueueChanged {
  /** The model had the message before it could be changed. */
  readonly alreadySent: boolean;
  readonly withdrawn: readonly TrackedQueuedItem[];
}

/**
 * Changes the messages that wait, in one step in the agent: none is lost, sent twice or brought back when the model gets
 * one meanwhile. `queue` changes before the agent hears of it: what it says from then on is about the new items.
 */
export async function executeQueueMutation(input: QueueChangeInput): Promise<QueueChanged> {
  const { home, store, agent, conversationId, queue, mutation, personOnly } = input;
  const items = queue.queuedItems;
  const { nextItems, targetFound } = applyQueueMutation(items, mutation, { personOnly, home, conversationId });
  const target = "itemId" in mutation ? mutation.itemId : undefined;
  if (target !== undefined && !targetFound) return { alreadySent: true, withdrawn: [] };
  const before = new Map(items.map((item) => [item.id, item]));
  if (nextItems.length === items.length && nextItems.every((item, at) => item === items[at])) return { alreadySent: false, withdrawn: [] };
  queue.queuedItems = [...nextItems];
  const order = nextItems.map((item) => {
    const place = { id: item.id, mode: agentMode(item.mode) } as const;
    if (item.id !== target || mutation.action !== "edit") return place;
    return { ...place, message: item.rawMessage, images: loadPiImagesForFiles(home, item.files ?? []), shown: item };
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
  recordAsWaits(store, changed);
  return { alreadySent: false, withdrawn };
}

/** The same for a person, from one of their devices: only what is theirs changes, and an answer they withdraw gives its card back. */
export async function changeQueue(
  input: QueueChangeInput & { readonly store: Store; readonly queue: { queuedUnmarkedOwnerChats: number } },
): Promise<QueueChanged> {
  const changed = await executeQueueMutation({ ...input, personOnly: true });
  const { queue, store } = input;
  queue.queuedUnmarkedOwnerChats = Math.max(0, queue.queuedUnmarkedOwnerChats - changed.withdrawn.filter(isUnmarkedOwnerChat).length);
  store.attention.releaseAnswerClaimsByKeys(
    changed.withdrawn.map((item) => item.commandKey),
    { silentChanged: true },
  );
  return changed;
}
