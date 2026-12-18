// MCP in two layers (docs/multi-user.md §0.1): the shared servers (`shared/mcp/mcp.json`, the owner's to change,
// everyone's to use, each person may turn one off for themselves) and each person's own (`users/<id>/mcp/mcp.json`).
// Pi reads one file per agent directory, so Gooko writes each person's `users/<id>/pi/mcp.json` from the two: their
// own server wins over a shared one of the same name. Sign-ins (`mcp-auth.json`) stay in the person's Pi directory, so
// a shared server that needs OAuth is signed in to by each person.
import { join } from "node:path";
import type { GookoHome } from "../home.ts";
import { personDir, personPiDir } from "../people.ts";
import type { McpRoleScope, McpServerConfig } from "../protocol.ts";
import { loadPersonSettings } from "../settings.ts";
import { hasTokenFor, listMcpServers, type McpPlace, normalizeNameKey, readOAuthPresence, readRawMcpFile, writeRawMcpFile } from "./config.ts";

export type McpLayer = "shared" | "personal";

/** Where a layer's servers are kept (never read by Pi itself). */
export const sharedMcp = (home: Pick<GookoHome, "root">): McpPlace => ({ piDir: join(home.root, "shared", "mcp") });
export const personalMcp = (home: Pick<GookoHome, "root">, userId: string): McpPlace => ({ piDir: join(personDir(home, userId), "mcp") });
/** The file Pi reads for a person: both layers together. */
export const effectiveMcp = (home: Pick<GookoHome, "root">, userId: string): McpPlace => ({ piDir: personPiDir(home, userId) });

/**
 * Writes the person's `mcp.json` from the shared servers (those they turned off, off) and their own. An own server
 * with no description takes the shared one's of the same name: without one, Pi lists the server by the first line of
 * its instructions once it connects, so the system prompt changed every time a conversation started.
 */
export function writeEffectiveMcp(home: Pick<GookoHome, "root">, userId: string): void {
  const off = new Set(loadPersonSettings(home, userId).sharedMcpOff);
  const own = readRawMcpFile(personalMcp(home, userId));
  const sharedServers = Object.entries(readRawMcpFile(sharedMcp(home)).mcpServers ?? {});
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const sharedDescription = new Map(sharedServers.map(([name, entry]) => [normalizeNameKey(name), text(entry.description)]));
  const ownServers = Object.entries(own.mcpServers ?? {}).map(([name, entry]) => {
    const inherited = text(entry.description) ? undefined : sharedDescription.get(normalizeNameKey(name));
    return [name, inherited ? { ...entry, description: inherited } : entry] as const;
  });
  const ownKeys = new Set(ownServers.map(([name]) => normalizeNameKey(name)));
  const shared = sharedServers
    .filter(([name]) => !ownKeys.has(normalizeNameKey(name)))
    .map(([name, entry]) => [name, off.has(name) ? { ...entry, enabled: false } : entry] as const);
  writeRawMcpFile(effectiveMcp(home, userId), { ...own, mcpServers: { ...Object.fromEntries(shared), ...Object.fromEntries(ownServers) } });
}

/** Both layers as the person sees them: shared ones marked (on or off for them), their own; sign-ins are theirs. */
export function listLayeredMcp(home: Pick<GookoHome, "root">, userId: string, scopes: Readonly<Record<string, McpRoleScope>>): McpServerConfig[] {
  const off = new Set(loadPersonSettings(home, userId).sharedMcpOff);
  const signedIn = readOAuthPresence(effectiveMcp(home, userId));
  const hasToken = (s: McpServerConfig) => hasTokenFor(signedIn, s.name, s.url);
  const own = listMcpServers(personalMcp(home, userId), scopes).map((s) => ({ ...s, layer: "personal" as const, hasOAuthToken: hasToken(s) }));
  const ownKeys = new Set(own.map((s) => normalizeNameKey(s.name)));
  const shared = listMcpServers(sharedMcp(home), scopes)
    .filter((s) => !ownKeys.has(normalizeNameKey(s.name)))
    .map((s) => ({ ...s, layer: "shared" as const, enabled: s.enabled && !off.has(s.name), hasOAuthToken: hasToken(s) }));
  return [...shared, ...own];
}
