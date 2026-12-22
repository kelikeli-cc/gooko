// Single unified pump for all background delivery sources (`job`, `pr_follow`, `notes_wake`) — P4 (D12, Design §4 & §8).
// Zero `node:sqlite` imports so both production and Tear models exercise the exact same pump logic.

import { randomBytes } from "node:crypto";
import type { ConversationHost } from "../conversations.ts";
import type { WakeGate } from "../gooko/wake-gate.ts";
import type { Store } from "../store.ts";
import {
  type BackgroundClaim,
  type BackgroundIntent,
  type BackgroundReleaseReason,
  type BackgroundSource,
  intentForCustomType,
  type WakeClaimMessage,
  type WakeClaimResponse,
} from "./source.ts";

interface InFlightClaim {
  readonly commandKey: string;
  readonly intent: BackgroundIntent;
  readonly ids: readonly string[];
}

export interface BackgroundPumpDeps {
  readonly gate: WakeGate;
  /**
   * Like `isBusy`, but ignores the single pending `/gooko-wake` internal call itself while checking readiness inside
   * `handleWakeClaim` (returns true only for compaction, settling, queued items, handoff, closing, or another pending RPC).
   */
  readonly isBusyForClaim: (conversationId: string) => boolean;
  /**
   * Synchronously marks `conversationId` as starting a background turn (and reserves a session concurrency slot with
   * zero await gap between check and occupy — Invariant #10). Returns the `runId` (or `true`), or `false` if refused.
   */
  readonly beginBackgroundRun: (conversationId: string) => string | boolean;
  /** Clears the `starting` state set by `beginBackgroundRun` when turn startup fails before `agent_start` (Invariant #11). */
  readonly cancelBackgroundRunIfStarting: (conversationId: string) => void;
  /** Persists a `commands` row for a claimed background delivery (so entries inherit `origin`/`intent`/`details`/`run_id`). */
  readonly recordCommand: (commandKey: string, conversationId: string, claim: BackgroundClaim, runId?: string) => void;
  /** Marks a background delivery command row as `delivered` once its entry lands in `entries`. */
  readonly markCommandDelivered?: (commandKey: string) => void;
  /** Marks a released background delivery command row as `cancelled` so it is never shown as interrupted. */
  readonly markCommandCancelled?: (commandKey: string) => void;
  /** Dispatches `/gooko-wake` to the conversation's Pi child (`host.internal(id, "/gooko-wake")`). */
  readonly wakePi: (conversationId: string) => Promise<boolean>;
  /** Returns owner `userId` and whether `conversationId` is a coding session (for `slotFreed` scan). */
  readonly sessionOwnerOf: (conversationId: string) => string | undefined;
  readonly isStopped: () => boolean;
  readonly retryMs?: number;
  readonly nextCommandKey?: (intent: BackgroundIntent) => string;
  /** Set false in deterministic unit/Tear tests to drive timers manually via `onScheduleTimer`/`poke`. */
  readonly scheduleTimers?: boolean;
  /** Deterministic test hook notified whenever `#schedule` arms a timer while `scheduleTimers === false`. */
  readonly onScheduleTimer?: (conversationId: string, delayMs: number) => void;
  /** Deterministic test hook notified whenever `#clearTimer` cancels a timer while `scheduleTimers === false`. */
  readonly onClearTimer?: (conversationId: string) => void;
}

const DEFAULT_RETRY_MS = 2_000;
const MAX_BACKOFF_MS = 60_000;
const MAX_TIMER_MS = 2_147_000_000;

export class BackgroundPump {
  readonly #deps: BackgroundPumpDeps;
  readonly #retryMs: number;
  readonly #scheduleTimers: boolean;
  readonly #sources: BackgroundSource[] = [];
  readonly #sourceByIntent = new Map<BackgroundIntent, BackgroundSource>();
  readonly #timers = new Map<string, { readonly timer: NodeJS.Timeout; readonly dueAt: number }>();
  readonly #waking = new Set<string>();
  readonly #repoke = new Set<string>();
  readonly #errorBackoff = new Map<string, number>();
  readonly #inFlight = new Map<string, InFlightClaim[]>();
  #disposed = false;

