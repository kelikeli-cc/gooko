// Micro-batches high-frequency streaming `text_delta` / `thinking_delta` events per conversation (default 20 ms)
// before ConversationHost assigns monotonic `seq`, cutting WebSocket framing overhead by 60-80% on fixed-bandwidth
// links while preserving strict FIFO ordering ahead of any control, tool, state, entry, or snapshot frame.

import type { LiveEvent } from "./protocol.ts";

export interface CoalesceableDeltaEvent {
  readonly type: "message_update";
  readonly assistantMessageEvent: {
    readonly type: "text_delta" | "thinking_delta";
    readonly contentIndex: number;
    readonly delta: string;
  };
}

interface PendingDelta {
  type: "text_delta" | "thinking_delta";
  contentIndex: number;
  delta: string;
  timer: ReturnType<typeof setTimeout>;
}

const MAX_COALESCED_CHARS = 4096;

function asDeltaEvent(event: LiveEvent): CoalesceableDeltaEvent | undefined {
  if (event.type !== "message_update") return undefined;
  const u = event.assistantMessageEvent;
  if ((u.type !== "text_delta" && u.type !== "thinking_delta") || typeof u.delta !== "string") return undefined;
  return {
    type: "message_update",
    assistantMessageEvent: {
      type: u.type,
      contentIndex: u.contentIndex,
      delta: u.delta,
    },
  };
}

export class LiveDeltaCoalescer {
  readonly #emit: (conversationId: string, event: LiveEvent) => void;
  readonly #intervalMs: number;
  readonly #pending = new Map<string, PendingDelta>();

  constructor(emit: (conversationId: string, event: LiveEvent) => void, intervalMs = 20) {
    this.#emit = emit;
    this.#intervalMs = intervalMs;
  }

  /** Accepts a projected live event: merges adjacent text/thinking deltas, or flushes and emits immediately. */
  push(conversationId: string, event: LiveEvent): void {
    const delta = asDeltaEvent(event);
    if (!delta) {
      this.flush(conversationId);
      this.#emit(conversationId, event);
      return;
    }
    const existing = this.#pending.get(conversationId);
    if (existing && existing.type === delta.assistantMessageEvent.type && existing.contentIndex === delta.assistantMessageEvent.contentIndex) {
      existing.delta += delta.assistantMessageEvent.delta;
      if (existing.delta.length >= MAX_COALESCED_CHARS) this.flush(conversationId);
      return;
    }
    if (existing) this.flush(conversationId);
    const timer = setTimeout(() => this.flush(conversationId), this.#intervalMs);
    timer.unref?.();
    this.#pending.set(conversationId, {
      type: delta.assistantMessageEvent.type,
      contentIndex: delta.assistantMessageEvent.contentIndex,
      delta: delta.assistantMessageEvent.delta,
      timer,
    });
  }

  /** Emits any buffered delta for `conversationId` immediately so ordering before state/entry/snapshot is exact. */
  flush(conversationId: string): void {
    const pending = this.#pending.get(conversationId);
    if (!pending) return;
    this.#pending.delete(conversationId);
    clearTimeout(pending.timer);
    this.#emit(conversationId, {
      type: "message_update",
      assistantMessageEvent: {
        type: pending.type,
        contentIndex: pending.contentIndex,
        delta: pending.delta,
      },
    } satisfies CoalesceableDeltaEvent);
  }

  /** Drops buffered deltas for a closing/retired conversation without emitting. */
  clear(conversationId: string): void {
    const pending = this.#pending.get(conversationId);
    if (!pending) return;
    this.#pending.delete(conversationId);
    clearTimeout(pending.timer);
  }

  clearAll(): void {
    for (const pending of this.#pending.values()) clearTimeout(pending.timer);
    this.#pending.clear();
  }
}
