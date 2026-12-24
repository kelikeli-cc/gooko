// Single authoritative store for all pending owner-attention items (`question`, `update`, `secret`).
// Zero `node:sqlite` imports so both production (`SqliteAttentionBackend`) and Tear models (`MemoryAttentionBackend`)
// exercise the exact same implementation.

import type { AttentionItem, AttentionKind, AttentionResolution, PendingSecretRequest, PendingUpdateCard, QuestionAttentionPayload } from "../protocol.ts";
import type { AttentionBackend, StoredAttentionRecord } from "./backend.ts";

export type AttentionPayload = QuestionAttentionPayload | PendingUpdateCard | PendingSecretRequest;

export interface AttentionRow {
  readonly id: string;
  readonly conversationId: string;
  readonly kind: AttentionKind;
  readonly payload: AttentionPayload;
  readonly runId: string | null;
  readonly heldFor: readonly string[];
  readonly createdAt: number;
  readonly expiresAt: number | null;
  readonly resolvedAt: number | null;
  readonly resolution: AttentionResolution | null;
  readonly resolvedBy: string | null;
}

export interface OpenAttentionInput {
  readonly id: string;
  readonly conversationId: string;
  readonly kind: AttentionKind;
  readonly payload: AttentionPayload;
  readonly runId?: string;
  readonly expiresAt?: number;
}

export interface AttentionCallbacks {
  /** Fired once per mutation that changes a conversation's visible attention set or submitting state. */
  readonly onChanged?: (conversationId: string) => void;
  /** Fired for each item that transitions from open -> resolved (guaranteed at most once per item). */
  readonly onResolved?: (row: AttentionRow, resolution: AttentionResolution) => void;
  /** Fired when a conversation transitions from having open attention items to having none. */
  readonly onUnblocked?: (conversationId: string, reason: AttentionResolution) => void;
}

export interface PeerHoldResponse {
  readonly sent: false;
  readonly error: string;
  readonly running: boolean;
  readonly pending_questions?: readonly string[];
  readonly pending_update?: { readonly request: string; readonly behind: number };
  readonly pending_secret?: { readonly name: string; readonly label?: string };
}

/** A question whose agent goes on with what does not depend on it: nothing waits for the answer. */
export const keepsWorking = (row: Pick<AttentionRow, "kind" | "payload">): boolean =>
  row.kind === "question" && (row.payload as QuestionAttentionPayload).keepsWorking === true;

const MAX_TIMER_MS = 2_147_000_000;

