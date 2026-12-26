// Shared MCP UI presets and helpers used by the MCP settings view and editor dialog.
import type { McpExposure, McpProbeServer, McpProblem, McpRoleScope, McpServerConfig } from "../../client.ts";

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
  /** It lets nobody in without a sign-in: connecting it goes straight there. */
  readonly signsIn?: true;
}

export const REMOTE_PRESETS: readonly RemotePreset[] = [
  { name: "atlassian", label: "Jira / Confluence", url: "https://mcp.atlassian.com/v1/mcp", signsIn: true },
  { name: "linear", label: "Linear", url: "https://mcp.linear.app/mcp", signsIn: true },
  { name: "notion", label: "Notion", url: "https://mcp.notion.com/mcp", signsIn: true },
  { name: "todoist", label: "Todoist", url: "https://ai.todoist.net/mcp", signsIn: true },
  { name: "airtable", label: "Airtable", url: "https://mcp.airtable.com/mcp", signsIn: true },
  { name: "figma", label: "Figma", url: "http://127.0.0.1:3845/mcp" },
  {
    name: "github",
    label: "GitHub",
    url: "https://api.githubcopilot.com/mcp/",
    headers: { Authorization: '!t=$(gh auth token) && [ -n "$t" ] && printf \'Bearer %s\' "$t"' },
  },
  { name: "sentry", label: "Sentry", url: "https://mcp.sentry.dev/mcp", signsIn: true },
  { name: "posthog", label: "PostHog", url: "https://mcp.posthog.com/mcp", signsIn: true },
  { name: "supabase", label: "Supabase", url: "https://mcp.supabase.com/mcp", signsIn: true },
  { name: "cloudflare", label: "Cloudflare", url: "https://mcp.cloudflare.com/mcp", signsIn: true },
  { name: "context7", label: "Context7", url: "https://mcp.context7.com/mcp" },
];

export const presetAdded = (preset: RemotePreset, servers: readonly Pick<McpServerConfig, "name" | "url">[]): boolean =>
  servers.some((s) => s.name === preset.name || s.url === preset.url);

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

/** What the form opens on, to put right what is wrong: the key, one saved secret, the address or the command. */
interface CommandApp {
  readonly name: string;
  readonly url: string;
}
const NODE: CommandApp = { name: "Node.js", url: "https://nodejs.org/en/download" };
const UV: CommandApp = { name: "uv", url: "https://docs.astral.sh/uv/getting-started/installation/" };
const DOCKER: CommandApp = { name: "Docker", url: "https://www.docker.com/products/docker-desktop/" };
const GH: CommandApp = { name: "GitHub CLI", url: "https://cli.github.com" };
const COMMAND_APPS: Readonly<Record<string, CommandApp>> = { node: NODE, npm: NODE, npx: NODE, uv: UV, uvx: UV, docker: DOCKER, gh: GH };

/** What to install for a command most local servers start with: a new computer has none of them. */
export const commandApp = (command: string): CommandApp | undefined => COMMAND_APPS[command.split("/").at(-1) ?? ""];

/** The program a server is waiting for, with where to get it. */
export const missingApp = (problem: McpProblem | undefined): CommandApp | undefined =>
  problem?.kind === "gh-login" ? GH : problem?.kind === "command-missing" ? commandApp(problem.name ?? "") : undefined;

export type McpFix = { readonly field: "key" | "address" | "command" | "form" } | { readonly field: "secret"; readonly name: string };

/**
 * The way out of a problem, as the button on its row: something in the form, or asking again. Undefined for a shared
 * server someone else has to put right.
 */
export function mcpFix(problem: McpProblem | undefined, readOnly: boolean): McpFix | "retry" | undefined {
  const fix = ((): McpFix | "retry" => {
    switch (problem?.kind) {
      case "key-refused":
        return { field: "key" };
      case "secret-missing":
        return { field: "secret", name: problem.name ?? "" };
      case "wrong-address":
        return { field: "address" };
      case "stopped":
        return { field: "command" };
      case "env-missing":
      case "value-failed":
        return { field: "form" };
      default:
        return "retry";
    }
  })();
  return readOnly && fix !== "retry" ? undefined : fix;
}
