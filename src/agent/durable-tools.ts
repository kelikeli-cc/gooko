// The tools pi-durable brings itself: `codemode`, whose scripts call other tools, and `tool_search`, which finds the
// tools the model was not told about. Durable runs them. Pi's extensions know both by name (the MCP extension switches
// them on), so both are registered with Pi as well, with what the system prompt says of them.
import { setTimeout as delay } from "node:timers/promises";
import type { Context } from "@earendil-works/chord/context";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import type { ExtensionFactory, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Agent, PromptInput, ToolRegistration } from "@earendil-works/pi-durable";
import { createCodemodeExtension, namespacesOf } from "@earendil-works/pi-durable/codemode";
import { createToolSearchTool, TOOL_SEARCH_TOOL_NAME } from "@earendil-works/pi-durable/tool-search";

const SCRIPT_MEMORY_BYTES = 256 * 1024 * 1024;
/** Each has a worker and memory of its own. */
const SCRIPTS_AT_ONCE = 2;
/** The ones that run may wait for this one (a subagent's script): past this it runs beside them. */
const SCRIPT_WAIT_MS = 60_000;
/** Tools behind a script's `models.*`: neither the apps nor the extensions hear of their calls. */
const WITHIN_SCRIPTS = "pi.codemode.";

export const CODEMODE = "codemode";
export const TOOL_SEARCH = TOOL_SEARCH_TOOL_NAME;
export const isWithinScripts = (name: string) => name.startsWith(WITHIN_SCRIPTS);

const codemode = createCodemodeExtension({ sandbox: new CodemodeSandbox({ memoryLimitBytes: SCRIPT_MEMORY_BYTES }) });
/** What scripts need besides the tool: its timer, the hint on a tool only they may call, and the tools of `models.*`. */
export const scriptParts = {
  tasks: codemode.tasks ?? [],
  hooks: codemode.hooks ?? [],
  tools: (codemode.tools ?? []).filter((tool) => isWithinScripts(tool.name)),
} as const;

const isMcpTool = (tool: { readonly name: string }) => tool.name.startsWith("mcp__");
const MCP_RESULT = 'Tools of MCP servers resolve to `{ content, structuredContent?, isError? }`; `api("<tool>")` shows the whole type.';

/**
 * What the system prompt says of the tools that scripts reach. Of the input a section is rendered with, this one reads
 * only `agent`.
 * MCP tools offered to the model are told of in one sentence: listed by name, they would change the prompt whenever
 * their server connects a moment earlier or later.
 */
export async function scriptSection(agent: Agent, context: Context): Promise<string | undefined> {
  const isListed = (tool: ToolRegistration) => !isMcpTool(tool) || !agent.tools.some(({ name }) => name === tool.name);
  const extensions = agent.extensions.map((extension) => ({ ...extension, tools: extension.tools?.filter(isListed) ?? [] }));
  const input = { agent: { ...agent, extensions, callable: agent.callable.filter(isListed) } } as Partial<PromptInput> as PromptInput;
  const text = await codemode.sections?.[0]?.render(input, context);
  return text && `${text}\n${MCP_RESULT}`;
}

/** Durable looks at a tool's own words only; what its server says of itself is searched as well. */
function withServersWords(agent: Agent): Agent {
  const namespaces = namespacesOf(agent.extensions);
  const deferred = agent.deferred.map((tool) => {
    const { name = "", description = "", instructions = "" } = namespaces.get(tool.name) ?? {};
    return { ...tool, description: `${tool.description}\n${name} ${description} ${instructions}` };
  });
  return { ...agent, deferred };
}

const search = createToolSearchTool();
const toolSearch: ToolRegistration = {
  ...search,
  execute: (args, api, context) => search.execute(args as never, { ...api, agent: async (at) => withServersWords(await api.agent(at)) }, context),
};

let scripts = 0;
const nextScripts: (() => void)[] = [];

/** Runs a script once fewer than `SCRIPTS_AT_ONCE` do. */
async function inTurn<T>(signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
  if (scripts >= SCRIPTS_AT_ONCE) {
    const free = Promise.withResolvers<void>();
    nextScripts.push(free.resolve);
    await Promise.race([free.promise, delay(SCRIPT_WAIT_MS, undefined, { ref: false, ...(signal ? { signal } : {}) }).catch(() => undefined)]);
    const place = nextScripts.indexOf(free.resolve);
    if (place >= 0) nextScripts.splice(place, 1);
  }
  scripts += 1;
  try {
    return await run();
  } finally {
    scripts -= 1;
    nextScripts.shift()?.();
  }
}

const ownTools = (codemode.tools ?? []).map((tool): ToolRegistration => {
  if (tool.name !== CODEMODE) return tool;
  return { ...tool, execute: (args, api, context) => inTurn(context.abortSignal, async () => tool.execute(args as never, api, context)) };
});

const own = new Map([...ownTools, toolSearch].map((tool) => [tool.name, tool]));
/** Durable's own tool of that name, which runs with more than Pi gives a tool. */
export const durableTool = (name: string): ToolRegistration | undefined => own.get(name);

type Said = Pick<ToolDefinition, "promptSnippet" | "promptGuidelines" | "reachesTools">;
const SAID: Readonly<Record<string, Said>> = {
  [CODEMODE]: {
    promptSnippet: "Run JavaScript that calls other tools",
    promptGuidelines: [
      "Use codemode to batch independent tool calls (Promise.allSettled), chain them, or filter large output, instead of many separate calls.",
    ],
    // The servers a script names are waited for before it starts: it asks for their tools as they are then.
    reachesTools: ({ code }) => (typeof code === "string" ? (code.match(/[\w$.-]+/g) ?? []) : []),
  },
  [TOOL_SEARCH]: { promptSnippet: "Search for tools that are not loaded yet and load the matches", reachesTools: () => "all" },
};

/** What the system prompt of a conversation says of its scripts, by what extensions know as its `sessionManager`. */
export const sectionSource = new WeakMap<object, () => Promise<string | undefined>>();

export const durableTools: ExtensionFactory = (pi) => {
  // Here, so that it comes before the MCP extension's: that one tells of the servers this section leaves out.
  pi.on("before_agent_start", async ({ systemPromptOptions: { sections } }, ctx) => {
    const text = await sectionSource.get(ctx.sessionManager)?.();
    if (text) sections[CODEMODE] = text;
  });
  for (const [name, said] of Object.entries(SAID)) {
    const { description, parameters, constrainedSampling } = own.get(name)!;
    pi.registerTool({
      name,
      label: name,
      description,
      parameters: parameters as ToolDefinition["parameters"],
      ...(constrainedSampling === undefined ? {} : { constrainedSampling }),
      ...said,
      // Scripts start no scripts, and have a search of their own.
      exposure: "model-only",
      defaultActive: false,
      execute: () => Promise.reject(new Error(`${name} runs in pi-durable`)),
    });
  }
};
