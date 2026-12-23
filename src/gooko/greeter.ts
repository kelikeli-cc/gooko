import type { ConversationHost } from "../conversations.ts";
import type { Store } from "../store.ts";
import { shouldAutoGreetConversation } from "./helpers.ts";

/** How long one answer to "which providers are signed in" is reused, so a boot that greets several conversations asks the worker once. */
const PROVIDERS_FRESH_MS = 10_000;
/** A conversation busy when its greeting is due (starting, recycled after a sign-in) is asked again this often… */
const BUSY_RETRY_MS = 3_000;
/** …this many times, then waits for the next poke. */
const BUSY_RETRIES = 20;

export interface GreeterOptions {
  readonly store: Store;
  readonly host: ConversationHost;
  /** Providers with a sign-in (the model sign-in worker's list). */
  readonly signedIn: () => Promise<readonly string[]>;
  /**
   * The install is known to reach this model: it answered before, or the connectivity test of this model passed. A
   * fresh install that needs a proxy can have a sign-in (an API key) and still no way out.
   */
  readonly proven: (model: string) => boolean;
  readonly stopped: () => boolean;
  /** The language to greet a person in, when known. */
  readonly language?: (userId: string) => string | undefined;
  readonly retryMs?: number;
}

/**
 * Sends a brand-new main or specialist conversation its hidden `/gooko-greet`, once its model can answer.
 * A fresh install has no sign-in yet: greeting then would leave a failed turn as the first thing the owner sees (and
 * the conversation would never be greeted again), so it waits, and `poke` (a sign-in, a model change, a passing
 * connectivity test) tries again.
 */
export class Greeter {
  readonly #store: Store;
  readonly #host: ConversationHost;
  readonly #signedIn: () => Promise<readonly string[]>;
  readonly #proven: (model: string) => boolean;
  readonly #stopped: () => boolean;
  readonly #language: (userId: string) => string | undefined;
  readonly #greeted = new Set<string>();
  readonly #waiting = new Set<string>();
  #providers?: { at: number; ids: Promise<readonly string[] | undefined> };
  /** Counts pokes: one that came while the provider list was being read makes that list stale. */
  #pokes = 0;

  readonly #retryMs: number;

  constructor({ store, host, signedIn, proven, stopped, language = () => undefined, retryMs = BUSY_RETRY_MS }: GreeterOptions) {
    this.#retryMs = retryMs;
    this.#store = store;
    this.#host = host;
    this.#signedIn = signedIn;
    this.#proven = proven;
    this.#stopped = stopped;
    this.#language = language;
  }

  schedule(convId: string, delayMs: number): void {
    // Busy is fine here: the greeting waits for it.
    if (!this.#due(convId, this.#greeted.has(convId), false)) return;
    this.#greeted.add(convId);
    this.#waiting.delete(convId);
    setTimeout(() => void this.#greet(convId), delayMs).unref();
  }

  /** At start: the ones without a message yet, gently one after another. */
  scheduleNew(convIds: readonly string[]): void {
    convIds
      .filter((id) => !this.#store.hasMessages(id))
      .forEach((id, i) => {
        this.schedule(id, 1500 + i * 600);
      });
  }

  /** Forgets a conversation (a new or deleted assistant), so it can be greeted again. */
  forget(convId: string): void {
    this.#greeted.delete(convId);
    this.#waiting.delete(convId);
  }

  /** Sign-ins or default models changed: conversations that waited for a model try again. */
  poke(): void {
    this.#pokes += 1;
    this.#providers = undefined;
    for (const convId of [...this.#waiting]) {
      this.#greeted.delete(convId);
      this.schedule(convId, 800);
    }
  }

  #due(convId: string, alreadyGreeted: boolean, busy: boolean): boolean {
    const row = this.#store.conversation(convId);
    return (
      !!row &&
      shouldAutoGreetConversation({
        kind: row.kind,
        status: row.status,
        hasMessages: this.#store.hasMessages(convId),
        busy,
        alreadyGreeted,
      })
    );
  }

  #wait(convId: string): void {
    this.#greeted.delete(convId);
    this.#waiting.add(convId);
  }

  async #greet(convId: string, tries = 0): Promise<void> {
    if (this.#stopped() || !this.#due(convId, false, false)) return;
    if (this.#host.isBusy(convId)) {
      if (tries < BUSY_RETRIES) setTimeout(() => void this.#greet(convId, tries + 1), this.#retryMs).unref();
      else this.#wait(convId);
      return;
    }
    const { model, userId } = this.#store.conversation(convId) ?? {};
    const pokes = this.#pokes;
    if (!model || !this.#proven(model) || !(await this.#reachable(model))) {
      // Signed in meanwhile: ask again with a fresh list.
      if (pokes !== this.#pokes) void this.#greet(convId, tries);
      else this.#wait(convId);
      return;
    }
    if (this.#stopped() || !this.#due(convId, false, false)) return;
    if (this.#host.isBusy(convId)) return void this.#greet(convId, tries);
    const language = userId && this.#language(userId);
    await this.#host
      .internal(convId, language ? `/gooko-greet ${language}` : "/gooko-greet")
      .catch((error) => console.error(`greeting ${convId} failed:`, error));
  }

  async #reachable(model: string): Promise<boolean> {
    const provider = model.split("/")[0];
    if (!this.#providers || Date.now() - this.#providers.at > PROVIDERS_FRESH_MS) {
      // Not known (the worker failed): greet as before rather than wait for a sign-in that may already be there.
      this.#providers = { at: Date.now(), ids: this.#signedIn().catch(() => undefined) };
    }
    const ids = await this.#providers.ids;
    return !ids || ids.includes(provider ?? "");
  }
}
