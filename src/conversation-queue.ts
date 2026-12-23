// Pure structured queue state, Pi `queue_update` reconciliation, and order-preserving mutations.
// Pi RPC only exposes `prompt(streamingBehavior)` and `clear_queue`, so Gooko tracks rich per-item metadata
// (stable id, mode, clean text, uploaded FileObjects, sender identity) reconciled against Pi's string queues.
// Pi queues a prompt that starts with `/` (a skill command, a prompt template) in its expanded form, which Gooko cannot
// work out itself: that string is taken as the item's only when it is the one new string Pi's queue took while the
// prompt was on its way (`reconcileQueueWithPi`'s `inFlightSentAgainst`, `settleQueuedInFlight`).
import { randomBytes } from "node:crypto";
import { cleanPendingNoteText } from "./entry-projection.ts";
import { loadPiImagesForFiles } from "./files/ingest.ts";
import { FILE_ID_RE } from "./files/types.ts";
import { formatFilesForPiPrompt } from "./files/user-entry.ts";
import { formatCommandKeyMarker, formatPeerPromptBody, stripAssistantPrefix, stripCommandKeyMarker } from "./gooko/input-format.ts";
import type { GookoHome } from "./home.ts";
import type { CommandBody } from "./pi/rpc.ts";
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
import { cut, safeSlice } from "./shared/message-format.ts";
import { quoteForModel } from "./shared/message-quote.ts";
import { waitingTrigger } from "./shared/system-trigger.ts";
import { visiblePendingNotes } from "./shared/timeline-events.ts";

export interface QueuePiLike {
  readonly running: boolean;
  call<T = unknown>(command: CommandBody, timeoutMs?: number): Promise<T>;
}

export interface QueueStoreLike {
  cancelQueued(conversationId: string, messages: readonly string[], keys: readonly string[]): void;
  setCommandRunId?(key: string, runId: string | null): void;
  updateQueuedCommand?(key: string, next: { readonly type: "steer" | "follow_up"; readonly message: string; readonly files?: readonly FileObject[] }): void;
}

