// Ordered conversation retirement cleanup registry shared by session archival and assistant deletion.
// Every subsystem registers its teardown step once at boot so retiring any conversation runs the exact same cleanup list.
import type { ConversationRow } from "../store.ts";

export interface TeardownMeta {
  readonly row?: ConversationRow;
  readonly userId?: string;
  readonly kind?: "session" | "assistant";
  /** True when the caller already cleared the conversation draft (e.g. `store.archiveConversation`). */
  readonly draftCleared?: boolean;
}

export type SyncTeardownStep = (id: string, meta: TeardownMeta) => void;
export type AsyncTeardownStep = (id: string, meta: TeardownMeta) => Promise<void>;

export class ConversationTeardown {
  readonly #syncSteps: { readonly name: string; readonly run: SyncTeardownStep }[] = [];
  readonly #asyncSteps: { readonly name: string; readonly run: AsyncTeardownStep }[] = [];

  /** Registers an ordered synchronous cleanup step (runs in the same tick once the conversation is marked archived). */
  addSync(name: string, run: SyncTeardownStep): this {
    this.#syncSteps.push({ name, run });
    return this;
  }

  /** Registers an ordered asynchronous cleanup step (e.g. stopping detached background jobs). */
  addAsync(name: string, run: AsyncTeardownStep): this {
    this.#asyncSteps.push({ name, run });
    return this;
  }

  /** Runs all synchronous cleanup steps in registration order; one failure never blocks subsequent cleanups. */
  runSync(id: string, meta: TeardownMeta = {}): void {
    for (const step of this.#syncSteps) {
      try {
        step.run(id, meta);
      } catch (error) {
        console.error(`teardown(${step.name}) failed for ${id}:`, error);
      }
    }
  }

  /** Awaits all asynchronous cleanup steps in registration order; one failure never blocks subsequent cleanups. */
  async runAsync(id: string, meta: TeardownMeta = {}): Promise<void> {
    for (const step of this.#asyncSteps) {
      try {
        await step.run(id, meta);
      } catch (error) {
        console.error(`teardown(${step.name}) failed for ${id}:`, error);
      }
    }
  }

  /** Runs all synchronous steps immediately, then awaits all asynchronous cleanup steps in registration order. */
  async retire(id: string, meta: TeardownMeta = {}): Promise<void> {
    this.runSync(id, meta);
    await this.runAsync(id, meta);
  }
}
