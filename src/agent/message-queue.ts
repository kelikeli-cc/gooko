// The messages that wait for the running turn: steers join it at the next step, follow-ups start when it is done. A
// person's messages have the id the server gave them, by which it rewords, reorders and withdraws them; an
// extension's messages and notes (`custom`) wait beside them, unseen by the server.
import type { ImageContent } from "@earendil-works/pi-ai";
import type { AnswerOf, QueueChange, QueuedId, QueueMode } from "./channel.ts";
import type { CustomMessage } from "./core.ts";

export type Queued =
  | { readonly mode: QueueMode; readonly id?: string | undefined; readonly text: string; readonly images?: readonly ImageContent[] | undefined }
  | { readonly mode: QueueMode; readonly custom: CustomMessage };

const idOf = (item: Queued) => ("custom" in item ? undefined : item.id);

export class MessageQueue {
  #items: Queued[] = [];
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
    const kept = order.flatMap(({ id, mode, message, images }): Queued[] => {
      const item = before.get(id);
      if (!item) return [];
      return [message === undefined ? { ...item, mode } : { id, mode, text: message, ...(images?.length ? { images } : {}) }];
    });
    this.#items = [...this.#items.filter((item) => !idOf(item)), ...kept];
    return { waiting: this.waiting, withdrawn };
  }
}
