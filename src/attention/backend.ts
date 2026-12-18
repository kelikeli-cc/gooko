// Storage backend contract for `AttentionStore` + zero-dependency in-memory backend (used by Tear models in Bun).
import type { AttentionKind, AttentionResolution } from "../protocol.ts";

export interface StoredAttentionRecord {
  readonly id: string;
  readonly conversationId: string;
  readonly kind: AttentionKind;
  readonly payloadJson: string;
  readonly runId: string | null;
  readonly heldForJson: string | null;
  readonly createdAt: number;
  readonly expiresAt: number | null;
  readonly resolvedAt: number | null;
  readonly resolution: AttentionResolution | null;
  readonly resolvedBy: string | null;
}

export interface AttentionBackend {
  get(id: string): StoredAttentionRecord | undefined;
  selectOpen(conversationId: string): StoredAttentionRecord[];
  selectAllOpenUpdates(): StoredAttentionRecord[];
  selectDueExpired(now: number): StoredAttentionRecord[];
  hasOpen(conversationId: string): boolean;
  openKinds(conversationId: string): AttentionKind[];
  earliestOpenExpiry(): number | null;
  insert(record: StoredAttentionRecord): void;
  markResolved(id: string, resolution: AttentionResolution, by: string, now: number): boolean;
  updateHeldFor(id: string, heldForJson: string): void;
  transaction<T>(fn: () => T): T;
}

/** Deterministic in-memory backend (supports `snapshot()` / `restore()` to simulate real server restarts in Tear). */
export class MemoryAttentionBackend implements AttentionBackend {
  readonly #rows = new Map<string, StoredAttentionRecord>();

  get(id: string): StoredAttentionRecord | undefined {
    return this.#rows.get(id);
  }

  selectOpen(conversationId: string): StoredAttentionRecord[] {
    return [...this.#rows.values()].filter((r) => r.conversationId === conversationId && r.resolvedAt === null).sort((a, b) => a.createdAt - b.createdAt);
  }

  selectAllOpenUpdates(): StoredAttentionRecord[] {
    return [...this.#rows.values()].filter((r) => r.kind === "update" && r.resolvedAt === null).sort((a, b) => a.createdAt - b.createdAt);
  }

  selectDueExpired(now: number): StoredAttentionRecord[] {
    return [...this.#rows.values()]
      .filter((r) => r.resolvedAt === null && r.expiresAt !== null && r.expiresAt <= now)
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  hasOpen(conversationId: string): boolean {
    for (const r of this.#rows.values()) {
      if (r.conversationId === conversationId && r.resolvedAt === null) return true;
    }
    return false;
  }

  openKinds(conversationId: string): AttentionKind[] {
    const present = new Set<AttentionKind>();
    for (const r of this.#rows.values()) {
      if (r.conversationId === conversationId && r.resolvedAt === null) present.add(r.kind);
    }
    return (["question", "update", "secret"] as const).filter((k) => present.has(k));
  }

  earliestOpenExpiry(): number | null {
    let min: number | null = null;
    for (const r of this.#rows.values()) {
      if (r.resolvedAt === null && r.expiresAt !== null) {
        if (min === null || r.expiresAt < min) min = r.expiresAt;
      }
    }
    return min;
  }

  insert(record: StoredAttentionRecord): void {
    this.#rows.set(record.id, record);
  }

  markResolved(id: string, resolution: AttentionResolution, by: string, now: number): boolean {
    const cur = this.#rows.get(id);
    if (!cur || cur.resolvedAt !== null) return false;
    this.#rows.set(id, { ...cur, resolvedAt: now, resolution, resolvedBy: by });
    return true;
  }

  updateHeldFor(id: string, heldForJson: string): void {
    const cur = this.#rows.get(id);
    if (!cur || cur.resolvedAt !== null) return;
    this.#rows.set(id, { ...cur, heldForJson });
  }

  transaction<T>(fn: () => T): T {
    const backup = new Map(this.#rows);
    try {
      return fn();
    } catch (error) {
      this.#rows.clear();
      for (const [k, v] of backup) this.#rows.set(k, v);
      throw error;
    }
  }
}
