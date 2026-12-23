// A message sent from this window that the host has not shown back yet: drawn at the tail at once, so a send never
// waits on the round trip (or on a cold agent) to appear. The stored message takes its place when it arrives. The
// host's waiting messages (`HandoffMessage`, from any device) are drawn the same way.
// Pure helpers: the root tests import this file, so no `@/` alias here.

import type {
  AnswerItem,
  FileObject,
  HandoffMessage,
  InputDetails,
  InputIntent,
  MessageQuote,
  ProjectedEntry,
  QueuedMessage,
  QueuedSender,
} from "../../../../../src/protocol.ts";
import type { SystemTrigger } from "../../../../../src/shared/system-trigger.ts";

export interface SendingMessage {
  readonly key: string;
  readonly conversation: string;
  readonly text: string;
  readonly files?: readonly FileObject[];
  readonly quote?: MessageQuote;
  /** An assistant's or system's message the host holds (`HandoffMessage.sender`). */
  readonly sender?: QueuedSender;
  readonly intent?: InputIntent;
  readonly details?: InputDetails;
  /** Set when it is Gooko waking the agent, not a message (`HandoffMessage.trigger`). */
  readonly trigger?: SystemTrigger;
  readonly answers?: readonly AnswerItem[];
  /** The newest stored entry when this was sent: an owner message stored after it is this one. */
  readonly afterSeq: number;
  /** The queue when this was sent: a new item with this text means the agent got busy first and queued it. */
  readonly queuedIds: readonly string[];
}

export type ProjectedUserEntry = Extract<ProjectedEntry, { readonly kind: "user" }>;

/** The newest stored entry's seq, for `afterSeq`. */
export function lastSeq(entries: readonly ProjectedEntry[]): number {
  return entries[entries.length - 1]?.seq ?? 0;
}

/** The ones the conversation does not show yet: user messages consume landed `user` entries and system triggers
 * consume landed `trigger` entries (in order), and any the queue took instead. Older history or another window never counts. */
export function stillSending(
  sending: readonly SendingMessage[],
  entries: readonly ProjectedEntry[],
  queue: readonly QueuedMessage[] = [],
): readonly SendingMessage[] {
  const first = sending[0];
  if (!first) return sending;
  let storedUsers = 0;
  let storedTriggers = 0;
  for (const projected of entries) {
    if (projected.seq <= first.afterSeq) continue;
    if (projected.kind === "user") storedUsers += 1;
    else if (projected.kind === "trigger") storedTriggers += 1;
  }
  const rest: SendingMessage[] = [];
  for (const item of sending) {
    if (item.trigger) {
      if (storedTriggers > 0) {
        storedTriggers -= 1;
        continue;
      }
    } else if (storedUsers > 0) {
      storedUsers -= 1;
      continue;
    }
    rest.push(item);
  }
  if (queue.length === 0) return rest;
  return rest.filter((item) => {
    if (item.intent === "answer") {
      return !queue.some((queued) => !item.queuedIds.includes(queued.id) && queued.intent === "answer");
    }
    return !item.text || !queue.some((queued) => !item.queuedIds.includes(queued.id) && queued.text === item.text);
  });
}

/**
 * What waits at the tail, oldest first: the host's waiting messages that start a turn (this window's own as it drew
 * them), then this window's the host has not listed yet. One the host will queue is left to the queue.
 */
export function withHandoff(
  local: readonly SendingMessage[],
  handoff: readonly HandoffMessage[],
  conversation: string,
  queue: readonly QueuedMessage[] = [],
): SendingMessage[] {
  const mine = new Map(local.map((item) => [item.key, item]));
  const listed = new Set(handoff.map((item) => item.key));
  const host = handoff
    .filter((item) => item.mode === "prompt")
    .map(
      (item): SendingMessage =>
        mine.get(item.key) ?? {
          key: item.key,
          conversation,
          text: item.text,
          ...(item.files?.length ? { files: item.files } : {}),
          ...(item.quote ? { quote: item.quote } : {}),
          ...(item.sender ? { sender: item.sender } : {}),
          ...(item.intent ? { intent: item.intent } : {}),
          ...(item.details ? { details: item.details } : {}),
          ...(item.trigger ? { trigger: item.trigger } : {}),
          ...(item.answers?.length ? { answers: item.answers } : {}),
          afterSeq: item.afterSeq,
          // The host takes it out of its list as it queues it: no queued text stands for it.
          queuedIds: queue.map((queued) => queued.id),
        },
    );
  return [...host, ...local.filter((item) => !listed.has(item.key))];
}

/** Builds a clean protocol v12 `user` `ProjectedEntry` for optimistic sending / pending steer bubbles. */
export function sendingEntry(item: SendingMessage): ProjectedUserEntry {
  const peer = item.sender?.kind === "assistant" ? { id: item.sender.id, conversationId: item.sender.conversationId, name: item.sender.name } : undefined;
  return {
    seq: 0,
    id: `sending-${item.key}`,
    kind: "user",
    text: item.text,
    ...(item.files?.length ? { files: item.files } : {}),
    ...(item.quote ? { quote: item.quote } : {}),
    ...(peer ? { peer } : {}),
    ...(item.answers?.length ? { answers: item.answers } : {}),
  };
}
