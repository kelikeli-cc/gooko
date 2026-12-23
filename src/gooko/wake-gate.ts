// Unified 5-question wake-readiness gate.
// Per-source unblock subscriptions and deferral maps were replaced in P4 by `BackgroundPump` (`src/background/pump.ts`).

export type WakeGateStatus =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "archived" | "awaiting" | "running" | "no_slot" }
  | { readonly ok: false; readonly reason: "transient_busy"; readonly retryAfterMs: number };

export interface WakeGateDeps {
  readonly isArchived: (conversationId: string) => boolean;
  readonly awaitingOwnerInput: (conversationId: string) => boolean;
  readonly isRunning: (conversationId: string) => boolean;
  /** Whether a session has a free per-person concurrency slot (always true for non-sessions). */
  readonly sessionSlotFree?: (conversationId: string) => boolean;
  /** Transient non-turn busy state (compacting, starting Pi, settling, pending RPCs). */
  readonly isBusy: (conversationId: string) => boolean;
  /** Retry delay when transiently busy (default 500 ms). */
  readonly busyRetryMs?: number;
}

export class WakeGate {
  readonly #deps: WakeGateDeps;
  readonly #busyRetryMs: number;

  constructor(deps: WakeGateDeps) {
    this.#deps = deps;
    this.#busyRetryMs = Math.max(50, deps.busyRetryMs ?? 500);
  }

  /** Whether a turn runs, whatever else holds a wake off. */
  running(conversationId: string): boolean {
    return this.#deps.isRunning(conversationId);
  }

  /**
   * Five-question readiness check in canonical order (plan §8):
   * 1. archived -> stop
   * 2. awaiting owner attention -> wait passively until resolved
   * 3. running (starting or streaming turn) -> wait passively until settled
   * 4. no free session slot -> wait passively until a slot frees
   * 5. transiently busy (compacting / starting / settling) -> retry shortly
   */
  check(conversationId: string, options?: { readonly ignoreBusy?: boolean }): WakeGateStatus {
    if (this.#deps.isArchived(conversationId)) return { ok: false, reason: "archived" };
    if (this.#deps.awaitingOwnerInput(conversationId)) return { ok: false, reason: "awaiting" };
    if (this.#deps.isRunning(conversationId)) return { ok: false, reason: "running" };
    if (this.#deps.sessionSlotFree && !this.#deps.sessionSlotFree(conversationId)) return { ok: false, reason: "no_slot" };
    if (!options?.ignoreBusy && this.#deps.isBusy(conversationId)) {
      return { ok: false, reason: "transient_busy", retryAfterMs: this.#busyRetryMs };
    }
    return { ok: true };
  }
}
