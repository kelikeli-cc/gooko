// The tools a subagent gets, by type:
// - general: everything its conversation has, except what speaks to a person or another conversation, starts lasting
//   work, reshapes the assistant, writes a project's memory, uses saved secrets or drives the browser or the computer
//   (`parentOnly` in src/shared/bridge-methods.ts), MCP tools that are not read-only (what they change is outside this
//   Mac: a message sent, a ticket changed), and `subagent` itself;
// - explore: the same minus writing (`edit`, `write`, bridge tools not marked `readOnly`, other tools not hinted
//   read-only). It keeps bash: read-only is its instructions, as for the conversation itself.
// Pi's own file and shell tools are fresh copies bound to the subagent's directory, so a subagent's bash runs beside
// its siblings' instead of waiting in the conversation's one-at-a-time bash queue (extensions/described-bash.ts).
// Every other tool is the conversation's own, called through `ctx.executeTool` after an allowlist check.

import {
  createBashTool,
  createEditTool,
  createReadOnlyTools,
  createWriteTool,
  type ExtensionAPI,
  type ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";
import { isMcpInputSchemaDeclarable, mcpNamespace } from "@earendil-works/pi-mcp";
import { Type } from "typebox";
import { BRIDGE_TOOLS, PARENT_ONLY_BRIDGE_TOOLS, READ_ONLY_BRIDGE_TOOLS } from "../../src/shared/bridge-methods.ts";
import { isReadOnlyMcpTool, type ToolMetadataLike } from "../../src/shared/mcp-readonly.ts";

export const SUBAGENT_TYPES = ["general", "explore"] as const;
export type SubagentType = (typeof SUBAGENT_TYPES)[number];

/** Pi's own tools: a subagent gets its own copies, never the conversation's. */
const OWN_TOOL_NAMES: ReadonlySet<string> = new Set(["read", "bash", "edit", "write", "grep", "find", "ls"]);
/**
 * Never a subagent's, beside `parentOnly` bridge tools: tools that run or rearrange the conversation's own tools, and
 * asking the person and the line under the turn's reply (model-only already, so not callable; named so they stay out if that changes).
 */
const NEVER_TOOLS: ReadonlySet<string> = new Set(["subagent", "codemode", "tool_search", "ask_user", "wrap_up"]);

/** MCP tools declared directly before a subagent searches them with its own `find_tools` instead. */
export const MCP_DIRECT_LIMIT = 20;
const FIND_TOOLS_DEFAULT_LIMIT = 8;
const FIND_TOOLS_MAX_LIMIT = 15;

export interface DeclaredTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: unknown;
}

export type ToolContentBlock = { readonly type: "text"; readonly text: string } | { readonly type: "image"; readonly data: string; readonly mimeType: string };

export interface ToolExecutionOutcome {
  readonly content: readonly ToolContentBlock[];
  readonly isError: boolean;
  /**
   * Already bounded by the tool itself, with a closing note on how to get the rest: Pi's own tools (bash keeps the last
   * 2,000 lines or 50 KB and names the file holding the full output, read says which `offset` continues) and
   * `find_tools`. The runner leaves these as they are; a second cut would drop that note and, for bash, the tail.
   */
  readonly bounded?: true;
}

interface McpCatalogEntry {
  readonly name: string;
  readonly label?: string;
  readonly description: string;
  readonly parameters: unknown;
  readonly namespaceDescription?: string;
  readonly serverKey?: string;
}

function mcpServerNamespaceOf(toolName: string, namespaceName?: string): string | undefined {
  if (namespaceName?.startsWith("mcp__")) return namespaceName.toLowerCase();
  if (!toolName.startsWith("mcp__")) return undefined;
  const rest = toolName.slice("mcp__".length);
  const sep = rest.indexOf("__");
  if (sep <= 0) return undefined;
  return `mcp__${rest.slice(0, sep)}`.toLowerCase();
}

function normalizeContent(raw: unknown): ToolContentBlock[] {
  if (!Array.isArray(raw)) {
    return [{ type: "text", text: typeof raw === "string" ? raw : JSON.stringify(raw ?? "") }];
  }
  const out: ToolContentBlock[] = [];
  for (const block of raw) {
    if (!block || typeof block !== "object") continue;
    const item = block as { type?: unknown; text?: unknown; data?: unknown; mimeType?: unknown };
    if (item.type === "text" && typeof item.text === "string") {
      out.push({ type: "text", text: item.text });
    } else if (item.type === "image" && typeof item.data === "string" && typeof item.mimeType === "string") {
      out.push({ type: "image", data: item.data, mimeType: item.mimeType });
    }
  }
  return out.length > 0 ? out : [{ type: "text", text: "(empty result)" }];
}

