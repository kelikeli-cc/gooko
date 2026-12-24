// Which delegated results wait for each other before waking the assistant that handed the work out: only work handed
// out in one turn of it (parallel sessions it started together), and a result never waits longer than `maxWaitMs`.
// In memory: after a restart nothing waits.

import type { ConversationRow } from "../store.ts";

/** The longest a delegated result waits for the rest of its turn's work before it wakes the assistant anyway. */
export const BATCH_MAX_WAIT_MS = 10 * 60_000;

export class DelegationBatches {
  readonly #maxWaitMs: number;
  /** Turns each assistant conversation has finished. */
  readonly #turns = new Map<string, number>();
  /** Delegated session or assistant conversation -> the batch (assistant and its turn) it was handed work in. */
  readonly #batchOf = new Map<string, string>();
  /** Per assistant: the wake-up when a result has waited long enough. */
  readonly #timers = new Map<string, NodeJS.Timeout>();
  /** Peer conversations an assistant already messaged directly during its current turn (dedupes completion receipts). */
  readonly #replied = new Map<string, Set<string>>();

  constructor(maxWaitMs = BATCH_MAX_WAIT_MS) {
    this.#maxWaitMs = maxWaitMs;
  }

  /** `delegator` finished a turn: what it hands out from now on is a new batch. */
  turnEnded(delegator: string): void {
    this.#turns.set(delegator, (this.#turns.get(delegator) ?? 0) + 1);
  }

  /** `target` was handed work by `delegator` in its current turn. */
  delegated(target: string, delegator: string): void {
    this.#batchOf.set(target, `${delegator}#${this.#turns.get(delegator) ?? 0}`);
    // A fresh delegation from `delegator` expects its own result; any earlier reply from `target` does not satisfy it.
    this.#replied.get(target)?.delete(delegator);
  }

  /** `sender` already delivered a direct `send_to_assistant` message to `target` during its current turn. */
  replied(sender: string, target: string): void {
    let targets = this.#replied.get(sender);
    if (!targets) {
      targets = new Set();
      this.#replied.set(sender, targets);
    }
    targets.add(target);
  }

  /** Consumes `sender`'s current-turn peer replies on settlement and reports whether `target` was already messaged. */
  takeReplied(sender: string, target: string): boolean {
    const targets = this.#replied.get(sender);
    this.#replied.delete(sender);
    return Boolean(targets?.has(target));
  }

  /**
   * `delegator` prompted `target`: work handed out when the prompt reports back to it (send_to_session and
   * send_to_assistant arm that before they send). One steered into the run in progress (`joinsRun`) adds to the work
   * `target` has, which stays in the batch it was handed out in: what is handed out now does not wait for it.
   */
  prompted(target: ConversationRow | undefined, delegator: string, joinsRun: boolean): void {
    if (!target?.followUp || target.ownerConversation !== delegator) return;
    if (joinsRun && this.#batchOf.get(target.id)?.startsWith(`${delegator}#`)) this.#replied.get(target.id)?.delete(delegator);
    else this.delegated(target.id, delegator);
  }

  /** The others handed work in the same turn as `id`. */
  siblings(id: string): string[] {
    const batch = this.#batchOf.get(id);
    if (!batch) return [];
    return [...this.#batchOf].filter(([other, b]) => b === batch && other !== id).map(([other]) => other);
  }

  /** `id` is no longer work its batch waits for (done, taken over, stopped or archived). */
  forget(id: string): void {
    this.#batchOf.delete(id);
  }

  /** A result now waits for its batch: `wake` runs after the longest wait unless `woken` came first. */
  wait(delegator: string, wake: () => void): void {
    if (this.#timers.has(delegator)) return;
    const timer = setTimeout(() => {
      this.#timers.delete(delegator);
      wake();
    }, this.#maxWaitMs);
    timer.unref();
    this.#timers.set(delegator, timer);
  }

  /**
   * `delegator` was woken (or took its notes on a turn): nothing waits for it any more. With `armed`, also forgets the
   * work it handed out that no longer reports back (finished results stay in their batch until then, so a stop or
   * archive elsewhere does not wake it for a batch still running).
   */
  woken(delegator: string, armed?: (id: string) => boolean): void {
    clearTimeout(this.#timers.get(delegator));
    this.#timers.delete(delegator);
    if (!armed) return;
    for (const [id, batch] of this.#batchOf) if (batch.startsWith(`${delegator}#`) && !armed(id)) this.#batchOf.delete(id);
  }

  clear(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
    this.#replied.clear();
  }
}
