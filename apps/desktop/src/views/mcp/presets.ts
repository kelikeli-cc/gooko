// Shared MCP UI presets and helpers used by the MCP settings view and editor dialog.
import type { McpExposure, McpRoleScope, McpServerConfig } from "../../client.ts";

export interface KvRow {
  id: number;
  key: string;
  value: string;
}

export type RemotePresetName = "atlassian" | "linear" | "notion" | "posthog" | "figma" | "sentry" | "github" | "context7";

/**
 * A remote server to connect in one step; its summary is `mcp.preset.<name>` in the locales. Only servers anyone's
 * client may sign in to are here: one that accepts registered apps only (Slack's) needs an OAuth app of the person's
 * own, whose client id they enter in the form's OAuth settings.
 */
export interface RemotePreset {
  readonly name: RemotePresetName;
  readonly label: string;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export const REMOTE_PRESETS: readonly RemotePreset[] = [
  { name: "atlassian", label: "Jira / Confluence", url: "https://mcp.atlassian.com/v1/mcp" },
  { name: "linear", label: "Linear", url: "https://mcp.linear.app/mcp" },
  { name: "notion", label: "Notion", url: "https://mcp.notion.com/mcp" },
  { name: "posthog", label: "PostHog", url: "https://mcp.posthog.com/mcp" },
  { name: "figma", label: "Figma", url: "https://mcp.figma.com/mcp" },
  { name: "sentry", label: "Sentry", url: "https://mcp.sentry.dev/mcp" },
  {
    name: "github",
    label: "GitHub",
    url: "https://api.githubcopilot.com/mcp/",
    headers: { Authorization: '!t=$(gh auth token) && [ -n "$t" ] && printf \'Bearer %s\' "$t"' },
  },
  { name: "context7", label: "Context7", url: "https://mcp.context7.com/mcp" },
];

export const DEFAULT_SCOPES: McpRoleScope = { main: true, session: true, run: false };

export const hasAuthHeader = (item: McpServerConfig) => Object.keys(item.headers ?? {}).some((k) => k.toLowerCase() === "authorization");

/** Whether a server reaches the conversations it does by default (Gooko and sessions, not routines). */
export const isDefaultScopes = (scopes: McpRoleScope): boolean =>
  scopes.main === DEFAULT_SCOPES.main && scopes.session === DEFAULT_SCOPES.session && scopes.run === DEFAULT_SCOPES.run;

/** The editor's Advanced fold (loading mode, allowed in) opens by itself only when something in it differs from the default. */
export const mcpAdvancedOpen = (exposure: McpExposure, scopes: McpRoleScope): boolean => exposure !== "codemode" || !isDefaultScopes(scopes);

/**
 * The integrations list, as groups under headings: shared and personal apart when other people use the host and
 * something is shared; one group without a heading otherwise (alone, the difference means nothing).
 */
export function mcpGroups<T extends Pick<McpServerConfig, "layer">>(
  servers: readonly T[],
  hasOthers: boolean,
): { readonly key: "shared" | "personal" | "all"; readonly items: T[] }[] {
  const shared = servers.filter((s) => s.layer === "shared");
  if (!hasOthers || shared.length === 0) return servers.length > 0 ? [{ key: "all", items: [...servers] }] : [];
  return [
    { key: "shared" as const, items: shared },
    { key: "personal" as const, items: servers.filter((s) => s.layer !== "shared") },
  ].filter((g) => g.items.length > 0);
}