export interface SubagentToolPool {
  /** Tools declared to the subagent's model now (its own `find_tools` adds MCP tools as it goes). */
  declaredTools(): DeclaredTool[];
  /** One line per MCP server the subagent can reach, for its system prompt; "(none)" when there are none. */
  readonly mcpServerSummary: string;
  /** Whether the subagent finds MCP tools with its own `find_tools` (more than MCP_DIRECT_LIMIT of them). */
  readonly usesFindTools: boolean;
  /** Runs a tool call; a tool outside the pool is refused before `ctx.executeTool` is reached. */
  execute(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolExecutionOutcome>;
  /** The conversation's tools this subagent may call through `ctx.executeTool`. */
  readonly allowedCallableNames: ReadonlySet<string>;
}

export interface BuildToolPoolOptions {
  readonly pi: Pick<ExtensionAPI, "getAllTools">;
  readonly ctx: Pick<ExtensionToolContext, "tools" | "executeTool">;
  readonly targetCwd: string;
  readonly type: SubagentType;
}

/** Whether a subagent of `type` may call the conversation's tool `name` (Pi's own tools aside: it has copies). */
function offered(type: SubagentType, name: string, meta: ToolMetadataLike): boolean {
  if (OWN_TOOL_NAMES.has(name) || NEVER_TOOLS.has(name) || PARENT_ONLY_BRIDGE_TOOLS.has(name)) return false;
  if (name.startsWith("mcp__")) return isReadOnlyMcpTool(name, meta);
  if (type === "general") return true;
  if (BRIDGE_TOOLS.has(name)) return READ_ONLY_BRIDGE_TOOLS.has(name);
  return meta.annotations?.readOnlyHint === true;
}

export function buildSubagentToolPool(options: BuildToolPoolOptions): SubagentToolPool {
  const { pi, ctx, targetCwd, type } = options;
  const allMetaByName = new Map(pi.getAllTools().map((t) => [t.name, t]));

  const allowedCallableNames = new Set<string>();
  const baseDeclared: DeclaredTool[] = [];
  const localHandlers = new Map<string, (args: Record<string, unknown>, signal?: AbortSignal) => Promise<ToolExecutionOutcome>>();

  // 1. Pi's own tools, bound to the subagent's directory.
  const ownTools = [
    ...createReadOnlyTools(targetCwd),
    createBashTool(targetCwd),
    ...(type === "general" ? [createEditTool(targetCwd), createWriteTool(targetCwd)] : []),
  ];
  for (const tool of ownTools) {
    baseDeclared.push({ name: tool.name, description: tool.description, parameters: tool.parameters });
    localHandlers.set(tool.name, async (args, signal) => {
      try {
        // Pi's own pipeline repairs arguments first (an `edits` list sent as a JSON string, one edit object, legacy
        // top-level oldText/newText): do the same, on a copy since the repair may change what it is given.
        const prepared = tool.prepareArguments ? (tool.prepareArguments({ ...args }) as Record<string, unknown>) : args;
        const result = (await tool.execute(`sub-${tool.name}`, prepared, signal)) as { content: unknown; isError?: boolean };
        // A command that exits non-zero comes back as a result marked an error, not a throw.
        return { content: normalizeContent(result.content), isError: result.isError === true, bounded: true };
      } catch (error) {
        // Bash fails with its output, bounded the same way, in the error's message.
        return { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true, bounded: true };
      }
    });
  }

  // 2. The conversation's tools this type may use: MCP tools go to a catalog (searched when there are many).
  const mcpCatalog: McpCatalogEntry[] = [];
  const mcpServersSeen = new Map<string, { count: number; description?: string }>();
  for (const callable of ctx.tools) {
    const meta = allMetaByName.get(callable.name);
    if (!offered(type, callable.name, { name: callable.name, label: callable.label, annotations: meta?.annotations })) continue;
    if (!callable.name.startsWith("mcp__")) {
      allowedCallableNames.add(callable.name);
      baseDeclared.push({ name: callable.name, description: callable.description, parameters: callable.parameters });
      continue;
    }
    if (!isMcpInputSchemaDeclarable(callable.parameters)) continue;
    const serverKey = mcpServerNamespaceOf(callable.name, meta?.namespace?.name);
    allowedCallableNames.add(callable.name);
    mcpCatalog.push({
      name: callable.name,
      label: callable.label,
      description: callable.description,
      parameters: callable.parameters,
      namespaceDescription: meta?.namespace?.description,
      serverKey,
    });
    if (serverKey) {
      const displayName = serverKey.replace(/^mcp__/, "");
      const prev = mcpServersSeen.get(displayName);
      mcpServersSeen.set(displayName, { count: (prev?.count ?? 0) + 1, description: prev?.description ?? meta?.namespace?.description });
    }
  }
  mcpCatalog.sort((a, b) => a.name.localeCompare(b.name));

  // Many MCP tools: the subagent finds them with its own `find_tools` (the conversation's active tools stay as they are).
  const usesFindTools = mcpCatalog.length > MCP_DIRECT_LIMIT;
  const loadedMcpNames = new Set<string>();
  const mcpByName = new Map(mcpCatalog.map((entry) => [entry.name, entry]));
  if (!usesFindTools) {
    for (const entry of mcpCatalog) loadedMcpNames.add(entry.name);
  } else {
    baseDeclared.push({
      name: "find_tools",
      description: "Search the MCP tools available to this subagent and load the matches. Call this before using a server's tools.",
      parameters: Type.Object({
        query: Type.String({ description: "Keywords (e.g. 'slack search messages', 'jira issue')" }),
        server: Type.Optional(Type.String({ description: "Optional MCP server name to filter by (e.g. 'slack', 'jira')" })),
        limit: Type.Optional(Type.Number({ description: `Max tools to load (default ${FIND_TOOLS_DEFAULT_LIMIT}, max ${FIND_TOOLS_MAX_LIMIT})` })),
      }),
    });
    localHandlers.set("find_tools", async (args) => {
      const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
      const serverRaw = typeof args.server === "string" ? args.server.trim() : "";
      const serverNs = serverRaw ? (serverRaw.startsWith("mcp__") ? serverRaw.replace(/-/g, "_") : mcpNamespace(serverRaw)).toLowerCase() : undefined;
      const limit =
        typeof args.limit === "number" && Number.isFinite(args.limit)
          ? Math.max(1, Math.min(FIND_TOOLS_MAX_LIMIT, Math.round(args.limit)))
          : FIND_TOOLS_DEFAULT_LIMIT;
      const terms = query.split(/\s+/).filter(Boolean);
      const scored: { entry: McpCatalogEntry; score: number }[] = [];
      for (const entry of mcpCatalog) {
        if (serverNs && entry.serverKey !== serverNs) continue;
        const haystack = `${entry.name} ${entry.label ?? ""} ${entry.description} ${entry.namespaceDescription ?? ""}`.toLowerCase();
        if (terms.length === 0) {
          scored.push({ entry, score: 1 });
          continue;
        }
        let score = 0;
        for (const term of terms) {
          if (entry.name.toLowerCase().includes(term)) score += 3;
          else if ((entry.label ?? "").toLowerCase().includes(term)) score += 2;
          else if (haystack.includes(term)) score += 1;
        }
        if (score > 0) scored.push({ entry, score });
      }
      scored.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name));
      const picked = scored.slice(0, limit).map((item) => item.entry);
      for (const entry of picked) loadedMcpNames.add(entry.name);
      if (picked.length === 0) {
        return {
          content: [{ type: "text", text: `No matching MCP tools for "${query}". Servers: ${[...mcpServersSeen.keys()].join(", ") || "(none)"}.` }],
          isError: false,
          bounded: true,
        };
      }
      const lines = picked.map((e) => `- ${e.name}: ${e.description.split("\n", 1)[0] ?? ""}`);
      return { content: [{ type: "text", text: `Loaded ${picked.length} MCP tool(s):\n${lines.join("\n")}` }], isError: false, bounded: true };
    });
  }

  const mcpServerSummary =
    mcpServersSeen.size === 0
      ? "(none)"
      : [...mcpServersSeen.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([name, info]) => `- ${name} (${info.count} tool${info.count === 1 ? "" : "s"})${info.description ? `: ${info.description}` : ""}`)
          .join("\n");

  return {
    allowedCallableNames,
    mcpServerSummary,
    usesFindTools,
    declaredTools(): DeclaredTool[] {
      const mcpDeclared: DeclaredTool[] = [];
      for (const name of loadedMcpNames) {
        const entry = mcpByName.get(name);
        if (entry) mcpDeclared.push({ name: entry.name, description: entry.description, parameters: entry.parameters });
      }
      return [...baseDeclared, ...mcpDeclared];
    },
    async execute(name, args, signal): Promise<ToolExecutionOutcome> {
      const local = localHandlers.get(name);
      if (local) return await local(args, signal);
      if (!allowedCallableNames.has(name)) {
        return { content: [{ type: "text", text: `Tool "${name}" is not available to this ${type} subagent.` }], isError: true };
      }
      try {
        const outcome = await ctx.executeTool(name, args, { signal });
        return { content: normalizeContent(outcome.result.content), isError: Boolean(outcome.isError) };
      } catch (error) {
        return { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true };
      }
    },
  };
}