function parseHeldFor(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function toRow(r: StoredAttentionRecord): AttentionRow {
  return {
    id: r.id,
    conversationId: r.conversationId,
    kind: r.kind,
    payload: JSON.parse(r.payloadJson) as AttentionPayload,
    runId: r.runId,
    heldFor: parseHeldFor(r.heldForJson),
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    resolvedAt: r.resolvedAt,
    resolution: r.resolution,
    resolvedBy: r.resolvedBy,
  };
}

function clipSummary(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max - 1)}…`;
}

/** Order: `question` / `update` first, then questions the agent goes on without, then `secret` (oldest first within each group). */
function sortOpenRows(rows: readonly AttentionRow[]): AttentionRow[] {
  const rank = (row: AttentionRow) => (row.kind === "secret" ? 2 : keepsWorking(row) ? 1 : 0);
  return [...rows].sort((a, b) => rank(a) - rank(b) || a.createdAt - b.createdAt);
}

export class AttentionStore {
  readonly #backend: AttentionBackend;
  readonly #now: () => number;
  readonly #scheduleTimer: boolean;
  #callbacks: AttentionCallbacks = {};
  readonly #resolvedListeners = new Set<(row: AttentionRow, resolution: AttentionResolution) => void>();
  /** In-memory answer occupancy (`attentionId -> commandKey`). Cleared on commit, release, or restart. */
  readonly #claims = new Map<string, string>();
  #expiryTimer: NodeJS.Timeout | undefined;
  #disposed = false;
  #lastSecretCreatedAt = 0;

  constructor(backend: AttentionBackend, options?: { readonly now?: () => number; readonly scheduleTimer?: boolean }) {
    this.#backend = backend;
    this.#now = options?.now ?? Date.now;
    this.#scheduleTimer = options?.scheduleTimer !== false;
  }

  setCallbacks(callbacks: AttentionCallbacks): void {
    this.#callbacks = callbacks;
  }

  /** Subscribes an auxiliary listener to item resolutions without replacing primary callbacks. */
  addResolvedListener(listener: (row: AttentionRow, resolution: AttentionResolution) => void): () => void {
    this.#resolvedListeners.add(listener);
    return () => {
      this.#resolvedListeners.delete(listener);
    };
  }

  #emitResolved(row: AttentionRow, resolution: AttentionResolution): void {
    this.#callbacks.onResolved?.(row, resolution);
    for (const listener of [...this.#resolvedListeners]) listener(row, resolution);
  }

  #isActive(row: AttentionRow, now = this.#now()): boolean {
    return row.resolvedAt === null && (row.expiresAt === null || row.expiresAt > now);
  }

  /** Arms the single timer for the earliest open `expires_at` (call once after boot & callbacks are wired). */
  start(): void {
    this.#disposed = false;
    this.expireDue();
    this.#armExpiryTimer();
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#expiryTimer) {
      clearTimeout(this.#expiryTimer);
      this.#expiryTimer = undefined;
    }
    this.#claims.clear();
  }

  /**
   * Opens a new attention item, superseding conflicting open items and emitting one change notification. Questions the
   * agent goes on without stay open beside any other.
   */
  open(input: OpenAttentionInput): AttentionRow {
    const now = this.#now();
    const superseded: AttentionRow[] = [];
    this.#backend.transaction(() => {
      const existing = this.#backend.selectOpen(input.conversationId).map(toRow);
      if (keepsWorking(input)) {
        // It takes nobody's place.
      } else if (input.kind === "question" || input.kind === "update") {
        for (const row of existing) {
          if ((row.kind === "question" || row.kind === "update") && !keepsWorking(row)) {
            if (this.#backend.markResolved(row.id, "superseded", input.id, now)) {
              superseded.push({ ...row, resolvedAt: now, resolution: "superseded", resolvedBy: input.id });
            }
          }
        }
      } else if (input.kind === "secret") {
        const name = (input.payload as PendingSecretRequest).name;
        for (const row of existing) {
          if (row.kind === "secret" && (row.payload as PendingSecretRequest).name === name) {
            if (this.#backend.markResolved(row.id, "superseded", input.id, now)) {
              superseded.push({ ...row, resolvedAt: now, resolution: "superseded", resolvedBy: input.id });
            }
          }
        }
      }
      let createdAt: number;
      if (input.kind === "secret") {
        if (superseded.length > 0) {
          createdAt = Math.min(...superseded.map((s) => s.createdAt));
        } else {
          const maxOpenSecret = existing.reduce((max, row) => (row.kind === "secret" ? Math.max(max, row.createdAt) : max), 0);
          this.#lastSecretCreatedAt = Math.max(now, this.#lastSecretCreatedAt + 1, maxOpenSecret + 1);
          createdAt = this.#lastSecretCreatedAt;
        }
      } else {
        createdAt = now;
      }
      this.#backend.insert({
        id: input.id,
        conversationId: input.conversationId,
        kind: input.kind,
        payloadJson: JSON.stringify(input.payload),
        runId: input.runId ?? null,
        heldForJson: null,
        createdAt,
        expiresAt: input.expiresAt ?? null,
        resolvedAt: null,
        resolution: null,
        resolvedBy: null,
      });
    });

    for (const old of superseded) {
      this.#claims.delete(old.id);
      this.#emitResolved(old, "superseded");
    }
    this.#armExpiryTimer();
    this.#callbacks.onChanged?.(input.conversationId);
    return this.get(input.id)!;
  }

  get(id: string): AttentionRow | undefined {
    const rec = this.#backend.get(id);
    return rec ? toRow(rec) : undefined;
  }

  /** All unresolved, unexpired rows for a conversation, what the conversation stands still on first: `question`/`update`, the questions its agent goes on without, `secret` (zero side effects). */
  openRows(conversationId: string): AttentionRow[] {
    const now = this.#now();
    return sortOpenRows(
      this.#backend
        .selectOpen(conversationId)
        .map(toRow)
        .filter((r) => this.#isActive(r, now)),
    );
  }

  /** Wire projection (`AttentionItem[]`) for `Dock.attention`, attaching `submitting` and secret `more` counts. */
  openItems(conversationId: string): AttentionItem[] {
    // An answer on its way may wait for the running turn's next step: the next card shows meanwhile.
    const open = this.openRows(conversationId);
    const rows = [...open.filter((r) => !this.#claims.has(r.id)), ...open.filter((r) => this.#claims.has(r.id))];
    const secrets = rows.filter((r) => r.kind === "secret");
    return rows.map((row): AttentionItem => {
      const submitting = this.#claims.has(row.id);
      if (row.kind === "question") {
        return {
          id: row.id,
          kind: "question",
          createdAt: row.createdAt,
          ...(submitting ? { submitting: true } : {}),
          payload: row.payload as QuestionAttentionPayload,
        };
      }
      if (row.kind === "update") {
        return {
          id: row.id,
          kind: "update",
          createdAt: row.createdAt,
          ...(row.expiresAt !== null ? { expiresAt: row.expiresAt } : {}),
          ...(submitting ? { submitting: true } : {}),
          payload: row.payload as PendingUpdateCard,
        };
      }
      const sec = row.payload as PendingSecretRequest;
      const idx = secrets.findIndex((s) => s.id === row.id);
      const remaining = idx >= 0 ? secrets.length - idx - 1 : 0;
      return {
        id: row.id,
        kind: "secret",
        createdAt: row.createdAt,
        ...(row.expiresAt !== null ? { expiresAt: row.expiresAt } : {}),
        payload: remaining > 0 ? { ...sec, more: remaining } : sec,
      };
    });
  }

  hasOpen(conversationId: string): boolean {
    return this.openRows(conversationId).length > 0;
  }

  /** Whether something open keeps the conversation standing still: anything but a question its agent goes on without. */
  hasBlocking(conversationId: string): boolean {
    return this.openRows(conversationId).some((row) => !keepsWorking(row));
  }

  /** Whether a question its agent goes on without is still to be answered. */
  asksWhileWorking(conversationId: string): boolean {
    return this.openRows(conversationId).some((row) => keepsWorking(row) && !this.#claims.has(row.id));
  }

  openKinds(conversationId: string): AttentionKind[] {
    const present = new Set(this.openRows(conversationId).map((r) => r.kind));
    return (["question", "update", "secret"] as const).filter((k) => present.has(k));
  }

  /** Concise question titles from the open `question` item (replaces `extractPendingAskQuestions`). */
  questionSummaries(conversationId: string): string[] {
    const q = this.openRows(conversationId).find((r) => r.kind === "question");
    if (!q) return [];
    const payload = q.payload as QuestionAttentionPayload;
    return payload.questions.slice(0, 4).map((item) => clipSummary(item.header ? `${item.header}：${item.question}` : item.question, 140));
  }

  /** Returns the first open `secret` payload (with `more` count if others wait behind it). */
  firstOpenSecret(conversationId: string): PendingSecretRequest | undefined {
    const secrets = this.openRows(conversationId).filter((r) => r.kind === "secret");
    if (secrets.length === 0) return undefined;
    const first = secrets[0]!.payload as PendingSecretRequest;
    return secrets.length > 1 ? { ...first, more: secrets.length - 1 } : first;
  }

  /** Finds an open `secret` row by id, else by secret name. */
  findOpenSecret(conversationId: string, requestId?: string, name?: string): AttentionRow | undefined {
    const secrets = this.openRows(conversationId).filter((r) => r.kind === "secret");
    return (
      (requestId ? secrets.find((r) => r.id === requestId) : undefined) ??
      (name ? secrets.find((r) => (r.payload as PendingSecretRequest).name === name) : undefined)
    );
  }

  /** Finds an open, unexpired `update` row by its request id (zero side effects). */
  findOpenUpdate(requestId: string): AttentionRow | undefined {
    const row = this.get(requestId);
    return row && row.kind === "update" && this.#isActive(row) ? row : undefined;
  }

  /**
   * THE single exit for resolving one attention item.
   * Guaranteed idempotent: resolves at most once, emits at most one dock change and one unblock notification.
   */
  resolve(
    id: string,
    resolution: AttentionResolution,
    by: string,
    options?: { readonly silentChanged?: boolean; readonly deferUnblocked?: boolean },
  ): AttentionRow | undefined {
    const existing = this.get(id);
    if (!existing || existing.resolvedAt !== null) return undefined;
    const now = this.#now();
    if (!this.#backend.markResolved(id, resolution, by, now)) return undefined;
    this.#claims.delete(id);
    const resolved: AttentionRow = { ...existing, resolvedAt: now, resolution, resolvedBy: by };
    this.#armExpiryTimer();
    this.#emitResolved(resolved, resolution);
    if (!options?.silentChanged) this.#callbacks.onChanged?.(resolved.conversationId);
    if (!options?.deferUnblocked && !this.hasOpen(resolved.conversationId)) {
      this.#callbacks.onUnblocked?.(resolved.conversationId, resolution);
    }
    return resolved;
  }

  /** Fires `onUnblocked` once if the conversation currently has no open attention items (paired with `deferUnblocked`). */
  notifyUnblockedIfClear(conversationId: string, reason: AttentionResolution): void {
    if (!this.hasOpen(conversationId)) {
      this.#callbacks.onUnblocked?.(conversationId, reason);
    }
  }

  /**
   * Atomically resolves matching open items in one conversation (e.g. Stop, supersede, retire),
   * emitting at most ONE dock event per call even when multiple items resolve together.
   */
  resolveConversation(
    conversationId: string,
    resolution: AttentionResolution,
    by: string,
    filter?: (row: AttentionRow) => boolean,
    options?: { readonly silentChanged?: boolean; readonly deferUnblocked?: boolean },
  ): AttentionRow[] {
    const open = this.#backend.selectOpen(conversationId).map(toRow);
    const targets = filter ? open.filter(filter) : open;
    if (targets.length === 0) return [];
    const now = this.#now();
    const resolved: AttentionRow[] = [];
    this.#backend.transaction(() => {
      for (const row of targets) {
        if (this.#backend.markResolved(row.id, resolution, by, now)) {
          resolved.push({ ...row, resolvedAt: now, resolution, resolvedBy: by });
        }
      }
    });
    if (resolved.length === 0) return [];
    for (const row of resolved) {
      this.#claims.delete(row.id);
      this.#emitResolved(row, resolution);
    }
    this.#armExpiryTimer();
    if (!options?.silentChanged) this.#callbacks.onChanged?.(conversationId);
    if (!options?.deferUnblocked && !this.hasOpen(conversationId)) {
      this.#callbacks.onUnblocked?.(conversationId, resolution);
    }
    return resolved;
  }

  /** On boot, retire all open `update` cards (their commit target belonged to the pre-restart process). */
  retireUpdatesOnBoot(): AttentionRow[] {
    return this.#resolveAllOpenUpdates("retired", "restart");
  }

  /** Retires all open `update` cards across all conversations when the owner starts an update from Settings. */
  retireAllUpdates(by = "settings"): AttentionRow[] {
    return this.#resolveAllOpenUpdates("superseded", by);
  }

  /** Two-phase `answer` claim: occupies the open `question`/`update` while the command hands off to Pi. */
  claimForAnswer(
    conversationId: string,
    requestId: string,
    commandKey: string,
    options?: { readonly silentChanged?: boolean },
  ): { readonly ok: true; readonly row: AttentionRow } | { readonly ok: false; readonly reason: "already_resolved" | "submitting" } {
    const row = this.get(requestId);
    if (!row || row.conversationId !== conversationId || (row.kind !== "question" && row.kind !== "update") || !this.#isActive(row)) {
      return { ok: false, reason: "already_resolved" };
    }
    const existingClaim = this.#claims.get(requestId);
    if (existingClaim && existingClaim !== commandKey) {
      return { ok: false, reason: "submitting" };
    }
    if (existingClaim !== commandKey) {
      this.#claims.set(requestId, commandKey);
      if (!options?.silentChanged) this.#callbacks.onChanged?.(conversationId);
    }
    return { ok: true, row };
  }

  /** Releases an in-memory `answer` claim on handoff failure or cancellation, restoring the card cleanly. */
  releaseAnswerClaim(requestId: string, commandKey: string, options?: { readonly silentChanged?: boolean }): boolean {
    if (this.#claims.get(requestId) !== commandKey) return false;
    this.#claims.delete(requestId);
    const row = this.get(requestId);
    if (!options?.silentChanged && row && this.#isActive(row)) {
      this.#callbacks.onChanged?.(row.conversationId);
    }
    return true;
  }

  /** Releases any in-memory `answer` claims owned by the given cancelled/dropped command keys. */
  releaseAnswerClaimsByKeys(commandKeys: readonly string[], options?: { readonly silentChanged?: boolean }): number {
    if (commandKeys.length === 0 || this.#claims.size === 0) return 0;
    const keySet = new Set(commandKeys);
    const affected = new Set<string>();
    let released = 0;
    for (const [requestId, ownerKey] of [...this.#claims.entries()]) {
      if (!keySet.has(ownerKey)) continue;
      this.#claims.delete(requestId);
      released += 1;
      const row = this.get(requestId);
      if (row && this.#isActive(row)) affected.add(row.conversationId);
    }
    if (!options?.silentChanged) {
      for (const convId of affected) this.#callbacks.onChanged?.(convId);
    }
    return released;
  }

  /** Releases orphaned in-memory `answer` claims for `conversationId` whose owner key is not in `keepCommandKeys`. */
  releaseAnswerClaimsForConversation(conversationId: string, keepCommandKeys?: ReadonlySet<string>, options?: { readonly silentChanged?: boolean }): number {
    if (this.#claims.size === 0) return 0;
    let released = 0;
    let changed = false;
    for (const [requestId, ownerKey] of [...this.#claims.entries()]) {
      if (keepCommandKeys?.has(ownerKey)) continue;
      const row = this.get(requestId);
      if (!row || row.conversationId !== conversationId) continue;
      this.#claims.delete(requestId);
      released += 1;
      if (this.#isActive(row)) changed = true;
    }
    if (changed && !options?.silentChanged) this.#callbacks.onChanged?.(conversationId);
    return released;
  }

  /** Commits a claimed (or open) `answer` once Pi accepts it, resolving the item as `"answered"`. */
  commitAnswerClaim(requestId: string, commandKey: string): AttentionRow | undefined {
    const existingClaim = this.#claims.get(requestId);
    if (existingClaim && existingClaim !== commandKey) return undefined;
    return this.resolve(requestId, "answered", commandKey);
  }

  claimedBy(requestId: string): string | undefined {
    return this.#claims.get(requestId);
  }

  /**
   * Peer message one-time hold.
   * If `targetConversationId` has open attention items that have NOT yet been shown to `readerConversationId`,
   * records `readerConversationId` in `held_for` on every open item and returns the hold payload.
   * Sending again while the same open items already list `readerConversationId` returns `undefined` (allowed through).
   * A question the agent goes on without holds nothing: the conversation does not wait on it.
   */
  checkPeerHold(targetConversationId: string, readerConversationId: string, running: boolean): PeerHoldResponse | undefined {
    const relevant = this.openRows(targetConversationId).filter((row) => !keepsWorking(row));
    if (relevant.length === 0) return undefined;
    if (relevant.every((row) => row.heldFor.includes(readerConversationId))) {
      return undefined;
    }
    this.#backend.transaction(() => {
      for (const row of relevant) {
        if (row.heldFor.includes(readerConversationId)) continue;
        this.#backend.updateHeldFor(row.id, JSON.stringify([...row.heldFor, readerConversationId]));
      }
    });

    const questions = this.questionSummaries(targetConversationId);
    const updateRow = relevant.find((r) => r.kind === "update");
    const updateCard = updateRow ? (updateRow.payload as PendingUpdateCard) : undefined;
    const secretRow = relevant.find((r) => r.kind === "secret");
    const secretCard = secretRow ? (secretRow.payload as PendingSecretRequest) : undefined;

    return {
      sent: false,
      error:
        "Not sent: this conversation is currently waiting for your person to answer a pending question, update confirmation, or secret request. " +
        "Do not interrupt it with unrelated work; if you are relaying your person's answer or still need to send this message, send it again and it goes through.",
      running,
      ...(questions.length > 0 ? { pending_questions: questions } : {}),
      ...(updateCard ? { pending_update: { request: updateCard.request, behind: updateCard.behind } } : {}),
      ...(secretCard ? { pending_secret: { name: secretCard.name, ...(secretCard.label ? { label: secretCard.label } : {}) } } : {}),
    };
  }

  /** Expires all open rows whose `expires_at <= now()`, emitting at most one dock event per affected conversation. */
  expireDue(): AttentionRow[] {
    const now = this.#now();
    const due = this.#backend.selectDueExpired(now).map(toRow);
    if (due.length === 0) return [];
    const byConv = new Map<string, Set<string>>();
    for (const row of due) {
      const set = byConv.get(row.conversationId) ?? new Set<string>();
      set.add(row.id);
      byConv.set(row.conversationId, set);
    }
    const allResolved: AttentionRow[] = [];
    for (const [convId, ids] of byConv) {
      allResolved.push(...this.resolveConversation(convId, "expired", "expiry", (r) => ids.has(r.id)));
    }
    return allResolved;
  }

  #resolveAllOpenUpdates(resolution: AttentionResolution, by: string): AttentionRow[] {
    const rows = this.#backend.selectAllOpenUpdates().map(toRow);
    if (rows.length === 0) return [];
    const convs = [...new Set(rows.map((r) => r.conversationId))];
    const allResolved: AttentionRow[] = [];
    for (const convId of convs) {
      allResolved.push(...this.resolveConversation(convId, resolution, by, (r) => r.kind === "update"));
    }
    return allResolved;
  }

  #armExpiryTimer(): void {
    if (this.#expiryTimer) {
      clearTimeout(this.#expiryTimer);
      this.#expiryTimer = undefined;
    }
    if (this.#disposed || !this.#scheduleTimer) return;
    const nextAt = this.#backend.earliestOpenExpiry();
    if (nextAt === null) return;
    const delay = Math.max(0, Math.min(MAX_TIMER_MS, nextAt - this.#now()));
    this.#expiryTimer = setTimeout(() => {
      this.#expiryTimer = undefined;
      if (this.#disposed) return;
      this.expireDue();
      this.#armExpiryTimer();
    }, delay);
    this.#expiryTimer.unref();
  }
}