export interface TrackedQueuedItem {
  readonly id: string;
  readonly commandKey: string;
  readonly mode: QueueMode;
  /** User-visible clean text (stripped of hidden markers). */
  readonly text: string;
  /** The prompt string as Pi's queue holds it: what Gooko sent, or Pi's expansion of it (`sentMessage`). */
  readonly rawMessage: string;
  /**
   * What Gooko sent when Pi queued something else for it: a skill command or prompt template Pi expanded. The stored
   * command holds this text, so cancelling matches on it (`cancelTextOf`). Re-enqueueing sends `rawMessage`, which Pi
   * keeps as it is (it no longer starts with `/`).
   */
  readonly sentMessage?: string;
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

/**
 * Whether Pi may queue this prompt in another form: it expands a prompt that starts with `/` (`/skill:name args`, a
 * prompt template). Gooko's marked prompts start with the marker, so only plain owner chat can.
 */
export function expandsInPi(rawMessage: string): boolean {
  return rawMessage.startsWith("/");
}

/** The strings `after` holds more often than `before` does: what Pi's queue took in between (removals aside). */
export function newInPiQueue(before: readonly string[], after: readonly string[]): string[] {
  const left = new Map<string, number>();
  for (const raw of before) left.set(raw, (left.get(raw) ?? 0) + 1);
  const added: string[] = [];
  for (const raw of after) {
    const count = left.get(raw) ?? 0;
    if (count > 0) left.set(raw, count - 1);
    else added.push(raw);
  }
  return added;
}

/** The text the stored command holds for a queued item, to cancel it by (`Store.cancelQueued`). */
export function cancelTextOf(item: TrackedQueuedItem): string {
  return item.sentMessage ?? item.rawMessage;
}

/**
 * Reconciles our structured `tracked` queue against Pi's authoritative `steering` and `followUp` string arrays.
 * `inFlight` is the prompt on its way to Pi. When Pi may expand it (`expandsInPi`) and `inFlightSentAgainst` is its
 * mode's queue as last seen before it was sent, the string Pi queued for it is the one new unknown string in that queue
 * since; with none or more than one (another channel queued too), nothing is adopted.
 */
export function reconcileQueueWithPi(
  tracked: readonly TrackedQueuedItem[],
  piSteering: readonly string[],
  piFollowUp: readonly string[],
  inFlight?: TrackedQueuedItem,
  recover?: (raw: string, mode: QueueMode) => TrackedQueuedItem | undefined,
  inFlightSentAgainst?: readonly string[],
): TrackedQueuedItem[] {
  const steerPool = tracked.filter((item) => item.mode === "steer");
  const followPool = tracked.filter((item) => item.mode === "follow_up");
  let unusedInFlight = inFlight;
  const unknown = new Set<TrackedQueuedItem>();

  const takeMatch = (mode: QueueMode, raw: string, pool: TrackedQueuedItem[]): TrackedQueuedItem => {
    const idx = pool.findIndex((item) => item.rawMessage === raw);
    if (idx !== -1) {
      const [found] = pool.splice(idx, 1);
      return found!;
    }
    if (unusedInFlight && unusedInFlight.rawMessage === raw) {
      const adopted = unusedInFlight.mode === mode ? unusedInFlight : { ...unusedInFlight, mode };
      unusedInFlight = undefined;
      return adopted;
    }
    const recovered = recover?.(raw, mode);
    if (recovered) return recovered;
    const stranger = strangerItem(mode, raw);
    unknown.add(stranger);
    return stranger;
  };

  const next: TrackedQueuedItem[] = [];
  for (const raw of piSteering) next.push(takeMatch("steer", raw, steerPool));
  for (const raw of piFollowUp) next.push(takeMatch("follow_up", raw, followPool));
  if (unusedInFlight && inFlightSentAgainst && expandsInPi(unusedInFlight.rawMessage)) {
    const mine = unusedInFlight;
    const added = newInPiQueue(inFlightSentAgainst, mine.mode === "steer" ? piSteering : piFollowUp);
    const at = added.length === 1 ? next.findLastIndex((item) => unknown.has(item) && item.mode === mine.mode && item.rawMessage === added[0]) : -1;
    if (at !== -1) next[at] = { ...mine, rawMessage: added[0]!, sentMessage: mine.rawMessage };
  }
  return next;
}

function strangerItem(mode: QueueMode, raw: string): TrackedQueuedItem {
  return { id: makeQueueItemId(), commandKey: "", mode, text: stripCommandKeyMarker(raw), rawMessage: raw, createdAt: Date.now() };
}

/**
 * Pi answered "queued" for `inFlight`: the queue as it stands then. Not adopted by a `queue_update`, it is added at the
 * end, unless Pi may have queued it in another form: then Pi's queue holds it as a string not known to be ours, and
 * adding it would show the message twice. Adopted in an expanded form, it stays so only if Pi's queue took exactly one
 * new string while the prompt was on its way (`sentAgainst`): with two, the one adopted may be another channel's, so it
 * is a stranger again. Then the dock may show Pi's expansion of the message, but never another's message as ours.
 */
export function settleQueuedInFlight(items: readonly TrackedQueuedItem[], inFlight: TrackedQueuedItem, sentAgainst?: readonly string[]): TrackedQueuedItem[] {
  const at = items.findIndex((item) => item.id === inFlight.id);
  if (at === -1) return expandsInPi(inFlight.rawMessage) ? [...items] : [...items, inFlight];
  const adopted = items[at]!;
  if (adopted.sentMessage === undefined || adopted.sentMessage !== inFlight.rawMessage) return [...items];
  const now = items.filter((item) => item.mode === adopted.mode).map((item) => item.rawMessage);
  if (sentAgainst && newInPiQueue(sentAgainst, now).length === 1) return [...items];
  return [...items.slice(0, at), strangerItem(adopted.mode, adopted.rawMessage), ...items.slice(at + 1)];
}

/** Recomputes Pi's raw prompt string when an item's text or files are edited. */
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
    // Pi's expansion of the old text is not this one's: it is sent as written (and adopted again if Pi expands it).
    const { sentMessage: _expandedFrom, ...rest } = target;
    const updated: TrackedQueuedItem = {
      ...rest,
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
    let fileIds: FileInputSpec[] | undefined;
    if (params.fileIds !== undefined) {
      if (!Array.isArray(params.fileIds) || params.fileIds.length > 12) throw new Error("fileIds must be an array");
      const seen = new Set<string>();
      fileIds = [];
      for (const raw of params.fileIds) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("invalid file spec");
        const o = raw as Record<string, unknown>;
        if (typeof o.id !== "string" || !FILE_ID_RE.test(o.id)) throw new Error("invalid file id");
        if (o.name !== undefined && (typeof o.name !== "string" || !o.name.trim() || o.name.length > 256)) {
          throw new Error("invalid file name");
        }
        if (seen.has(o.id)) continue;
        seen.add(o.id);
        const name = typeof o.name === "string" ? o.name.trim() : undefined;
        fileIds.push(name ? { id: o.id, name } : { id: o.id });
      }
    }
    return { action: "edit", itemId, text: params.text, ...(fileIds !== undefined ? { fileIds } : {}) };
  }
  throw new Error(`unknown queue action ${String(action)}`);
}

