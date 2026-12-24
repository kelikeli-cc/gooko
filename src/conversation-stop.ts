// Stop: ends a conversation's turn and gives the person their waiting messages back (docs/guardrails/runs-and-attention.md, I16).
import { type ClientLanguage, errorText, pick } from "./client-errors.ts";
import { failedAck, REFUSALS } from "./command-refusals.ts";
import { fitUnsent } from "./conversation-fit.ts";
import { cancelTextOf, reconcileQueueWithPi, type TrackedQueuedItem } from "./conversation-queue.ts";
import type { Runtime } from "./conversation-runtime.ts";
import type { PiProcess } from "./pi/rpc.ts";
import type { QueuedMessage, QueueMode, ServerMessage } from "./protocol.ts";
import type { Store } from "./store.ts";

/** How long the device that stopped has to take its messages back before they show as unsent. */
export const UNSENT_SHOWN_AFTER_MS = 1000;

type Recover = (raw: string, mode: QueueMode) => TrackedQueuedItem | undefined;

/** Empties Pi's queue for a Stop and returns what it held. */
export async function clearPiQueue(runtime: Runtime, pi: PiProcess, timeoutMs: number | undefined, recover: Recover): Promise<TrackedQueuedItem[]> {
  const tracked = runtime.queuedItems;
  const cleared = (await pi.call<{ steering?: string[]; followUp?: string[] }>({ type: "clear_queue" }, timeoutMs)) ?? {};
  return reconcileQueueWithPi(tracked, cleared.steering ?? [], cleared.followUp ?? [], undefined, recover);
}

/**
 * What a Stop took out of the queue leaves it: the person's own messages are given back, the rest is cancelled, and
 * answer claims are released. Returns the person's own, without one still being handed to Pi: its sender hears that it
 * was not sent, and has it.
 */
export function dropQueued(runtime: Runtime, store: Store, id: string, items: readonly TrackedQueuedItem[]): QueuedMessage[] {
  const own = items.filter((item) => item.fromPerson && item.commandKey && item.commandKey !== runtime.handing);
  const ownKeys = new Set(own.map((item) => item.commandKey));
  const keys = [...new Set([...runtime.queuedKeys, ...items.map((item) => item.commandKey).filter(Boolean)])];
  // One per string Pi dropped; an item Pi held expanded is cancelled by the text its command was stored with.
  store.cancelQueued(
    id,
    items.filter((item) => !ownKeys.has(item.commandKey)).map(cancelTextOf),
    keys.filter((key) => !ownKeys.has(key)),
  );
  runtime.queuedKeys = [];
  runtime.queuedItems = [];
  runtime.queuedUnmarkedOwnerChats = 0;
  store.attention.releaseAnswerClaimsByKeys(keys, { silentChanged: true });
  return giveBack(store, id, own);
}

/**
 * The person's own messages that a Stop keeps from the agent, recorded as unsent the moment they leave where they
 * waited, so they are never nowhere: they stay in `Store.unsentMessages` until a device has them back.
 */
export function giveBack(store: Store, id: string, items: readonly TrackedQueuedItem[]): QueuedMessage[] {
  // One that came back already, or that the person deleted, is not brought back.
  const keys = new Set(items.map((item) => item.commandKey).filter((key) => !isGivenBack(store, key) && store.commandState(key)?.state !== "cancelled"));
  if (keys.size === 0) return [];
  for (const key of keys) store.setCommandState(key, "interrupted");
  return fitUnsent(store.unsentMessages(id).filter((message) => keys.has(message.id)));
}

/** A Stop gave this message back already: what its hand-off comes to does not change that. */
export function isGivenBack(store: Store, key: string): boolean {
  const state = store.commandState(key)?.state;
  return state === "interrupted" || state === "dismissed";
}

export interface Stop {
  readonly runtime: Runtime;
  readonly store: Store;
  readonly id: string;
  readonly key: string;
  readonly language: ClientLanguage | undefined;
  readonly timeoutMs: number | undefined;
  readonly recover: Recover;
  /** The conversation's child, once it has started. */
  child(): Promise<PiProcess>;
  dockChanged(): void;
  /** Messages were recorded as unsent. */
  leftUnsent(): void;
  /** The queue is empty and the messages are out of it, long before a turn slow to end has: the answer for a device. */
  cleared(ack: ServerMessage): void;
}

/** Ends the turn: Pi's queue first, then the run. A child that does not answer is ended. Resolves once it is over. */
export async function stopTurn(stop: Stop): Promise<ServerMessage> {
  const { runtime, store, id, key } = stop;
  // Before the first await, so nothing that waits at Gooko is handed over any more: its hand-off finds it given back.
  const back = giveBack(store, id, runtime.handoff.takeAnswered(runtime.handing));
  if (back.length > 0) stop.leftUnsent();
  const cancelCards = () => store.attention.resolveConversation(id, "cancelled", "stop", (r) => r.kind === "question" || r.kind === "update").length > 0;
  const accepted = (dropped: readonly QueuedMessage[]): ServerMessage => ({ t: "ack", key, status: "accepted", ...(dropped.length > 0 ? { dropped } : {}) });
  // Stopping an idle conversation never starts a child; it still cancels an open question or update.
  if ((!runtime.pi?.running || runtime.closing) && !runtime.starting) {
    if (!cancelCards() && back.length > 0) stop.dockChanged();
    store.setCommandState(key, "sent");
    return accepted(back);
  }
  let pi: PiProcess;
  try {
    pi = await stop.child();
  } catch (error) {
    const reason = errorText(error, stop.language);
    store.setCommandState(key, "failed", reason);
    return failedAck(key, reason);
  }
  let queued: readonly TrackedQueuedItem[] = [...runtime.queuedItems];
  try {
    const own = dropQueued(runtime, store, id, await clearPiQueue(runtime, pi, stop.timeoutMs, stop.recover));
    queued = [];
    if (own.length > 0) stop.leftUnsent();
    if (!cancelCards()) stop.dockChanged();
    const ack = accepted([...own, ...back]);
    stop.cleared(ack);
    await pi.send({ type: "abort" }, stop.timeoutMs ?? 120_000);
    store.setCommandState(key, "sent");
    return ack;
  } catch (error) {
    // Pi answered with an error: refused. The child died or did not answer: we cannot tell whether it stopped by itself.
    const refused = pi.running && !/did not answer/.test(String(error));
    if (!refused) {
      // What was still queued (it did not even let go of its queue) goes with the child.
      if (dropQueued(runtime, store, id, queued).length > 0) stop.leftUnsent();
      cancelCards();
      // Stop means stop: a child that does not answer it is ended, or the run would show as running until a restart.
      // Once it is gone, what was sent meanwhile starts a new one.
      pi.kill("SIGKILL");
      await pi.stop(0);
    }
    const detail = errorText(error, stop.language);
    const reason = refused ? detail : pick(REFUSALS.lostAgent(detail), stop.language);
    store.setCommandState(key, refused ? "failed" : "unknown", reason);
    return failedAck(key, reason);
  }
}