  constructor(deps: BackgroundPumpDeps) {
    this.#deps = deps;
    this.#retryMs = Math.max(50, deps.retryMs ?? DEFAULT_RETRY_MS);
    this.#scheduleTimers = deps.scheduleTimers !== false;
  }

  register(source: BackgroundSource): this {
    if (this.#sourceByIntent.has(source.intent)) {
      throw new Error(`BackgroundSource already registered for intent ${source.intent}`);
    }
    this.#sources.push(source);
    this.#sourceByIntent.set(source.intent, source);
    return this;
  }

  /**
   * Notifies the pump that `conversationId` may have background work ready (new source item, turn settled,
   * attention resolved, or session slot freed). Never spins when blocked by awaiting/running/no_slot.
   */
  poke(conversationId: string, options?: { readonly delayMs?: number }): void {
    if (this.#disposed || this.#deps.isStopped()) return;
    const readyNow = this.#hasReadySource(conversationId);
    const minDelay = readyNow ? 0 : this.#minReadyInMs(conversationId);
    if (!readyNow && minDelay === undefined) {
      this.#clearTimer(conversationId);
      return;
    }
    const delay = options?.delayMs !== undefined ? Math.max(0, options.delayMs) : (minDelay ?? 0);
    if (delay > 0) {
      this.#schedule(conversationId, delay);
      return;
    }
    this.#clearTimer(conversationId);
    if (this.#waking.has(conversationId)) {
      this.#repoke.add(conversationId);
      return;
    }
    this.#attempt(conversationId);
  }

  /** Called whenever a session of `userId` gives up a concurrency slot: scans `userId`'s other pending sessions. */
  slotFreed(userId: string, excludeConversationId?: string): void {
    if (this.#disposed || this.#deps.isStopped()) return;
    for (const convId of this.#allPendingConversations()) {
      if (convId === excludeConversationId || this.#deps.sessionOwnerOf(convId) !== userId) continue;
      this.poke(convId);
    }
  }

  /** Scans every conversation with pending background items across all registered sources (called after boot reconciliation). */
  pokeAllPending(): void {
    if (this.#disposed || this.#deps.isStopped()) return;
    for (const convId of this.#allPendingConversations()) this.poke(convId);
  }

  /**
   * Synchronous claim handler invoked by `/gooko-wake` (`wake_claim` bridge dialog — Design §4 steps 3–4).
   * Zero awaits between checking the 5-question gate (including slot), claiming all ready sources, recording commands,
   * and marking the conversation `starting` (occupying the session slot atomically).
   */
  handleWakeClaim(conversationId: string, piIdle: boolean): WakeClaimResponse {
    if (this.#disposed || this.#deps.isStopped() || !piIdle) return { messages: [] };
    const gate = this.#deps.gate.check(conversationId, { ignoreBusy: true });
    if (!gate.ok || this.#deps.isBusyForClaim(conversationId)) return { messages: [] };

    const readySources = this.#sources.filter((src) => src.pending(conversationId));
    if (readySources.length === 0) return { messages: [] };

    const claimed: { readonly source: BackgroundSource; readonly claim: BackgroundClaim }[] = [];
    const recordedKeys: string[] = [];
    let started = false;
    try {
      for (const source of readySources) {
        const claim = source.claim(conversationId);
        if (claim && claim.ids.length > 0) claimed.push({ source, claim });
      }
      if (claimed.length === 0) return { messages: [] };

      // Synchronously mark the conversation `starting` (reserving a session slot) before handing messages to Pi.
      const runResult = this.#deps.beginBackgroundRun(conversationId);
      if (!runResult) {
        for (const { source, claim } of claimed) source.release(conversationId, claim.ids);
        return { messages: [] };
      }
      const runId = typeof runResult === "string" ? runResult : undefined;
      started = true;

      const messages: WakeClaimMessage[] = [];
      const tracked = this.#inFlight.get(conversationId) ?? [];
      for (const { claim } of claimed) {
        const commandKey = this.#deps.nextCommandKey ? this.#deps.nextCommandKey(claim.intent) : `bg-${claim.intent}-${randomBytes(6).toString("hex")}`;
        this.#deps.recordCommand(commandKey, conversationId, claim, runId);
        recordedKeys.push(commandKey);
        tracked.push({ commandKey, intent: claim.intent, ids: [...claim.ids] });
        messages.push({
          customType: claim.customType,
          content: claim.content,
          display: claim.display,
          details: {
            ...(claim.messageDetails ?? {}),
            commandKey,
            deliveryIds: [...claim.ids],
          },
        });
      }
      this.#inFlight.set(conversationId, tracked);
      return { messages };
    } catch (error) {
      for (const { source, claim } of claimed) source.release(conversationId, claim.ids);
      for (const key of recordedKeys) this.#deps.markCommandCancelled?.(key);
      if (started) this.#deps.cancelBackgroundRunIfStarting(conversationId);
      throw error;
    }
  }

  /**
   * Confirms background deliveries once their `custom_message` entries land in `entries` (Design §4 step 6).
   * Matches by `details.commandKey` (and falls back to `customType` + `details.deliveryIds` / `details.noteIds`).
   */
  onEntriesPersisted(conversationId: string, entries: readonly unknown[]): void {
    const tracked = this.#inFlight.get(conversationId);
    for (const raw of entries) {
      const entry = raw as {
        type?: unknown;
        message?: { role?: unknown; stopReason?: unknown };
        customType?: unknown;
        details?: { commandKey?: unknown; deliveryIds?: unknown; noteIds?: unknown };
      } | null;
      const { role, stopReason } = entry?.message ?? {};
      if (role === "assistant" && stopReason !== "error" && stopReason !== "aborted") for (const source of this.#sources) source.replyStored?.(conversationId);
      if (entry?.type !== "custom_message") continue;
      const cmdKey = typeof entry.details?.commandKey === "string" ? entry.details.commandKey : undefined;
      if (tracked && cmdKey) {
        const idx = tracked.findIndex((item) => item.commandKey === cmdKey);
        if (idx >= 0) {
          const [matched] = tracked.splice(idx, 1);
          this.#errorBackoff.delete(conversationId);
          this.#sourceByIntent.get(matched!.intent)?.delivered(conversationId, matched!.ids);
          this.#deps.markCommandDelivered?.(matched!.commandKey);
          continue;
        }
      }
      // Fallback when entry persisted without an in-memory tracked claim (e.g. direct customType with deliveryIds).
      const intent = intentForCustomType(typeof entry.customType === "string" ? entry.customType : undefined);
      if (!intent) continue;
      const rawIds = Array.isArray(entry.details?.deliveryIds)
        ? entry.details.deliveryIds
        : intent === "notes_wake" && Array.isArray(entry.details?.noteIds)
          ? entry.details.noteIds
          : undefined;
      if (!rawIds || rawIds.length === 0) continue;
      const ids = rawIds.map((id) => String(id));
      this.#errorBackoff.delete(conversationId);
      this.#sourceByIntent.get(intent)?.delivered(conversationId, ids);
      if (cmdKey) this.#deps.markCommandDelivered?.(cmdKey);
      if (tracked) {
        for (let i = tracked.length - 1; i >= 0; i -= 1) {
          if (tracked[i]!.intent === intent && tracked[i]!.ids.every((id) => ids.includes(id))) tracked.splice(i, 1);
        }
      }
    }
    if (tracked && tracked.length === 0) this.#inFlight.delete(conversationId);
  }

  /**
   * Releases claimed-but-unpersisted background items back to pending on one of the 4 explicit failure/boundary events
   * (`send_message_error`, `settled`, `exit`, `wake_failed`/`retired`) — never on a fixed timeout (Design §4).
   */
  releaseUnpersisted(conversationId: string, reason: BackgroundReleaseReason): number {
    const tracked = this.#inFlight.get(conversationId);
    let released = 0;
    if (tracked && tracked.length > 0) {
      this.#inFlight.delete(conversationId);
      for (const item of tracked) {
        this.#sourceByIntent.get(item.intent)?.release(conversationId, item.ids);
        this.#deps.markCommandCancelled?.(item.commandKey);
        released += 1;
      }
    }
    if (reason === "settled" || reason === "exit" || reason === "retired") released += this.#releaseCalls(conversationId, reason);
    if (reason === "send_message_error" || reason === "wake_failed" || reason === "retired") {
      this.#deps.cancelBackgroundRunIfStarting(conversationId);
    }
    if (released > 0 && (reason === "send_message_error" || reason === "exit") && !this.#disposed && !this.#deps.isStopped()) {
      const attempts = (this.#errorBackoff.get(conversationId) ?? 0) + 1;
      this.#errorBackoff.set(conversationId, attempts);
      const delay = reason === "send_message_error" ? Math.min(MAX_BACKOFF_MS, this.#retryMs * 2 ** (attempts - 1)) : this.#retryMs;
      const after = this.#deps.gate.check(conversationId);
      if (after.ok || after.reason === "transient_busy") {
        this.#schedule(conversationId, Math.max(delay, after.ok ? 0 : after.retryAfterMs));
      }
    }
    return released;
  }

  /** What went with a tool call whose result the model did not get to read. A turn that began before this one settled keeps its own. */
  #releaseCalls(conversationId: string, reason: BackgroundReleaseReason): number {
    if (reason === "settled" && this.#deps.gate.running(conversationId)) return 0;
    return this.#sources.reduce((count, source) => count + (source.releaseCalls?.(conversationId) ?? 0), 0);
  }

  /** True when `conversationId` currently holds claimed-but-not-yet-persisted background deliveries. */
  hasInFlightClaims(conversationId: string): boolean {
    return (this.#inFlight.get(conversationId)?.length ?? 0) > 0;
  }

  /** True when a delayed timer is armed for `conversationId`. */
  hasTimer(conversationId: string): boolean {
    return this.#timers.has(conversationId);
  }

  /** Teardown hook when a conversation is archived or deleted (Invariant #8). */
  cancel(conversationId: string): void {
    this.#clearTimer(conversationId);
    this.#waking.delete(conversationId);
    this.#repoke.delete(conversationId);
    this.#errorBackoff.delete(conversationId);
    this.releaseUnpersisted(conversationId, "retired");
  }

  clear(): void {
    for (const entry of this.#timers.values()) clearTimeout(entry.timer);
    this.#timers.clear();
    this.#waking.clear();
    this.#repoke.clear();
  }

  dispose(): void {
    this.#disposed = true;
    this.clear();
    this.#errorBackoff.clear();
    this.#inFlight.clear();
  }

  #hasReadySource(conversationId: string): boolean {
    return this.#sources.some((src) => src.pending(conversationId));
  }

  #minReadyInMs(conversationId: string): number | undefined {
    let min: number | undefined;
    for (const src of this.#sources) {
      const ms = src.readyInMs?.(conversationId);
      if (ms !== undefined && Number.isFinite(ms)) {
        const clamped = Math.max(0, ms);
        min = min === undefined ? clamped : Math.min(min, clamped);
      }
    }
    return min;
  }

  #allPendingConversations(): Set<string> {
    const out = new Set<string>();
    for (const src of this.#sources) {
      for (const id of src.pendingConversations?.() ?? []) out.add(id);
    }
    return out;
  }

  #attempt(conversationId: string): void {
    if (this.#disposed || this.#deps.isStopped() || this.#waking.has(conversationId)) return;
    if (!this.#hasReadySource(conversationId)) {
      const next = this.#minReadyInMs(conversationId);
      if (next === undefined) return;
      if (next > 0 || !this.#hasReadySource(conversationId)) {
        this.#schedule(conversationId, next);
        return;
      }
    }
    const status = this.#deps.gate.check(conversationId);
    if (!status.ok) {
      if (status.reason === "archived") this.#clearTimer(conversationId);
      else if (status.reason === "transient_busy") this.#schedule(conversationId, status.retryAfterMs);
      // `awaiting`, `running`, `no_slot`: wait passively until unblock / settle / slotFreed pokes us.
      return;
    }
    this.#waking.add(conversationId);
    void this.#deps
      .wakePi(conversationId)
      .then((ran) => {
        this.#waking.delete(conversationId);
        const repoked = this.#repoke.delete(conversationId);
        if (this.#disposed || this.#deps.isStopped()) return;
        if (!ran && this.hasInFlightClaims(conversationId)) {
          this.releaseUnpersisted(conversationId, "wake_failed");
        }
        // Re-arm timer or re-attempt if nothing is in flight and work is ready or cooling down.
        if (!this.hasInFlightClaims(conversationId)) {
          if (this.#hasReadySource(conversationId)) {
            const after = this.#deps.gate.check(conversationId);
            if (after.ok) {
              if (repoked) this.#attempt(conversationId);
              else this.#schedule(conversationId, this.#retryMs);
            } else if (after.reason === "transient_busy") {
              this.#schedule(conversationId, after.retryAfterMs);
            }
          } else {
            const next = this.#minReadyInMs(conversationId);
            if (next !== undefined) this.#schedule(conversationId, next);
          }
        }
      })
      .catch((error) => {
        this.#waking.delete(conversationId);
        this.#repoke.delete(conversationId);
        console.error(`background wake for ${conversationId} failed:`, error);
        if (this.#disposed || this.#deps.isStopped()) return;
        this.releaseUnpersisted(conversationId, "wake_failed");
        if (this.#hasReadySource(conversationId)) {
          const after = this.#deps.gate.check(conversationId);
          if (after.ok || after.reason === "transient_busy") {
            this.#schedule(conversationId, Math.max(this.#retryMs, after.ok ? 0 : after.retryAfterMs));
          }
        }
      });
  }

  #schedule(conversationId: string, delayMs: number): void {
    if (this.#disposed || this.#deps.isStopped()) return;
    const clamped = Math.max(0, Math.min(MAX_TIMER_MS, Math.ceil(delayMs)));
    if (!this.#scheduleTimers) {
      this.#deps.onScheduleTimer?.(conversationId, clamped);
      return;
    }
    const dueAt = Date.now() + clamped;
    const existing = this.#timers.get(conversationId);
    if (existing && existing.dueAt <= dueAt) return;
    if (existing) clearTimeout(existing.timer);
    const timer = setTimeout(() => {
      if (this.#timers.get(conversationId)?.timer === timer) this.#timers.delete(conversationId);
      this.#attempt(conversationId);
    }, clamped);
    timer.unref();
    this.#timers.set(conversationId, { timer, dueAt });
  }

  #clearTimer(conversationId: string): void {
    if (!this.#scheduleTimers) {
      this.#deps.onClearTimer?.(conversationId);
      return;
    }
    const existing = this.#timers.get(conversationId);
    if (!existing) return;
    clearTimeout(existing.timer);
    this.#timers.delete(conversationId);
  }
}

/** Standard wiring of `BackgroundPump` onto a `Store` + `ConversationHost` + `WakeGate`. */
export function createHostBackgroundPump(
  store: Pick<Store, "conversation" | "recordCommand" | "setCommandState">,
  host: Pick<ConversationHost, "isBusyForBackgroundClaim" | "beginBackgroundRun" | "cancelBackgroundRunIfStarting" | "internal">,
  gate: WakeGate,
  options: { readonly isStopped: () => boolean; readonly retryMs?: number },
): BackgroundPump {
  return new BackgroundPump({
    gate,
    isBusyForClaim: (id) => host.isBusyForBackgroundClaim(id),
    beginBackgroundRun: (id) => host.beginBackgroundRun(id) ?? false,
    cancelBackgroundRunIfStarting: (id) => host.cancelBackgroundRunIfStarting(id),
    recordCommand: (key, id, claim, runId) => {
      store.recordCommand(
        key,
        id,
        { type: "prompt", message: claim.content },
        { origin: "system", intent: claim.intent, details: claim.commandDetails, runId },
      );
      store.setCommandState(key, "sent", undefined, "started");
    },
    markCommandDelivered: (key) => store.setCommandState(key, "delivered"),
    markCommandCancelled: (key) => store.setCommandState(key, "cancelled"),
    wakePi: (id) => host.internal(id, "/gooko-wake"),
    sessionOwnerOf: (id) => {
      const row = store.conversation(id);
      return row?.kind === "session" ? row.userId : undefined;
    },
    isStopped: options.isStopped,
    retryMs: options.retryMs,
  });
}
