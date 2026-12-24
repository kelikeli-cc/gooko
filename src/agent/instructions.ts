// What the model is told besides the conversation: its system prompt, in sections, and its tools. It hears of a change in
// either when it is next asked, as a system message that says only what changed.
import { getCurrentSystemMessage, getCurrentTools } from "@earendil-works/pi-ai";
import { getToolStateChanges, toToolDeclaration } from "@earendil-works/pi-ai/utils/transcript";
import { convertToLlm } from "@earendil-works/pi-coding-agent";
import { type Core, messageOf } from "./core.ts";
import type { Loadout } from "./loadout.ts";
import { changedSections, expandSkill, expandTemplate, normalizePromptOptions, type PromptOptions, promptSections } from "./prompt.ts";
import { type AgentMessage, messageDraft } from "./transcript.ts";

export class Instructions {
  readonly #core: Core;
  readonly #cwd: string;
  readonly #loadout: Loadout;
  /** Hands Durable the tools and the sections the next request goes with. */
  readonly #install: (sections: Readonly<Record<string, string>>) => void;
  /** Those of the running turn, which an extension may have changed. */
  #current: PromptOptions | undefined;

  constructor(core: Core, cwd: string, loadout: Loadout, install: (sections: Readonly<Record<string, string>>) => void) {
    this.#core = core;
    this.#cwd = cwd;
    this.#loadout = loadout;
    this.#install = install;
    this.#restoreTools();
  }

  /** Goes on with the tools the model was last told about. */
  #restoreTools(): void {
    const told = this.#core.transcript.getBranch().flatMap((entry) => (entry.type === "message" && entry.message.role === "system" ? [entry.message] : []));
    if (told.length === 0) return;
    const everTold = told.flatMap((message) => [...(message.toolsAdded ?? []), ...(message.toolsRemoved ?? [])]);
    this.#loadout.restore({ current: getCurrentTools(told).map((tool) => tool.name), everTold: everTold.map((tool) => tool.name) });
  }

  /** As the settings, the directory and the tools have them now. */
  get base(): PromptOptions {
    const { resources } = this.#core;
    const customPrompt = resources.getSystemPrompt();
    return normalizePromptOptions({
      cwd: this.#cwd,
      skills: resources.getSkills().skills,
      contextFiles: resources.getAgentsFiles().agentsFiles,
      ...(customPrompt === undefined ? {} : { customPrompt }),
      appendSystemPrompt: resources.getAppendSystemPrompt().join("\n\n"),
      ...this.#loadout.prompt,
      ...this.#model(),
    });
  }

  get text(): string {
    return Object.values(promptSections(this.#current ?? this.base)).join("\n\n");
  }

  #model(): Pick<PromptOptions, "model"> {
    const { model } = this.#core;
    return model ? { model: { id: model.id, name: model.name, provider: model.provider } } : {};
  }

  /** Before anything was asked. */
  prepare(): void {
    this.#install(promptSections(this.base));
  }

  /** A run begins, with what the extensions made of `before`. */
  begin(options: PromptOptions, before: PromptOptions): void {
    const tools = options.selectedTools;
    const edited = tools.length !== before.selectedTools.length || tools.some((name, index) => name !== before.selectedTools[index]);
    this.#current = { ...options, selectedTools: edited ? tools : this.#loadout.activeNames };
  }

  end(): void {
    this.#current = undefined;
  }

  /** Between two requests of a run: tools and settings may have changed. */
  async refresh(): Promise<void> {
    const { base } = this;
    const current = this.#current ?? base;
    this.#current = {
      ...current,
      selectedTools: this.#loadout.activeNames,
      toolSnippets: { ...base.toolSnippets, ...current.toolSnippets },
      toolGuidelines: { ...base.toolGuidelines, ...current.toolGuidelines },
    };
    await this.tell();
  }

  /** Tells the model what changed since it last read them. */
  async tell(): Promise<void> {
    const options = this.#current ?? this.base;
    this.#loadout.declare(options.selectedTools);
    const { selectedTools, hiddenTools } = this.#loadout.prompt;
    this.#current = { ...options, selectedTools, hiddenTools, ...this.#model() };
    const wanted = promptSections(this.#current);
    this.#install(wanted);
    const messages = convertToLlm(this.#core.transcript.messages);
    const sections = changedSections(getCurrentSystemMessage(messages)?.sections ?? {}, wanted);
    const { toolsAdded, toolsRemoved } = getToolStateChanges(getCurrentTools(messages), this.#loadout.active.map(toToolDeclaration));
    if (!sections && toolsAdded.length === 0 && toolsRemoved.length === 0) return;
    const message: AgentMessage = {
      role: "system",
      content: "",
      ...(sections ? { sections } : {}),
      timestamp: Date.now(),
      ...(toolsAdded.length > 0 ? { toolsAdded } : {}),
      ...(toolsRemoved.length > 0 ? { toolsRemoved } : {}),
    };
    await this.#core.append(messageDraft(message));
  }

  /** A message with its `/skill:name` or prompt template written out. */
  expand(text: string): string {
    const { resources, runner } = this.#core;
    const expanded = expandSkill(text, resources.getSkills().skills, (extensionPath, error) =>
      runner.emitError({ extensionPath, event: "skill_expansion", error: messageOf(error) }),
    );
    return expandTemplate(expanded, resources.getPrompts().prompts);
  }
}
