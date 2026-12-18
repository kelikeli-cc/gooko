// Concurrency semaphore, timed AbortSignal composition, and abort-racing helpers for subagent runs.

interface SemaphoreWaiter {
  resolve: () => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export class ConcurrencySemaphore {
  readonly #limit: number;
  #active = 0;
  readonly #waiters: SemaphoreWaiter[] = [];

  constructor(limit: number) {
    this.#limit = Math.max(1, limit);
  }

  /** True when acquiring now will not queue behind running slots. */
  hasAvailableSlot(): boolean {
    return this.#active < this.#limit;
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw new Error("Aborted while waiting for a subagent slot");
    if (this.#active < this.#limit) {
      this.#active += 1;
      return this.#releaseOnce();
    }
    await new Promise<void>((resolve, reject) => {
      const entry: SemaphoreWaiter = { resolve, reject, signal };
      if (signal) {
        entry.onAbort = () => {
          const idx = this.#waiters.indexOf(entry);
          if (idx >= 0) this.#waiters.splice(idx, 1);
          reject(new Error("Aborted while waiting for a subagent slot"));
        };
        signal.addEventListener("abort", entry.onAbort, { once: true });
      }
      this.#waiters.push(entry);
    });
    // Ownership of the active slot was already transferred synchronously in `#releaseOnce()`.
    const release = this.#releaseOnce();
    if (signal?.aborted) {
      release();
      throw new Error("Aborted while waiting for a subagent slot");
    }
    return release;
  }

  #releaseOnce(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.#waiters.shift();
      if (next) {
        if (next.signal && next.onAbort) next.signal.removeEventListener("abort", next.onAbort);
        // Transfer `#active` directly without decrementing so no concurrent caller can slip in before `next` resumes.
        next.resolve();
        return;
      }
      this.#active = Math.max(0, this.#active - 1);
    };
  }
}

/** Races an async tool call against an AbortSignal so unresponsive tools never hold a concurrency slot past deadline. */
export function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined, onAbort: () => T): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    void promise.catch(() => undefined);
    return Promise.resolve(onAbort());
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const handleAbort = () => {
      if (settled) return;
      settled = true;
      resolve(onAbort());
    };
    signal.addEventListener("abort", handleAbort, { once: true });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", handleAbort);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", handleAbort);
        reject(err);
      },
    );
  });
}

export function createTimedSignal(
  parent: AbortSignal | undefined,
  timeoutMs: number,
): { readonly signal: AbortSignal; readonly timedOut: () => boolean; readonly dispose: () => void } {
  const controller = new AbortController();
  let didTimeout = false;
  const onParentAbort = () => controller.abort();
  if (parent) {
    if (parent.aborted) {
      controller.abort();
    } else {
      parent.addEventListener("abort", onParentAbort, { once: true });
    }
  }
  const timer = setTimeout(
    () => {
      didTimeout = true;
      controller.abort();
    },
    Math.max(1, timeoutMs),
  );
  timer.unref?.();
  return {
    signal: controller.signal,
    timedOut: () => didTimeout && !parent?.aborted,
    dispose: () => {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onParentAbort);
    },
  };
}
