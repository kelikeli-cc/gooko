// Exclusive time-bounded resource leases for shared host actuators (managed Chrome, CuaDriver).
// Prevents concurrent conversations from fighting over the same browser tabs or desktop input.
import { setTimeout as sleep } from "node:timers/promises";

/** The host computer (one for everyone), or one person's managed Chrome (`browser:<userId>`). */
export type ResourceName = "computer" | `browser:${string}`;

export interface LeaseInfo {
  readonly resource: ResourceName;
  readonly holder: string;
  readonly acquiredAt: number;
  readonly expiresAt: number;
}

export type LeaseAcquireResult =
  { readonly ok: true; readonly lease: LeaseInfo } | { readonly ok: false; readonly holder: string; readonly expiresAt: number; readonly retryAfterMs: number };

const DEFAULT_LEASE_TTL_MS = 120_000;

export class LeaseManager {
  readonly #leases = new Map<ResourceName, LeaseInfo>();
  /** Holders waiting for a resource, first come first served. */
  readonly #waiting = new Map<ResourceName, string[]>();

  /**
   * Waits in turn for `resource` (polling every `pollMs`) until it is `holder`'s, `timeoutMs` passes or `wanted()` turns
   * false; the last failed attempt comes back so the caller can say who holds it.
   */
  async acquireInTurn(
    resource: ResourceName,
    holder: string,
    options: { readonly timeoutMs: number; readonly pollMs?: number; readonly wanted?: () => boolean },
  ): Promise<LeaseAcquireResult> {
    const queue = this.#waiting.get(resource) ?? [];
    this.#waiting.set(resource, queue);
    queue.push(holder);
    try {
      const deadline = Date.now() + options.timeoutMs;
      for (;;) {
        // Not wanted any more (the turn was stopped): never take it. The current holder renews wherever it stands.
        const wanted = options.wanted?.() !== false;
        const current = this.#active(resource, Date.now())?.holder;
        const attempt: LeaseAcquireResult =
          wanted && (current === holder || queue[0] === holder)
            ? this.acquire(resource, holder)
            : { ok: false, holder: current ?? "", expiresAt: deadline, retryAfterMs: Math.max(0, deadline - Date.now()) };
        if (attempt.ok || !wanted || Date.now() >= deadline) return attempt;
        await sleep(options.pollMs ?? 500);
      }
    } finally {
      queue.splice(queue.indexOf(holder), 1);
    }
  }

  acquire(resource: ResourceName, holder: string, ttlMs = DEFAULT_LEASE_TTL_MS, now = Date.now()): LeaseAcquireResult {
    const existing = this.#active(resource, now);
    if (existing && existing.holder !== holder) {
      return {
        ok: false,
        holder: existing.holder,
        expiresAt: existing.expiresAt,
        retryAfterMs: Math.max(0, existing.expiresAt - now),
      };
    }
    const lease: LeaseInfo = {
      resource,
      holder,
      acquiredAt: existing ? existing.acquiredAt : now,
      expiresAt: now + Math.max(1_000, ttlMs),
    };
    this.#leases.set(resource, lease);
    return { ok: true, lease };
  }

  release(resource: ResourceName, holder: string): boolean {
    const existing = this.#leases.get(resource);
    if (!existing || existing.holder !== holder) return false;
    this.#leases.delete(resource);
    return true;
  }

  forceRelease(resource: ResourceName): void {
    this.#leases.delete(resource);
  }

  releaseAll(holder: string): void {
    for (const [resource, lease] of this.#leases) {
      if (lease.holder === holder) this.#leases.delete(resource);
    }
  }

  inspect(resource: ResourceName, now = Date.now()): LeaseInfo | undefined {
    return this.#active(resource, now);
  }

  /** Whether anyone but `holder` has a browser right now. */
  browserInUse(holder?: string, now = Date.now()): boolean {
    return [...this.#leases.keys()].some((resource) => {
      const lease = resource.startsWith("browser:") ? this.#active(resource, now) : undefined;
      return lease !== undefined && lease.holder !== holder;
    });
  }

  #active(resource: ResourceName, now: number): LeaseInfo | undefined {
    const existing = this.#leases.get(resource);
    if (!existing) return undefined;
    if (existing.expiresAt <= now) {
      this.#leases.delete(resource);
      return undefined;
    }
    return existing;
  }
}
