// Which tools a conversation has, and which of them the model is told about now. Follows the tool half of Pi's
// AgentSession (MIT), because extensions are written against its rules. The tools a search loaded are Durable's to
// remember (`modelTools`): they are known by name here, so one comes back with its server.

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
  wrapRegisteredTools,
} from "@earendil-works/pi-coding-agent";
import type { ToolNamespace, ToolRegistration } from "@earendil-works/pi-durable";
import { isMcpInputSchemaDeclarable } from "@earendil-works/pi-mcp";
import type { AgentSetup } from "./channel.ts";
import { TOOL_SEARCH } from "./durable-tools.ts";
import { plain } from "./transcript.ts";

export type AgentTool = ReturnType<typeof wrapRegisteredTools>[number];
export type ToolResult = Awaited<ReturnType<AgentTool["execute"]>>;
export type ToolOutcome = { readonly result: ToolResult; readonly isError: boolean; readonly durationMs?: number };
type Registered = ReturnType<ExtensionRunner["getAllRegisteredTools"]>[number];

/** A tool something can call, and how Durable lets it be called. */
export interface ReachableTool extends Pick<ToolRegistration, "callers" | "deferred"> {
  readonly tool: AgentTool;
  readonly namespace?: ToolNamespace;
}

export interface LoadoutHost {
  /** The tools are not what they were. */
  changed(): void;
  /** These are the loaded ones from now on, by an extension's wish. */
  keepLoaded(names: readonly string[]): void;
}

const DEFAULT_TOOLS = ["read", "bash", "edit", "write"];
/** Pi leaves these off unless they are asked for. */
const SEARCH_TOOLS = ["grep", "find", "ls"];

/** Exposures of tools the model is told about only once a search loads them; scripts reach them at any time. */
const ON_DEMAND: ReadonlySet<string> = new Set(["deferred", "codemode"]);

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
    createReadToolDefinition(cwd, { autoResizeImages: false }),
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

/** A namespace of Pi's as Durable takes it: no field is there and undefined. */
export const durableNamespace = (namespace: object): ToolNamespace => plain(namespace) as ToolNamespace;

export class Loadout {
  readonly #runner: ExtensionRunner;
  readonly #host: LoadoutHost;
  readonly #builtins: Registered[];
  readonly #allowed: (name: string) => boolean;
  readonly #usual: boolean;
  #definitions = new Map<string, Registered>();
  #tools = new Map<string, AgentTool>();
  #active: AgentTool[] = [];
  /** Tools a search loaded, also those whose server is away. */
  #loaded: ReadonlySet<string> = new Set();

  constructor(runner: ExtensionRunner, cwd: string, settings: SettingsManager, choice: ToolChoice, host: LoadoutHost) {
    this.#runner = runner;
    this.#host = host;
    this.#builtins = builtinTools(cwd, settings);
    const { tools, withoutTools = [] } = choice;
    const only = tools && new Set(tools === "none" ? [] : tools);
    this.#usual = only === undefined;
    const isExcluded = nameMatcher(withoutTools);
    this.#allowed = (name) => !isExcluded(name) && (only?.has(name) ?? true);
    this.#register();
    const first = only ? [...only] : [...(settings.getDefaultTools() ?? DEFAULT_TOOLS), ...SEARCH_TOOLS];
    const extra = this.#names((tool) => this.#startsActive(tool.definition) && !this.#builtins.includes(tool));
    this.declare([...first, ...extra]);
  }

