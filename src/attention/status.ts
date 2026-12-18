// Pure conversation status function (D17) and change-detecting publisher (Codex `thread_status.rs` pattern).
// Single place that maps `{ running, openAttention }` -> `idle | running | waiting(on)`. A running conversation also says
// since when (`runStartedAt`): a new run opening while another settles is a change the apps must hear about.

import type { AttentionKind } from "../protocol.ts";

export type ConversationPhaseStatus =
  { readonly phase: "idle" } | { readonly phase: "running"; readonly since?: number } | { readonly phase: "waiting"; readonly on: readonly AttentionKind[] };

const KIND_ORDER: readonly AttentionKind[] = ["question", "update", "secret"];

export interface StatusInput {
  readonly running: boolean;
  readonly openAttention: readonly AttentionKind[];
  readonly runStartedAt?: number;
  readonly askingInTurn?: boolean;
}

/**
 * Pure status computation (D17): running wins over waiting, except a run waiting on an `ask_user` card in its turn
 * (`askingInTurn`, src/conversation-asks.ts); otherwise open attention means waiting; else idle.
 */
export function computeConversationStatus(input: StatusInput): ConversationPhaseStatus {
  if (input.running && !input.askingInTurn) return input.runStartedAt === undefined ? { phase: "running" } : { phase: "running", since: input.runStartedAt };
  if (input.openAttention.length > 0) {
    const present = new Set(input.openAttention);
    const on = KIND_ORDER.filter((k) => present.has(k));
    if (on.length > 0) return { phase: "waiting", on };
  }
  return { phase: "idle" };
}

export function conversationStatusEqual(a: ConversationPhaseStatus | undefined, b: ConversationPhaseStatus): boolean {
  if (!a || a.phase !== b.phase) return false;
  if (a.phase === "running" && b.phase === "running") return a.since === b.since;
  if (a.phase !== "waiting" || b.phase !== "waiting") return true;
  return a.on.length === b.on.length && a.on.every((k, i) => k === b.on[i]);
}

/** Tracks last-published `ConversationPhaseStatus` per conversation and emits only on real transitions. */
export class ConversationStatusTracker {
  readonly #last = new Map<string, ConversationPhaseStatus>();

  get(conversationId: string): ConversationPhaseStatus | undefined {
    return this.#last.get(conversationId);
  }

  /** Recomputes status; calls `onChange` only when the status actually changed. Returns `{ status, changed }`. */
  recompute(
    conversationId: string,
    input: StatusInput,
    onChange?: (status: ConversationPhaseStatus) => void,
  ): { readonly status: ConversationPhaseStatus; readonly changed: boolean } {
    const next = computeConversationStatus(input);
    const prev = this.#last.get(conversationId);
    if (conversationStatusEqual(prev, next)) {
      return { status: next, changed: false };
    }
    this.#last.set(conversationId, next);
    onChange?.(next);
    return { status: next, changed: true };
  }

  forget(conversationId: string): void {
    this.#last.delete(conversationId);
  }
}
