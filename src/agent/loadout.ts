// Which tools a conversation has, and which of them the model is told about now. Follows the tool half of Pi's
// AgentSession (MIT), because the MCP, codemode and tool search extensions are written against its rules.

import type { NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";
import {
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createSyntheticSourceInfo,
  createWriteToolDefinition,
  type ExtensionRunner,
  type SettingsManager,
  type ToolDefinition,
  type ToolInfo,
  type ToolLoadout,
  wrapRegisteredTools,
} from "@earendil-works/pi-coding-agent";
import type { AgentSetup } from "./channel.ts";

export type AgentTool = ReturnType<typeof wrapRegisteredTools>[number];
export type ToolResult = Awaited<ReturnType<AgentTool["execute"]>>;
export type ToolOutcome = { readonly result: ToolResult; readonly isError: boolean; readonly durationMs?: number };
type Registered = ReturnType<ExtensionRunner["getAllRegisteredTools"]>[number];

const DEFAULT_TOOLS = ["read", "bash", "edit", "write"];
/** Pi leaves these off unless they are asked for. */
const SEARCH_TOOLS = ["grep", "find", "ls"];

export type ToolChoice = Pick<AgentSetup, "tools" | "withoutTools">;

function nameMatcher(entries: readonly string[]): (name: string) => boolean {
  const patterns = entries.map((entry) => new RegExp(`^${entry.split("*").map(RegExp.escape).join(".*")}$`));
  return (name) => patterns.some((pattern) => pattern.test(name));
}

function builtinTools(cwd: string, settings: SettingsManager): Registered[] {
  const builtin = (definition: { readonly name: string }): Registered => ({
    definition: definition as ToolDefinition,
    sourceInfo: createSyntheticSourceInfo(`builtin:${definition.name}`, { source: "builtin" }),
  });
  return [
    createReadToolDefinition(cwd, { autoResizeImages: settings.getImageAutoResize() }),
    createBashToolDefinition(cwd, { commandPrefix: settings.getShellCommandPrefix(), shellPath: settings.getShellPath() }),
    createEditToolDefinition(cwd),
    createWriteToolDefinition(cwd),
    createGrepToolDefinition(cwd),
    createFindToolDefinition(cwd),
    createLsToolDefinition(cwd),
  ].map(builtin);
}

const oneLine = (text: string | undefined) => text?.replace(/\s+/g, " ").trim() ?? "";
const distinct = (lines: readonly string[] | undefined) => [...new Set((lines ?? []).map((line) => line.trim()).filter(Boolean))];

export class Loadout {
  readonly #runner: ExtensionRunner;
  readonly #builtins: Registered[];
  readonly #allowed: (name: string) => boolean;
  readonly #usual: boolean;
  #definitions = new Map<string, Registered>();
  #tools = new Map<string, AgentTool>();
  #active: AgentTool[] = [];
  #hidden: ReadonlySet<string> = new Set();
  /** Tools the transcript says were in use whose server has not connected yet. */
  readonly #awaited = new Set<string>();
  #restored: ReadonlySet<string> = new Set();

  constructor(runner: ExtensionRunner, cwd: string, settings: SettingsManager, choice: ToolChoice) {
    this.#runner = runner;
    this.#builtins = builtinTools(cwd, settings);
    const { tools, withoutTools = [] } = choice;
    const only = tools && new Set(tools === "none" ? [] : tools);
    this.#usual = only === undefined;
    const isExcluded = nameMatcher(withoutTools);
    this.#allowed = (name) => !isExcluded(name) && (only?.has(name) ?? true);
    this.#register();
    const first = only ? [...only] : [...(settings.getDefaultTools() ?? DEFAULT_TOOLS), ...SEARCH_TOOLS];
    const extra = this.#names((tool) => this.#startsActive(tool.definition) && !this.#builtins.includes(tool));
    this.#activate([...first, ...extra]);
  }

  readonly #isBuiltin = (name: string) => this.#builtins.some(({ definition }) => definition.name === name);
  readonly #startsActive = ({ exposure = "direct", defaultActive }: ToolDefinition) =>
    (exposure === "direct" || exposure === "model-only") && defaultActive !== false;
  readonly #names = (keep: (tool: Registered) => boolean) => [...this.#definitions.values()].filter(keep).map(({ definition }) => definition.name);

  #register(): void {
    const all = [...this.#builtins, ...this.#runner.getAllRegisteredTools()].filter(({ definition }) => this.#allowed(definition.name));
    // An extension's tool takes the place of a built-in one of the same name.
    this.#definitions = new Map(all.map((tool) => [tool.definition.name, tool]));
    this.#tools = new Map(wrapRegisteredTools([...this.#definitions.values()], this.#runner).map((tool) => [tool.name, tool]));
  }

  /** The extensions registered or dropped tools (an MCP server connected). */
  refresh(): void {
    const before = new Set(this.#names(({ definition }) => this.#startsActive(definition)));
    this.#register();
    const added = this.#names(({ definition }) => this.#startsActive(definition) && !before.has(definition.name));
    this.#activate([...this.activeNames, ...added, ...this.#awaited]);
  }

  /** Goes on with the tools the model was last told about. */
  restore(told: { readonly current: readonly string[]; readonly everTold: readonly string[] }): void {
    if (!this.#usual) return;
    const isNew = ({ definition }: Registered) =>
      !told.everTold.includes(definition.name) && !this.#isBuiltin(definition.name) && this.#startsActive(definition);
    const names = [...told.current, ...this.#names(isNew), ...SEARCH_TOOLS].filter(this.#allowed);
    this.#restored = new Set([...told.current, ...SEARCH_TOOLS]);
    for (const name of names) this.#awaited.add(name);
    this.#activate(names);
  }

  /** The first request of a run: what has not connected by now is not waited for. */
  stopAwaiting(): void {
    this.#awaited.clear();
  }

  setActive(names: readonly string[]): void {
    const before = this.activeNames;
    this.#activate(names);
    const active = new Set(this.activeNames);
    if (before.some((name) => !active.has(name) && this.#restored.has(name))) this.#awaited.clear();
  }

  #activate(names: readonly string[]): void {
    this.declare(names);
    for (const name of this.activeNames) this.#awaited.delete(name);
  }

  /** Settles what the model is told: tools still in use keep their place, and an extension may reword or hide some. */
  declare(names: readonly string[]): void {
    const wanted = new Set(names);
    const kept = this.activeNames.filter((name) => wanted.has(name));
    const tools = [...new Set([...kept, ...wanted])].flatMap((name) => (this.#exposure(name) === "hidden" ? [] : (this.#tools.get(name) ?? [])));
    const descriptions = new Map<string, string>();
    const hidden = new Set<string>();
    for (const { name } of tools) {
      const { definition, sourceInfo } = this.#definitions.get(name)!;
      if (!definition.prepareLoadout) continue;
      const changes = this.#guarded(sourceInfo.path, "prepare_loadout", () => definition.prepareLoadout?.(this.#view(tools)));
      for (const [tool, description] of Object.entries(changes?.descriptions ?? {})) descriptions.set(tool, description);
      for (const tool of changes?.hiddenDeclarations ?? []) hidden.add(tool);
    }
    this.#hidden = hidden;
    this.#active = tools.map((tool) => (descriptions.has(tool.name) ? { ...tool, description: descriptions.get(tool.name)! } : tool));
  }

  #guarded<T>(extensionPath: string, event: string, run: () => T): T | undefined {
    try {
      return run();
    } catch (error) {
      this.#runner.emitError({ extensionPath, event, error: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  }

  readonly #exposure = (name: string) => this.#definitions.get(name)?.definition.exposure ?? "direct";

  #view(declared: readonly AgentTool[]): ToolLoadout {
    return {
      declared,
      callable: this.callable(new Set(declared.map((tool) => tool.name))),
      registered: [...this.#tools.values()],
      getExposure: this.#exposure,
      getNamespace: (name) => this.#definitions.get(name)?.definition.namespace,
      getPromptGuidelines: (name) => distinct(this.#definitions.get(name)?.definition.promptGuidelines),
    };
  }

  /** What a tool may call itself: everything but the tools for the model alone and those switched off. */
  callable(active: ReadonlySet<string> = new Set(this.activeNames)): AgentTool[] {
    return [...this.#tools.values()].filter(({ name }) => {
      const exposure = this.#exposure(name);
      return exposure === "codemode" || exposure === "deferred" || (exposure === "direct" && active.has(name));
    });
  }

  /** Why a call of a tool the model does not have failed, in the words of a tool that knows better. */
  missingTool(name: string): string {
    for (const tool of this.#active) {
      const { definition, sourceInfo } = this.#definitions.get(tool.name) ?? {};
      if (!definition?.directCallError) continue;
      const why = this.#guarded(sourceInfo!.path, "direct_call_error", () => definition.directCallError?.(name, this.#view(this.#active)));
      if (why !== undefined) return why;
    }
    return `Tool ${name} not found`;
  }

  get active(): readonly AgentTool[] {
    return this.#active;
  }

  get activeNames(): string[] {
    return this.#active.map((tool) => tool.name);
  }

  /** Tools the model may call but whose declaration is not sent (a script reaches them). */
  get hidden(): ReadonlySet<string> {
    return this.#hidden;
  }

  definition(name: string): ToolDefinition | undefined {
    return this.#definitions.get(name)?.definition;
  }

  get infos(): ToolInfo[] {
    return [...this.#definitions.values()].map(({ definition, sourceInfo }) => ({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
      exposure: this.#exposure(definition.name),
      ...(definition.outputSchema ? { outputSchema: definition.outputSchema } : {}),
      ...(definition.promptGuidelines ? { promptGuidelines: definition.promptGuidelines } : {}),
      ...(definition.namespace ? { namespace: definition.namespace } : {}),
      ...(definition.annotations ? { annotations: { ...definition.annotations } } : {}),
      ...(definition.reachesTools ? { reachesTools: definition.reachesTools } : {}),
      sourceInfo,
    }));
  }

  /** What the system prompt says of the tools. */
  get prompt(): Pick<NormalizedBuildSystemPromptOptions, "selectedTools" | "hiddenTools" | "toolSnippets" | "toolGuidelines"> {
    const definitions = [...this.#definitions.values()].map(({ definition }) => definition);
    const said = <T extends { length: number }>(read: (tool: ToolDefinition) => T) =>
      Object.fromEntries(definitions.map((tool) => [tool.name, read(tool)] as const).filter(([, text]) => text.length > 0));
    return {
      selectedTools: this.activeNames,
      hiddenTools: [...this.#hidden],
      toolSnippets: said((tool) => oneLine(tool.promptSnippet)),
      toolGuidelines: said((tool) => distinct(tool.promptGuidelines)),
    };
  }
}
