// Keeps the MCP tools `tool_search` loads from piling up. Pi declares a loaded tool on every later request until
// something removes it (compaction keeps it too), and nothing does: a conversation ended up carrying 136 MCP tools,
// most never called. So a search loads a few tools at a time, and the first turn after a compaction drops the loaded
// MCP tools the conversation neither called nor loaded since the compaction before; a later search loads one again when
// needed.
// They are dropped as the compaction ends (a retried or continuing run then goes on without them) and, for a
// conversation started again in between, on its first turn after the compaction (the branch says which turn that is).
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Most tools one `tool_search` loads (Pi's default is 8 and it sets no maximum). */
export const TOOL_SEARCH_MAX = 5;

/** Exposures whose tools are declared only once a search loads them, so dropping one again loses nothing. */
const LOADED_ON_DEMAND = new Set(["deferred", "codemode"]);

type BranchEntry = {
  readonly type: string;
  readonly message?: { readonly role?: string; readonly content?: unknown; readonly toolName?: string; readonly details?: unknown };
};

/**
 * Names of the tools called or loaded by `tool_search` between the compaction before the latest one and now (all of
 * them when there is none): one loaded just before the compaction may not have been called yet.
 */
export function toolsCalledSinceCompaction(entries: readonly BranchEntry[]): Set<string> {
  const compactions = entries.flatMap((entry, index) => (entry.type === "compaction" ? [index] : []));
  const from = compactions.length >= 2 ? compactions.at(-2)! + 1 : 0;
  const called = new Set<string>();
  for (const entry of entries.slice(from)) {
    if (entry.type !== "message") continue;
    if (entry.message?.role === "toolResult" && entry.message.toolName === "tool_search") {
      const loaded = (entry.message.details as { loaded?: unknown } | undefined)?.loaded;
      if (Array.isArray(loaded)) for (const name of loaded) if (typeof name === "string") called.add(name);
      continue;
    }
    if (entry.message?.role !== "assistant" || !Array.isArray(entry.message.content)) continue;
    for (const part of entry.message.content as { type?: string; name?: unknown }[]) {
      if (part?.type === "toolCall" && typeof part.name === "string") called.add(part.name);
    }
  }
  return called;
}

/** The active tools to keep: all but the MCP tools loaded on demand that were not called. */
export function keptAfterCompaction(active: readonly string[], exposure: ReadonlyMap<string, string>, called: ReadonlySet<string>): string[] {
  return active.filter((name) => !name.startsWith("mcp__") || !LOADED_ON_DEMAND.has(exposure.get(name) ?? "") || called.has(name));
}

/** Whether nothing has answered since the latest compaction: the next turn is the first after it. */
export function justCompacted(entries: readonly BranchEntry[]): boolean {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (entry.type === "compaction") return true;
    if (entry.type === "message" && entry.message?.role === "assistant") return false;
  }
  return false;
}

export function registerMcpLoadout(pi: ExtensionAPI): void {
  // Searches whose limit this cut down: Pi's schema tells the model the default is 8.
  const cut = new Set<string>();
  pi.on("tool_call", (event) => {
    if (event.toolName !== "tool_search") return undefined;
    const input = event.input as { limit?: unknown };
    if (typeof input.limit !== "number" || input.limit > TOOL_SEARCH_MAX) {
      input.limit = TOOL_SEARCH_MAX;
      cut.add(event.toolCallId);
    }
    return undefined;
  });
  pi.on("tool_result", (event) => {
    if (event.toolName !== "tool_search" || !cut.delete(event.toolCallId)) return undefined;
    const loaded = (event.details as { loaded?: unknown } | undefined)?.loaded;
    if (event.isError || !Array.isArray(loaded) || loaded.length < TOOL_SEARCH_MAX) return undefined;
    const note = ` (at most ${TOOL_SEARCH_MAX} a search here: search again for others)`;
    let added = false;
    const content = event.content.map((part) => {
      if (added || part.type !== "text") return part;
      added = true;
      const head = /^Loaded \d+ tools?/.exec(part.text)?.[0];
      return { ...part, text: head ? `${head}${note}${part.text.slice(head.length)}` : `${part.text}\n${note.trim()}` };
    });
    return added ? { content } : undefined;
  });
  const drop = (entries: readonly BranchEntry[]) => {
    const active = pi.getActiveTools();
    const exposure = new Map(pi.getAllTools().map((tool) => [tool.name, tool.exposure as string]));
    const kept = keptAfterCompaction(active, exposure, toolsCalledSinceCompaction(entries));
    if (kept.length < active.length) pi.setActiveTools(kept);
  };
  pi.on("session_compact", (_event, ctx) => {
    drop(ctx.sessionManager.getBranch());
  });
  // Before the preamble's handler, which lists the active tools.
  pi.on("before_agent_start", (_event, ctx) => {
    const entries = ctx.sessionManager.getBranch();
    if (justCompacted(entries)) drop(entries);
    return undefined;
  });
}
