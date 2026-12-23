// A new install whose owner left first-run setup without signing in and did it later, in Settings: nobody picks or tests
// a model there, so the default could stay one no sign-in reaches, and the greeting would wait for good. The server then
// does what setup would have: a default the sign-in reaches, one test, and the greeting. While setup itself is open the
// owner chooses there, and an install that ever answered is left alone.

import type { ConversationHost } from "../conversations.ts";
import type { GookoHome } from "../home.ts";
import { readModelTest, testModel } from "../model-auth/test.ts";
import type { ModelTest, WorkerProvider } from "../model-auth/types.ts";
import type { AssistantInfo } from "../protocol.ts";
import { greetingLanguage } from "../reply-language.ts";
import { settingsFor } from "../settings.ts";
import { skippedSteps } from "../setup/status.ts";
import { recommendedModel } from "../shared/recommended-model.ts";
import type { Store } from "../store.ts";
import { Greeter } from "./greeter.ts";
import { saveDefaultModel } from "./settings-requests.ts";

export interface FirstModelOptions {
  readonly home: GookoHome;
  readonly store: Store;
  /** Providers with a sign-in. */
  readonly signedIn: () => Promise<readonly string[]>;
  readonly available: () => Promise<unknown[]>;
  /** Makes it the default for tasks and assistants. */
  readonly use: (model: string) => Promise<void>;
  /** The conversations that wait for a model try again. */
  readonly poke: () => void;
  readonly stopped: () => boolean;
  readonly test?: (home: GookoHome, model: string) => Promise<ModelTest>;
  readonly retryMs?: number;
}

/** A sign-in restarts the Pi that lists the models, which can cut the question off: asked again this often. */
const TRIES = 3;

export class FirstModel {
  readonly #o: FirstModelOptions;
  #running = false;
  /** Something changed while it ran: it looks once more. */
  #again = false;

  constructor(options: FirstModelOptions) {
    this.#o = options;
  }

  /** Sign-ins, default models or the network changed. */
  changed(): void {
    this.#o.poke();
    this.#again = true;
    if (!this.#running) void this.#run();
  }

  #due(): boolean {
    return !this.#o.stopped() && !this.#o.store.answeredBefore() && skippedSteps(this.#o.store).includes("model");
  }

  async #run(): Promise<void> {
    this.#running = true;
    let failed = 0;
    while (this.#again) {
      this.#again = false;
      try {
        if (this.#due()) await this.#settle();
        failed = 0;
      } catch (error) {
        console.error("first model:", error instanceof Error ? error.message : error);
        failed += 1;
        if (failed >= TRIES) continue;
        await new Promise((resolve) => setTimeout(resolve, this.#o.retryMs ?? 2_000).unref());
        this.#again = true;
      }
    }
    this.#running = false;
  }

  async #settle(): Promise<void> {
    const { home, store, signedIn, available, use, poke, test = testModel } = this.#o;
    const providers = new Set(await signedIn());
    if (providers.size === 0) return;
    const chosen = () => {
      const { mainModel, assistantModel, model } = settingsFor(home, store.accounts.owner().id);
      return [mainModel ?? assistantModel ?? model, assistantModel ?? model, model];
    };
    const reached = (m: string) => providers.has(m.split("/")[0] ?? "");
    const before = chosen();
    let model = before[0]!;
    if (!reached(model)) {
      // One the owner already has for something else comes before a recommendation.
      let next = before.find(reached);
      if (!next) {
        const pick = recommendedModel(((await available()) as { provider: string; id: string }[]).filter((m) => providers.has(m.provider)));
        if (!pick) throw new Error(`no model of ${[...providers].join(", ")} is listed`);
        next = `${pick.provider}/${pick.id}`;
      }
      // Chosen or signed in meanwhile: that is what counts, and it is looked at next.
      if (this.#again || !this.#due() || chosen().join() !== before.join()) return;
      model = next;
      await use(model);
      if (this.#again) return;
    }
    const last = readModelTest(home);
    if (last?.ok && last.model === model) return poke();
    if (!this.#due()) return;
    if ((await test(home, model)).ok) poke();
  }
}

/** The greeting of a new conversation, and what gets a new install to a model that can say it. */
export function createGreeting({
  home,
  store,
  host,
  providers,
  assistants,
  stopped,
}: {
  readonly home: GookoHome;
  readonly store: Store;
  readonly host: ConversationHost;
  readonly providers: () => Promise<readonly WorkerProvider[]>;
  readonly assistants: () => AssistantInfo[];
  readonly stopped: () => boolean;
}): { greeter: Greeter; firstModel: FirstModel } {
  const signedIn = async () => (await providers()).filter((p) => p.configured).map((p) => p.id);
  const tested = (model: string) => {
    const last = readModelTest(home);
    return last?.ok === true && last.model === model;
  };
  const greeter = new Greeter({
    store,
    host,
    signedIn,
    proven: (model) => store.answeredBefore() || tested(model),
    stopped,
    language: (userId) => greetingLanguage(home, store, userId),
  });
  const firstModel = new FirstModel({
    home,
    store,
    signedIn,
    available: () => host.availableModels(),
    use: (model) => saveDefaultModel({ home, store, host, assistants }, model),
    poke: () => greeter.poke(),
    stopped,
  });
  return { greeter, firstModel };
}
