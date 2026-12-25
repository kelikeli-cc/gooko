// A message sent from this window, drawn at the tail at once, so that a send never waits on the round trip to appear.
// The host lists it before it answers (`HandoffMessage`), as it does one from any other device, so this window draws
// its own only until the answer. The command's key says which message is which, all the way to its stored entry.
// Pure helpers: the root tests import this file, so no `@/` alias here.

import type {
  AnswerItem,
  FileObject,
  HandoffMessage,
  InputDetails,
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
  readonly details?: InputDetails;
  /** Set when it is Gooko waking the agent, not a message (`HandoffMessage.trigger`). */
  readonly trigger?: SystemTrigger;
  readonly answers?: readonly AnswerItem[];
}

export type ProjectedUserEntry = Extract<ProjectedEntry, { readonly kind: "user" }>;

/**
 * What waits at the tail, oldest first: the host's waiting messages that start a turn, then this window's the host has
 * not listed yet. Not one the host will queue, nor one that is in the queue or the conversation by now.
 */
export function outgoingMessages(
  local: readonly SendingMessage[],
  handoff: readonly HandoffMessage[],
  conversation: string,
  entries: readonly ProjectedEntry[],
  queue: readonly QueuedMessage[],
): SendingMessage[] {
  const mine = new Map(local.filter((item) => item.conversation === conversation).map((item) => [item.key, item]));
  const host = handoff.flatMap((item): SendingMessage[] => {
    const drawn = mine.get(item.key);
    mine.delete(item.key);
    return item.mode === "prompt" ? [drawn ?? { ...item, conversation }] : [];
  });
  const waiting = [...host, ...mine.values()];
  if (waiting.length === 0) return waiting;
  const there = new Set(queue.map((item) => item.id));
  for (const entry of entries) if ((entry.kind === "user" || entry.kind === "trigger") && entry.key) there.add(entry.key);
  return waiting.filter((item) => !there.has(item.key));
}

/** Builds a clean protocol v12 `user` `ProjectedEntry` for optimistic sending / pending steer bubbles. */
export function sendingEntry(item: Omit<SendingMessage, "conversation">): ProjectedUserEntry {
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