  readonly #isBuiltin = (name: string) => this.#builtins.some(({ definition }) => definition.name === name);
  readonly #startsActive = ({ exposure = "direct", defaultActive }: ToolDefinition) =>
    (exposure === "direct" || exposure === "model-only") && defaultActive !== false;
  readonly #names = (keep: (tool: Registered) => boolean) => [...this.#definitions.values()].filter(keep).map(({ definition }) => definition.name);
  readonly #exposure = (name: string) => this.#definitions.get(name)?.definition.exposure ?? "direct";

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
    this.declare([...this.activeNames, ...added, ...this.#loaded]);
    this.#host.changed();
  }

  /** Goes on with the tools the model was last told about and the ones Durable has as `loaded`. */
  restore(told: { readonly current: readonly string[]; readonly everTold: readonly string[] }, loaded: readonly string[]): void {
    if (!this.#usual) return;
    this.#loaded = new Set(loaded);
    const isNew = ({ definition }: Registered) =>
      !told.everTold.includes(definition.name) && !this.#isBuiltin(definition.name) && this.#startsActive(definition);
    this.declare([...told.current, ...this.#names(isNew), ...SEARCH_TOOLS]);
  }

  /** A search found these: the model has them from its next request. */
  load(names: readonly string[]): void {
    this.#loaded = new Set([...this.#loaded, ...names]);
    this.declare([...this.activeNames, ...names]);
    this.#host.changed();
  }

  /** What an extension wants the model to have. */
  setActive(names: readonly string[]): void {
    const before = new Set(this.activeNames);
    this.declare(names);
    const now = new Set(this.activeNames);
    const loaded = [...this.#loaded].filter((name) => now.has(name) || !before.has(name));
    const more = this.activeNames.filter((name) => ON_DEMAND.has(this.#exposure(name)) && !this.#loaded.has(name));
    if (loaded.length < this.#loaded.size || more.length > 0) {
      this.#loaded = new Set([...loaded, ...more]);
      this.#host.keepLoaded([...this.#loaded]);
    }
    this.#host.changed();
  }

  /** Settles what the model is told: tools still in use keep their place. */
  declare(names: readonly string[]): void {
    const wanted = new Set(names);
    const kept = this.activeNames.filter((name) => wanted.has(name));
    this.#active = [...new Set([...kept, ...wanted])].flatMap((name) => (this.#exposure(name) === "hidden" ? [] : (this.#tools.get(name) ?? [])));
  }

  /** What a tool may call itself: everything but the tools for the model alone and those switched off. */
  callable(): AgentTool[] {
    return this.reachable.flatMap(({ tool, callers }) => (callers && !callers.includes("tools") ? [] : [tool]));
  }

  /** Every tool something can call: those the model is told about, then those a search finds or only a script calls. */
  get reachable(): ReachableTool[] {
    const active = new Set(this.activeNames);
    const searches = active.has(TOOL_SEARCH);
    return [...this.#active, ...[...this.#tools.values()].filter(({ name }) => !active.has(name))].flatMap((tool): ReachableTool[] => {
      const exposure = this.#exposure(tool.name);
      const namespace = this.#definitions.get(tool.name)?.definition.namespace;
      const reached = { tool, ...(namespace ? { namespace: durableNamespace(namespace) } : {}) };
      if (ON_DEMAND.has(exposure)) {
        // Providers refuse a whole request for a parameter name they do not like.
        const loads = (searches || active.has(tool.name)) && isMcpInputSchemaDeclarable(tool.parameters);
        return [{ ...reached, ...(loads ? { deferred: true } : { callers: ["tools"] }) }];
      }
      if (!active.has(tool.name)) return [];
      return [exposure === "model-only" ? { ...reached, callers: ["model"] } : reached];
    });
  }

  get active(): readonly AgentTool[] {
    return this.#active;
  }

  get activeNames(): string[] {
    return this.#active.map((tool) => tool.name);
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
  get prompt(): Pick<NormalizedBuildSystemPromptOptions, "selectedTools" | "toolSnippets" | "toolGuidelines"> {
    const definitions = [...this.#definitions.values()].map(({ definition }) => definition);
    const said = <T extends { length: number }>(read: (tool: ToolDefinition) => T) =>
      Object.fromEntries(definitions.map((tool) => [tool.name, read(tool)] as const).filter(([, text]) => text.length > 0));
    return {
      selectedTools: this.activeNames,
      toolSnippets: said((tool) => oneLine(tool.promptSnippet)),
      toolGuidelines: said((tool) => distinct(tool.promptGuidelines)),
    };
  }
}
