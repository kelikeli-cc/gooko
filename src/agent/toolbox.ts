// The tools of a conversation, as Durable has them: every tool the model or a script can call, the parts of the system
// prompt that go with them, and what is to be heard of their calls. Handed over again whenever one of these changes.
import {
  type Conversation,
  defineExtension,
  type GenerationHooks,
  GenerationTask,
  type Harness,
  type HookRegistration,
  hook,
  LiveDoc,
  type Registry,
  section,
  ToolTask,
} from "@earendil-works/pi-durable";
import { ComingTools } from "./coming-tools.ts";
import { type Core, ctx } from "./core.ts";
import { CODEMODE, scriptParts, scriptSection, sectionSource } from "./durable-tools.ts";
import { Loadout, type ToolChoice } from "./loadout.ts";
import { type ToolCallHost, ToolCalls } from "./tool-calls.ts";

const EXTENSION = "gooko";

export interface ToolboxHost extends Omit<ToolCallHost, "runner" | "loadout" | "agent" | "nested" | "whyMissing"> {
  /** The agent that made the calls Durable still has is gone, and nobody takes them up. */
  readonly areLost: () => boolean;
  /** Before the model is asked, and once the calls of its answer are done. */
  readonly rounds: Partial<GenerationHooks>;
}

export class Toolbox {
  readonly loadout: Loadout;
  readonly calls: ToolCalls;
  readonly #coming: ComingTools;
  readonly #root: Conversation;
  readonly #registry: Registry;
  readonly #hooks: readonly HookRegistration[];
  /** The parts of the system prompt, as last handed over. */
  #sections: Readonly<Record<string, string>> = {};

  constructor(core: Core, harness: Harness, registry: Registry, cwd: string, choice: ToolChoice, { areLost, rounds, ...host }: ToolboxHost) {
    const { root, runner } = core;
    this.#root = root;
    this.#registry = registry;
    this.loadout = new Loadout(runner, cwd, core.settings, choice, {
      changed: () => this.install(),
      keepLoaded: (names) => core.keepLoaded(names),
    });
    this.calls = new ToolCalls({
      ...host,
      runner,
      loadout: this.loadout,
      agent: () => root.agent(ctx),
      nested: async () => (await harness.snapshot(LiveDoc, root.id, ctx))?.nestedTools ?? [],
      whyMissing: (text) => this.#coming.whyMissing(text),
    });
    this.#hooks = [
      ...scriptParts.hooks,
      hook(GenerationTask, rounds),
      hook(ToolTask, { ...this.calls.hooks, afterTool: (call, result) => this.calls.explain(call, result, areLost()) }),
    ];
    sectionSource.set(core.transcript, () => this.#scriptSection());
    this.#coming = new ComingTools(core.resources.getExtensions().runtime, () => this.install());
  }

  install(sections = this.#sections): void {
    this.#sections = sections;
    this.#registry.install(
      defineExtension({
        name: EXTENSION,
        tools: [...this.loadout.reachable.map((reached) => this.calls.registration(reached)), ...scriptParts.tools],
        namespaces: this.#coming.namespaces,
        tasks: scriptParts.tasks,
        sections: Object.entries(sections).map(([key, text]) => section(key, () => text, { tag: false })),
        hooks: this.#hooks,
      }),
    );
  }

  /** What the system prompt says of the tools scripts reach now; a server that connects later is told of in the next run. */
  async #scriptSection(): Promise<string | undefined> {
    if (!this.loadout.activeNames.includes(CODEMODE)) return undefined;
    this.install();
    return scriptSection(await this.#root.agent(ctx), ctx);
  }

  /** Resolves when no server is still connecting, or when `signal` aborts. */
  allHere(signal: AbortSignal): Promise<void> {
    return this.#coming.settled(signal);
  }
}
