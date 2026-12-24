// The model a new install starts with. Once an account is signed in the server finds one that answers: a default the
// sign-in reaches, one test, and then the greeting. It alone does this, whether first-run setup is open, was left for
// later or lost its connection: setup shows how far it is (`setup_status`) and says what the person chose
// (`setup_model`). An install that ever answered is left alone.

import { type ClientLanguage, clientError, errorText } from "../client-errors.ts";
import type { ConversationHost } from "../conversations.ts";
import type { GookoHome } from "../home.ts";
import { readModelTest, testModel } from "../model-auth/test.ts";
import type { ModelTest, WorkerProvider } from "../model-auth/types.ts";
import type { AssistantInfo } from "../protocol.ts";
import { greetingLanguage } from "../reply-language.ts";
import { assistantUses, mainUses, settingsFor } from "../settings.ts";
import { skippedSteps } from "../setup/status.ts";
import type { FirstModelView } from "../setup/types.ts";
import { everydayModel, recommendedModel } from "../shared/recommended-model.ts";
import type { Store } from "../store.ts";
import { Greeter } from "./greeter.ts";
import { saveDefaultModel } from "./settings-requests.ts";

export interface FirstModelOptions {
  readonly home: GookoHome;
  readonly store: Store;
  /** Providers with a sign-in. */
  readonly signedIn: () => Promise<readonly string[]>;
  /** Resolves once a sign-in just made has its provider's models. */
  readonly modelsFetched: () => Promise<void>;
  readonly available: () => Promise<readonly { readonly provider: string; readonly id: string }[]>;
  /** Makes it the default for tasks and assistants. */
  readonly use: (model: string) => Promise<void>;
  /** The conversations that wait for a model try again. */
  readonly poke: () => void;
  readonly stopped: () => boolean;
  readonly test?: (home: GookoHome, model: string) => Promise<ModelTest>;
}

export class FirstModel {
  readonly #o: FirstModelOptions;
  #running = false;
  /** Something changed while it ran: it looks once more. */
  #again = false;
  /** What the person asked for: this model, or the same once more; and the defaults it was asked over. */
  #asked: { readonly model?: string | undefined; over: string } | undefined;
  #trying: { readonly model?: string } | undefined;
  #error: unknown;
  /** Known whether there is anything to do: until then nothing can be said of it. */
  #looked: Promise<void> = Promise.resolve();

  constructor(options: FirstModelOptions) {
    this.#o = options;
  }

  /** Sign-ins, default models or the network changed. */
  changed(): void {
    this.#o.poke();
    this.#again = true;
    if (!this.#running) void this.#run();
  }

  /** The person's choice in setup, or (without one) to try again. */
  choose(model?: string): void {
    this.#asked = { model, over: this.#chosen().join() };
    this.changed();
  }

  async view(language?: ClientLanguage): Promise<FirstModelView> {
    await this.#looked;
    if (this.#trying) return { state: "trying", ...this.#trying };
    return this.#error === undefined ? { state: "idle" } : { state: "failed", error: errorText(this.#error, language) };
  }

  #due(): boolean {
    return !this.#o.stopped() && !this.#o.store.answeredBefore();
  }

  async #run(): Promise<void> {
    this.#running = true;
    while (this.#again) {
      this.#again = false;
      this.#error = undefined;
      const { promise, resolve } = Promise.withResolvers<void>();
      this.#looked = promise;
      try {
        if (this.#due()) await this.#settle(resolve);
      } catch (error) {
        this.#error = error;
        console.error("first model:", error instanceof Error ? error.message : error);
      }
      if (!this.#again && this.#due()) this.#asked = undefined;
      resolve();
    }
    this.#trying = undefined;
    this.#running = false;
  }

  /** The defaults: for the main conversation, assistants and tasks. */
  #chosen(): string[] {
    const settings = settingsFor(this.#o.home, this.#o.store.accounts.owner().id);
    return [mainUses(settings).model, assistantUses(settings).model, settings.model];
  }

  /** No account, or a choice only the person can make. */
  #nothing(): void {
    this.#trying = undefined;
  }

  async #settle(looked: () => void): Promise<void> {
    const { home, store, signedIn, modelsFetched, available, use, poke, test = testModel } = this.#o;
    const reaches = (providers: readonly string[]) => (model: string) => providers.includes(model.split("/")[0] ?? "");
    let providers = await signedIn();
    if (providers.length === 0) return this.#nothing();
    const last = readModelTest(home);
    if (!this.#asked && last?.ok && last.model === this.#chosen()[0] && reaches(providers)(last.model)) return poke();
    this.#trying = this.#asked?.model ? { model: this.#asked.model } : {};
    looked();

    await modelsFetched();
    // All that changed until here is in what is read from here on.
    this.#again = false;
    providers = await signedIn();
    if (providers.length === 0) return this.#nothing();
    const before = this.#chosen();
    const reached = reaches(providers);
    const asked = this.#asked;
    // Settings had the last word where they were changed after it.
    const wanted = asked?.over === before.join() && asked.model ? [asked.model] : [];
    let model = [...wanted, ...before].find(reached);
    if (!model) {
      const offered = (await available()).filter((m) => providers.includes(m.provider));
      if (offered.length === 0) throw clientError(`${providers.join(", ")} lists no model`, `${providers.join("、")} 没有返回可用的模型`);
      // Of a provider not known here the person picks, unless setup was left and there is nobody to ask.
      const everyday = providers.map((id) => everydayModel(offered.filter((m) => m.provider === id))).find(Boolean);
      const pick = everyday ?? (skippedSteps(store).includes("model") ? recommendedModel(offered) : undefined);
      if (!pick) return this.#nothing();
      model = `${pick.provider}/${pick.id}`;
    }
    // Chosen or signed in meanwhile: that is what counts, and it is looked at next.
    if (this.#again || !this.#due()) return;
    if (this.#chosen().join() !== before.join()) return this.changed();
    this.#trying = { model };
    if (model !== before[0]) await use(model);
    // Asked for while this one was being saved: over this one, then.
    if (this.#asked && this.#asked !== asked) this.#asked.over = this.#chosen().join();
    if (this.#again || !this.#due()) return;
    if ((await test(home, model)).ok) poke();
  }
}

/** The greeting of a new conversation, and what gets a new install to a model that can say it. */
export function createGreeting({
  home,
  store,
  host,
  providers,
  modelsFetched,
  assistants,
  stopped,
}: {
  readonly home: GookoHome;
  readonly store: Store;
  readonly host: ConversationHost;
  readonly providers: () => Promise<readonly WorkerProvider[]>;
  readonly modelsFetched: () => Promise<void>;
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
    modelsFetched,
    available: () => host.availableModels(),
    use: (model) => saveDefaultModel({ home, store, host, assistants }, model),
    poke: () => greeter.poke(),
    stopped,
  });
  return { greeter, firstModel };
}