/**
 * Atomically mutates Pi's queue by draining via `clear_queue`, reconciling against what Pi actually still held,
 * applying the mutation in exact order, and re-enqueuing surviving items (`steer` before `follow_up`).
 */
export async function executeQueueMutation(input: {
  readonly home: GookoHome;
  readonly store: QueueStoreLike;
  readonly pi: QueuePiLike;
  readonly conversationId: string;
  readonly trackedItems: readonly TrackedQueuedItem[];
  readonly mutation: QueueMutation;
  readonly personOnly?: boolean;
  readonly recover?: (raw: string, mode: QueueMode) => TrackedQueuedItem | undefined;
  readonly stopped?: () => boolean;
  /** Pi's queue as its latest `queue_update` showed it: a re-sent prompt Pi expands is matched to what it queued. */
  readonly piQueue?: () => { readonly steering: readonly string[]; readonly followUp: readonly string[] };
}): Promise<{
  readonly alreadySent: boolean;
  readonly queuedItems: TrackedQueuedItem[];
  readonly queuedKeys: string[];
  readonly droppedKeys: string[];
  readonly unmarkedOwnerChatsDelta: number;
  readonly startedItems: TrackedQueuedItem[];
  readonly removed?: QueuedMessage[];
}> {
  const { home, store, pi, conversationId, trackedItems, mutation, personOnly, recover } = input;
  const isUnmarkedOwnerChat = (item: TrackedQueuedItem) =>
    item.fromPerson && (item.intent === undefined || item.intent === "chat") && !item.rawMessage.includes("<!--gooko:cmd");
  const mutOpts = { personOnly, home, conversationId };
  const preview = applyQueueMutation(trackedItems, mutation, { personOnly });
  const trackedKeys = trackedItems.map((i) => i.commandKey).filter(Boolean);
  if (mutation.action !== "clear_all" && mutation.action !== "reorder" && !preview.targetFound) {
    return { alreadySent: true, queuedItems: [...trackedItems], queuedKeys: trackedKeys, droppedKeys: [], unmarkedOwnerChatsDelta: 0, startedItems: [] };
  }
  if (mutation.action === "clear_all" && preview.removedItems.length === 0 && (personOnly || trackedItems.length === 0)) {
    return {
      alreadySent: false,
      queuedItems: [...trackedItems],
      queuedKeys: trackedKeys,
      droppedKeys: [],
      unmarkedOwnerChatsDelta: 0,
      startedItems: [],
      removed: [],
    };
  }
  if (
    mutation.action === "reorder" &&
    preview.nextItems.length === trackedItems.length &&
    preview.nextItems.every((item, idx) => item.id === trackedItems[idx]?.id)
  ) {
    return { alreadySent: false, queuedItems: [...trackedItems], queuedKeys: trackedKeys, droppedKeys: [], unmarkedOwnerChatsDelta: 0, startedItems: [] };
  }
  const cleared = (await pi.call<{ steering?: string[]; followUp?: string[] }>({ type: "clear_queue" })) ?? {};
  const reconciled = reconcileQueueWithPi(trackedItems, cleared.steering ?? [], cleared.followUp ?? [], undefined, recover);
  const outcome = applyQueueMutation(reconciled, mutation, mutOpts);
  const droppedItems: TrackedQueuedItem[] = [...outcome.removedItems];
  for (const item of outcome.nextItems) {
    if (item.commandKey) store.setCommandRunId?.(item.commandKey, null);
  }

  if (outcome.removedItems.length > 0) {
    const removedRaw = outcome.removedItems.map(cancelTextOf);
    const removedKeys = outcome.removedItems.map((i) => i.commandKey).filter(Boolean);
    store.cancelQueued(conversationId, removedRaw, removedKeys);
  } else if (outcome.targetFound && (mutation.action === "edit" || mutation.action === "steer_now")) {
    const updated = outcome.nextItems.find((i) => i.id === mutation.itemId);
    if (updated?.commandKey && updated.intent !== "answer") {
      store.updateQueuedCommand?.(updated.commandKey, {
        type: updated.mode,
        message: updated.text,
        ...(updated.files?.length ? { files: updated.files } : {}),
      });
    }
  }

  const ordered = [...outcome.nextItems.filter((i) => i.mode === "steer"), ...outcome.nextItems.filter((i) => i.mode === "follow_up")];
  const surviving: TrackedQueuedItem[] = [];
  const startedItems: TrackedQueuedItem[] = [];
  for (const [index, sent] of ordered.entries()) {
    let item = sent;
    if (input.stopped?.()) {
      const dropped = ordered.slice(index);
      droppedItems.push(...dropped);
      store.cancelQueued(conversationId, dropped.map(cancelTextOf), dropped.map((i) => i.commandKey).filter(Boolean));
      break;
    }
    const images = loadPiImagesForFiles(home, item.files ?? []);
    const streamingBehavior = item.mode === "steer" ? "steer" : "followUp";
    const modeQueue = () => {
      const seen = input.piQueue?.();
      return seen ? (item.mode === "steer" ? seen.steering : seen.followUp) : undefined;
    };
    const seen = expandsInPi(item.rawMessage) ? modeQueue() : undefined;
    const before = seen ? [...seen] : undefined;
    const res = await pi.call<{ disposition?: string }>(
      { type: "prompt", message: item.rawMessage, ...(images.length > 0 ? { images } : {}), streamingBehavior },
      15 * 60_000,
    );
    // Pi's `queue_update` for it came before its answer; the one new string is its expansion (none or two: left as sent).
    const added = before && res?.disposition === "queued" ? newInPiQueue(before, modeQueue() ?? []) : [];
    if (added.length === 1 && added[0] !== item.rawMessage) item = { ...item, rawMessage: added[0]!, sentMessage: item.rawMessage };
    if (res?.disposition === "started") {
      startedItems.push(item);
    } else {
      surviving.push(item);
    }
  }
  return {
    alreadySent: mutation.action !== "clear_all" && !outcome.targetFound,
    queuedItems: surviving,
    queuedKeys: surviving.map((i) => i.commandKey).filter(Boolean),
    droppedKeys: droppedItems.map((i) => i.commandKey).filter(Boolean),
    unmarkedOwnerChatsDelta: surviving.filter(isUnmarkedOwnerChat).length - reconciled.filter(isUnmarkedOwnerChat).length,
    startedItems,
    ...(mutation.action === "clear_all" ? { removed: toPublicQueue(outcome.removedItems) } : {}),
  };
}
