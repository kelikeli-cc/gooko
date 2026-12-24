// Which model a conversation uses, and how much it thinks: chosen when it starts, and by the person or an extension after.
import { clampThinkingLevel, getSupportedThinkingLevels, type Model, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { Core } from "./core.ts";

export class ModelChoice {
  readonly #core: Core;
  /** The conversation has one from now on. */
  readonly #chosen: () => void;

  constructor(core: Core, chosen: () => void) {
    this.#core = core;
    this.#chosen = chosen;
  }

  get model(): Model<string> | undefined {
    return this.#core.model;
  }

  get thinkingLevel(): ModelThinkingLevel {
    return this.#core.thinkingLevel;
  }

  /** The model a conversation starts with. Only a new conversation writes it down: an old one has said it. */
  async start(model: Model<string>, thinkingLevel: ModelThinkingLevel, record: { model: boolean; thinkingLevel: boolean }): Promise<void> {
    this.#core.model = model;
    this.#core.thinkingLevel = clampThinkingLevel(model, thinkingLevel);
    if (record.model) this.#core.write({ type: "model_change", provider: model.provider, modelId: model.id });
    if (record.thinkingLevel) this.#core.write({ type: "thinking_level_change", thinkingLevel: this.#core.thinkingLevel });
    this.#core.configure();
    await this.#core.written;
    this.#chosen();
  }

  async setModel(model: Model<string>): Promise<void> {
    if (!(await this.#core.models.checkAuth(model.provider))) throw new Error(`No API key for ${model.provider}/${model.id}`);
    const previousModel = this.#core.model;
    const level =
      this.#core.settings.getModelThinkingLevel(model.provider, model.id) ?? this.#core.settings.getDefaultThinkingLevel() ?? this.#core.thinkingLevel;
    this.#core.model = model;
    this.#core.write({ type: "model_change", provider: model.provider, modelId: model.id });
    this.setThinkingLevel(level);
    this.#core.configure();
    if (previousModel?.provider === model.provider && previousModel.id === model.id) return;
    await this.#core.tell((runner) => runner.emit({ type: "model_select", model, previousModel, source: "set" }));
  }

  setThinkingLevel(level: ModelThinkingLevel): void {
    const model = this.#core.model;
    const next = !model ? "off" : getSupportedThinkingLevels(model).includes(level) ? level : clampThinkingLevel(model, level);
    const previousLevel = this.#core.thinkingLevel;
    if (next === previousLevel) return;
    this.#core.thinkingLevel = next;
    this.#core.write({ type: "thinking_level_change", thinkingLevel: next });
    this.#core.configure();
    this.#core.emit({ type: "thinking_level_changed", level: next });
    void this.#core.tell((runner) => runner.emit({ type: "thinking_level_select", level: next, previousLevel }));
  }

  async checkSignIn(): Promise<void> {
    if (!this.#core.model) throw new Error("No model selected.");
    const { provider } = this.#core.model;
    if (this.#core.models.hasConfiguredAuth(provider) || (await this.#core.models.checkAuth(provider))) return;
    if (this.#core.models.isUsingOAuth(provider))
      throw new Error(`Authentication failed for "${provider}". Credentials may have expired or network is unavailable.`);
    throw new Error(`No API key found for ${provider}.`);
  }
}
