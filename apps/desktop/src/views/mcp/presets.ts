// Shared MCP UI presets and helpers used by the MCP settings view and editor dialog.
import type { McpExposure, McpProbeServer, McpRoleScope, McpServerConfig } from "../../client.ts";

export type RemotePresetName =
  "atlassian" | "linear" | "notion" | "todoist" | "airtable" | "figma" | "github" | "sentry" | "posthog" | "supabase" | "cloudflare" | "context7";

/**
 * A remote server to connect in one step; its summary is `mcp.preset.<name>` in the locales. Only servers anyone's
 * client may sign in to are here: one that accepts registered apps only (Slack's) needs an OAuth app of the person's
 * own, whose client id they enter in the form's OAuth settings. Figma's remote server refuses clients that are not on
 * its list (403), so its entry is the one the Figma app runs on the same computer.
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
  { name: "todoist", label: "Todoist", url: "https://ai.todoist.net/mcp" },
  { name: "airtable", label: "Airtable", url: "https://mcp.airtable.com/mcp" },
  { name: "figma", label: "Figma", url: "http://127.0.0.1:3845/mcp" },
  {
    name: "github",
    label: "GitHub",
    url: "https://api.githubcopilot.com/mcp/",
    headers: { Authorization: '!t=$(gh auth token) && [ -n "$t" ] && printf \'Bearer %s\' "$t"' },
  },
  { name: "sentry", label: "Sentry", url: "https://mcp.sentry.dev/mcp" },
  { name: "posthog", label: "PostHog", url: "https://mcp.posthog.com/mcp" },
  { name: "supabase", label: "Supabase", url: "https://mcp.supabase.com/mcp" },
  { name: "cloudflare", label: "Cloudflare", url: "https://mcp.cloudflare.com/mcp" },
  { name: "context7", label: "Context7", url: "https://mcp.context7.com/mcp" },
];

export const DEFAULT_SCOPES: McpRoleScope = { main: true, session: true, run: false };

/** Whether a server reaches the conversations it does by default (Gooko and sessions, not routines). */
export const isDefaultScopes = (scopes: McpRoleScope): boolean =>
  scopes.main === DEFAULT_SCOPES.main && scopes.session === DEFAULT_SCOPES.session && scopes.run === DEFAULT_SCOPES.run;

/** The editor's Advanced fold (loading mode, allowed in) opens by itself only when something in it differs from the default. */
export const mcpAdvancedOpen = (exposure: McpExposure, scopes: McpRoleScope): boolean => exposure !== "codemode" || !isDefaultScopes(scopes);

/**
 * What a row says of its integration. One set up to sign in and never signed in needs it even when it connects: some
 * servers list their tools without (src/mcp/agent.ts awaitsSignIn).
 */
export function mcpState(
  server: Pick<McpServerConfig, "enabled" | "signIn">,
  probe: Pick<McpProbeServer, "state"> | undefined,
  probing = false,
): "off" | "connecting" | "ready" | "sign-in" | "failed" {
  if (!server.enabled) return "off";
  if (server.signIn === "needed" || probe?.state === "needs-auth") return "sign-in";
  if (!probe) return probing ? "connecting" : "ready";
  return probe.state === "connected" ? "ready" : "failed";
}

/**
 * The integrations list, as groups under headings: with other people on the host, the person's own and the shared ones
 * apart; alone, one group without a heading (there the difference means nothing).
 */
export function mcpGroups<T extends Pick<McpServerConfig, "layer">>(
  servers: readonly T[],
  hasOthers: boolean,
): { readonly key: "shared" | "personal" | "all"; readonly items: T[] }[] {
  if (!hasOthers) return servers.length > 0 ? [{ key: "all", items: [...servers] }] : [];
  return [
    { key: "personal" as const, items: servers.filter((s) => s.layer !== "shared") },
    { key: "shared" as const, items: servers.filter((s) => s.layer === "shared") },
  ].filter((g) => g.items.length > 0);
}
