// The messages that wait for the running turn: steers join it at the next step, follow-ups start when it is done. A
// person's messages have the id the server gave them, by which it rewords, reorders and withdraws them; an
// extension's messages and notes (`custom`) wait beside them, unseen by the server.
//
// The person's are in the conversation's store too (`keep`), so they outlive this process. Not in Durable's own inbox:
// Durable hands that over by itself after each answer, a steer and a follow-up at once, before a compaction, a changed
// system prompt or a waiting `/compact` had their turn. An extension's are not kept: what they tell, their source tells again.
import type { ImageContent } from "@earendil-works/pi-ai";
import { type ConversationId, defineDoc, type JsonObject, type Tx } from "@earendil-works/pi-durable";
import type { AnswerOf, QueueChange, QueuedId, QueuedPlace, QueueMode } from "./channel.ts";
import type { CustomMessage } from "./core.ts";
import { fromStored, toStored } from "./transcript.ts";

interface Said extends Omit<QueuedPlace, "id"> {
  readonly id?: string | undefined;
  readonly text: string;
  readonly images?: readonly ImageContent[] | undefined;
}
export type Queued = Said | { readonly mode: QueueMode; readonly custom: CustomMessage };
type Kept = Said & { readonly id: string };

const idOf = (item: Queued) => ("custom" in item ? undefined : item.id);
const isKept = (item: Queued | undefined): item is Kept => item !== undefined && idOf(item) !== undefined;

/** A run that begins with it. */
export const triggerOf = (item: Queued) =>
  "custom" in item
    ? { messageType: "custom" as const, message: item.custom }
    : { messageType: "user" as const, prompt: item.text, ...(item.images ? { images: [...item.images] } : {}) };

export const WaitingDoc = defineDoc<{ items: JsonObject[] }>({
  kind: "gooko.waiting",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ items: [] }),
  checkpointWhen: ({ items }) => items.length === 0,
});

export class MessageQueue {
  #items: Queued[] = [];
  /** Taken to be sent, and not in the conversation yet. */
  #leaving: Queued | undefined;
  /** The ones in the store, as they are there. */
  #kept: readonly Kept[] = [];
  readonly #changed: (waiting: QueuedId[]) => void;

  constructor(changed: (waiting: QueuedId[]) => void) {
    this.#changed = changed;
  }

  get items(): readonly Queued[] {
    return this.#items;
  }

  /** The server's messages, in the order they will be sent. */
  get waiting(): QueuedId[] {
    const of = (mode: QueueMode) => this.#items.flatMap((item) => (item.mode === mode && idOf(item) ? [{ id: idOf(item)!, mode }] : []));
    return [...of("steer"), ...of("followUp")];
  }

  /** What the server shows of its messages. */
  get places(): QueuedPlace[] {
    return this.waiting.map((place) => ({ ...place, shown: this.#items.filter(isKept).find((item) => item.id === place.id)?.shown }));
  }

  /** What the last process left. */
  restore(items: readonly JsonObject[]): void {
    this.#kept = fromStored<readonly Kept[]>(items);
    this.#items = [...this.#kept];
  }

  /** Brings the store in line; `sent`: with what the same commit adds to the conversation, the message taken last is in it. */
  async keep(tx: Tx, conversation: ConversationId, sent = false): Promise<void> {
    if (sent) this.#leaving = undefined;
    const kept = [this.#leaving, ...this.#items].filter(isKept);
    const before = this.#kept;
    this.#kept = kept;
    if (kept.length === before.length && kept.every((item, at) => item === before[at])) return;
    const { items } = await tx.doc(WaitingDoc, conversation);
    // Most often one comes or goes, and the others may have pictures: those stay as they are.
    for (let at = items.length - 1; at >= 0; at -= 1) if (!kept.includes(before[at]!)) items.splice(at, 1);
    const left = before.filter((item) => kept.includes(item));
    for (const [at, item] of kept.entries()) if (item !== left[at]) items[at] = toStored(item);
  }

  push(item: Queued): void {
    this.#items.push(item);
    if (idOf(item)) this.#changed(this.waiting);
  }

  /** The next one to send, steers first. */
  peek(modes: readonly QueueMode[]): Queued | undefined {
    return modes.map((mode) => this.#items.find((item) => item.mode === mode)).find((item) => item !== undefined);
  }

  take(item: Queued): void {
    this.#items = this.#items.filter((other) => other !== item);
    this.#leaving = item;
    if (idOf(item)) this.#changed(this.waiting);
  }

  /** Withdraws them all; returns the server's. */
  clear(): QueuedId[] {
    const { waiting } = this;
    this.#items = [];
    this.#changed([]);
    return waiting;
  }

  /** `arrange_queue` (channel.ts). An extension's messages keep their place, before the server's. */
  arrange(order: readonly QueueChange[]): AnswerOf<"arrange_queue"> {
    const before = new Map(this.#items.map((item) => [idOf(item), item]));
    const withdrawn = this.waiting.filter(({ id }) => !order.some((item) => item.id === id));
    const kept = order.flatMap(({ id, mode, message, images, shown }): Queued[] => {
      const item = before.get(id);
      if (!item) return [];
      if (message === undefined) return [item.mode === mode ? item : { ...item, mode }];
      return [{ id, mode, text: message, ...(images?.length ? { images } : {}), ...(shown === undefined ? {} : { shown }) }];
    });
    this.#items = [...this.#items.filter((item) => !idOf(item)), ...kept];
    return { waiting: this.waiting, withdrawn };
  }
}
