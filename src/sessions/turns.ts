// Each person's running-session cap (`HostOptions.maxRunningSessions`) for the conversation host (src/conversations.ts):
// a session message that would start a run beyond it waits its turn here instead of being refused, oldest first. The
// host says when a session may have stopped counting (`wake`); a timer guards against a path that forgets to.

import type { LocalText } from "../client-errors.ts";
import { hasActiveRun } from "../conversation-runs.ts";
import type { Runtime } from "../conversation-runtime.ts";
import type { ConversationRow } from "../store.ts";

export class SessionTurns {
  readonly #limit: number;
  readonly #runtimes: ReadonlyMap<string, Runtime>;
  readonly #conversation: (id: string) => Pick<ConversationRow, "kind" | "userId"> | undefined;
  readonly #queue: { readonly userId: string; wake: () => void }[] = [];

  constructor(limit: number, runtimes: ReadonlyMap<string, Runtime>, conversation: (id: string) => Pick<ConversationRow, "kind" | "userId"> | undefined) {
    this.#limit = limit;
    this.#runtimes = runtimes;
    this.#conversation = conversation;
  }

  /** `userId`'s sessions running, starting or holding a slot now, other than `except`. */
  #running(except: string, userId: string): number {
    let count = 0;
    for (const [id, runtime] of this.#runtimes) {
      if (id === except || !(hasActiveRun(runtime.runs) || runtime.slotHeld)) continue;
      const row = this.#conversation(id);
      if (row?.kind === "session" && row.userId === userId) count += 1;
    }
    return count;
  }

  /** Whether a session of `userId` (`id`) could start a run now without waiting. */
  free(id: string, userId: string): boolean {
    return !this.#queue.some((one) => one.userId === userId) && this.#running(id, userId) < this.#limit;
  }

  /**
   * Waits until one more of this person's sessions may run, then holds the slot (`slotHeld`, until the host lets go).
   * Meanwhile what is sent to it is answered at once and shown waiting (`awaitingSlot`). `gaveUp` says why it stops
   * waiting (Stop, archiving, a restart, the person disabled), which is returned instead.
   */
  async take(runtime: Runtime, userId: string, gaveUp: () => LocalText | undefined): Promise<LocalText | undefined> {
    const waiter = { userId, wake: () => {} };
    this.#queue.push(waiter);
    try {
      for (;;) {
        const why = gaveUp();
        if (why) return why;
        if (this.#queue.find((one) => one.userId === userId) === waiter && this.#running(runtime.id, userId) < this.#limit) break;
        if (!runtime.awaitingSlot) {
          runtime.awaitingSlot = true;
          runtime.handoff.holdAll();
        }
        // Woken when a session may have stopped counting; the timer guards against a path that forgets to say so.
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(done, 5_000);
          timer.unref();
          waiter.wake = done;
        });
      }
      runtime.slotHeld = true;
      return undefined;
    } finally {
      runtime.awaitingSlot = false;
      this.#queue.splice(this.#queue.indexOf(waiter), 1);
      this.wake();
    }
  }

  /** Something may have freed a slot or ended a wait: the waiting messages look again. */
  wake(): void {
    for (const waiter of [...this.#queue]) waiter.wake();
  }
}
