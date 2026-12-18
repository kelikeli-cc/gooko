// Read-only classifier for MCP tools, used by subagents of both types (extensions/subagent/tools.ts).
// Zero imports from `src/` so extensions can load it cleanly without pulling server modules.

/** Unambiguous mutating verbs: blocked anywhere in an MCP tool name. */
const ALWAYS_MUTATING_VERBS = new Set([
  "create",
  "delete",
  "remove",
  "destroy",
  "drop",
  "send",
  "publish",
  "put",
  "patch",
  "write",
  "edit",
  "modify",
  "add",
  "append",
  "insert",
  "react",
  "merge",
  "purge",
  "invalidate",
  "trigger",
  "execute",
  "exec",
  "eval",
  "run",
  "invoke",
  "invite",
  "kick",
  "ban",
  "unarchive",
  "reopen",
  "move",
  "assign",
  "transition",
  "upload",
  "revoke",
  "cancel",
  "approve",
  "reject",
  "retweet",
  "unretweet",
  "follow",
  "unfollow",
  "unlike",
  "unpin",
  "rename",
  "fork",
  "reset",
  "flush",
  "clear",
  "enable",
  "disable",
  "restart",
  "mutate",
  "join",
  "leave",
  "open",
  "mark",
  "resolve",
  "rollback",
  "import",
  "link",
  "unlink",
  "hide",
  "unhide",
  "block",
  "unblock",
  "mute",
  "unmute",
  "clone",
  "copy",
  "restore",
  "schedule",
  "upsert",
  "replace",
  "overwrite",
  "wipe",
  "push",
  "commit",
  "submit",
  "share",
  "grant",
  "deny",
  "suspend",
  "deactivate",
  "transfer",
  "watch",
  "unwatch",
  "subscribe",
  "unsubscribe",
  "star",
  "unstar",
  "vote",
  "rank",
  "label",
  "tag",
  "flag",
  "report",
  "quote",
]);

/** Words that are mutating as verbs (`post_message`, `deploy_worker`) but safe as object nouns after a read verb (`get_post`, `get_deploy_logs`). */
const DUAL_NOUN_VERB_TOKENS = new Set([
  "post",
  "comment",
  "reply",
  "dm",
  "bookmark",
  "pin",
  "like",
  "deploy",
  "update",
  "sync",
  "archive",
  "set",
  "close",
  "start",
  "stop",
]);

/** Unambiguous read-only prefix verbs that permit object nouns (like `post`, `comment`, `deploy`) after them. */
const READ_PREFIX_VERBS = new Set([
  "get",
  "list",
  "read",
  "fetch",
  "search",
  "find",
  "check",
  "view",
  "show",
  "inspect",
  "describe",
  "lookup",
  "count",
  "scrape",
  "crawl",
  "crawling",
  "extract",
]);

/** Read-only verbs/indicators (no generic entity nouns like `conversations`, `issues`, `users`, `pages`, `workers`). */
const PURE_READONLY_VERBS = new Set([
  ...READ_PREFIX_VERBS,
  "whoami",
  "answer",
  "research",
  "history",
  "stats",
  "analytics",
  "metrics",
  "status",
  "diff",
  "timeline",
  "mentions",
  "observability",
]);

export interface ToolMetadataLike {
  readonly name?: string;
  readonly label?: string;
  readonly annotations?: {
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
  };
}

function stemToken(token: string): string {
  if (token.length <= 3) return token;
  if (token.endsWith("ies") && token.length > 4) return `${token.slice(0, -3)}y`;
  if (/(?:ches|shes|xes|zes|ses)$/.test(token)) return token.slice(0, -2);
  if (token.endsWith("s") && !token.endsWith("ss") && !token.endsWith("us") && !token.endsWith("is")) return token.slice(0, -1);
  return token;
}

function splitIdentifier(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Classifies a bare MCP tool name (e.g. `search_messages`) using MCP annotations and verb-position rules. */
export function isReadOnlyMcpToolName(rawToolName: string, annotations?: ToolMetadataLike["annotations"]): boolean {
  if (annotations?.destructiveHint === true || annotations?.readOnlyHint === false) return false;
  const rawTokens = splitIdentifier(rawToolName);
  if (rawTokens.length === 0) return false;
  const tokens = rawTokens.map(stemToken);
  if (tokens.some((t) => ALWAYS_MUTATING_VERBS.has(t))) return false;
  const firstReadIdx = tokens.findIndex((t) => READ_PREFIX_VERBS.has(t));
  for (let i = 0; i < tokens.length; i += 1) {
    if (DUAL_NOUN_VERB_TOKENS.has(tokens[i]!)) {
      // Safe only as an object noun after an unambiguous read prefix (e.g., `get_post`, `jira_get_comment`, `get_deploy_logs`).
      if (firstReadIdx < 0 || i <= firstReadIdx) return false;
    }
  }
  if (annotations?.readOnlyHint === true) return true;
  return tokens.some((t) => PURE_READONLY_VERBS.has(t));
}

function effectiveMcpSuffix(toolName: string, meta?: ToolMetadataLike): string | undefined {
  if (meta?.label) {
    const slash = meta.label.indexOf("/");
    if (slash >= 0 && slash + 1 < meta.label.length) return meta.label.slice(slash + 1).trim();
  }
  if (!toolName.startsWith("mcp__")) return undefined;
  const rest = toolName.slice("mcp__".length);
  const sep = rest.indexOf("__");
  if (sep <= 0 || sep + 2 >= rest.length) return undefined;
  return rest.slice(sep + 2);
}

/** Whether `toolName` is a read-only MCP tool (`mcp__<server>__<tool>`), respecting MCP annotations & untruncated labels. */
export function isReadOnlyMcpTool(toolName: string, meta?: ToolMetadataLike): boolean {
  if (!toolName.startsWith("mcp__")) return false;
  const suffix = effectiveMcpSuffix(toolName, meta);
  if (!suffix) return false;
  return isReadOnlyMcpToolName(suffix, meta?.annotations);
}
