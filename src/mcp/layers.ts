// MCP in two layers (docs/multi-user.md §0.1): the shared servers (`shared/mcp/mcp.json`, the owner's to change,
// everyone's to use, each person may turn one off for themselves) and each person's own (`users/<id>/mcp/mcp.json`).
// Pi reads one file per agent directory, so Gooko writes each person's `users/<id>/pi/mcp.json` from the two: their
// own server wins over a shared one of the same name. Sign-ins (`mcp-auth.json`) stay in the person's Pi directory, so
// a shared server that needs OAuth is signed in to by each person. A shared server is on for everyone except the people
// who turned it off (`sharedMcpOff`); its own `enabled` says nothing.
import { join } from "node:path";
import type { GookoHome } from "../home.ts";
import { personDir, personPiDir } from "../people.ts";
import type { McpRoleScope, McpServerConfig } from "../protocol.ts";
import { loadPersonSettings, savePersonSettings } from "../settings.ts";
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
    .map(([name, entry]) => [name, { ...entry, enabled: !off.has(name) }] as const);
  writeRawMcpFile(effectiveMcp(home, userId), { ...own, mcpServers: { ...Object.fromEntries(shared), ...Object.fromEntries(ownServers) } });
}

/**
 * A shared server whose own file says `enabled: false` was off for everyone (up to 0.3.6, or written so by hand): it is
 * turned off for each of these people, and the file says nothing of it any more. At start, before their files are made.
 */
export function settleSharedOff(home: Pick<GookoHome, "root">, userIds: readonly string[]): void {
  const file = readRawMcpFile(sharedMcp(home));
  const servers = Object.entries(file.mcpServers ?? {});
  const names = servers.flatMap(([name, entry]) => (entry.enabled === false ? [name] : []));
  if (names.length === 0) return;
  for (const userId of userIds) {
    const { sharedMcpOff } = loadPersonSettings(home, userId);
    savePersonSettings(home, userId, { sharedMcpOff: [...new Set([...sharedMcpOff, ...names])] });
  }
  writeRawMcpFile(sharedMcp(home), { ...file, mcpServers: Object.fromEntries(servers.map(([name, entry]) => [name, { ...entry, enabled: true }])) });
}

/** Both layers as the person sees them: shared ones marked (on or off for them), their own; sign-ins are theirs. */
export function listLayeredMcp(home: Pick<GookoHome, "root">, userId: string, scopes: Readonly<Record<string, McpRoleScope>>): McpServerConfig[] {
  const off = new Set(loadPersonSettings(home, userId).sharedMcpOff);
  const signedIn = readOAuthPresence(effectiveMcp(home, userId));
  const hasToken = (s: McpServerConfig) => hasTokenFor(signedIn, s.name, s.url);
  const everyones = listMcpServers(sharedMcp(home), scopes);
  const sharedKeys = new Set(everyones.map((s) => normalizeNameKey(s.name)));
  const own = listMcpServers(personalMcp(home, userId), scopes).map((s) => ({
    ...s,
    layer: "personal" as const,
    hasOAuthToken: hasToken(s),
    ...(sharedKeys.has(normalizeNameKey(s.name)) ? { replacesShared: true as const } : {}),
  }));
  const ownKeys = new Set(own.map((s) => normalizeNameKey(s.name)));
  const shared = everyones
    .filter((s) => !ownKeys.has(normalizeNameKey(s.name)))
    .map((s) => ({ ...s, layer: "shared" as const, enabled: !off.has(s.name), hasOAuthToken: hasToken(s) }));
  return [...shared, ...own];
}

/**
 * A server was renamed (`to`), or is gone: what each of these people chose for it (off, which conversations may use
 * it) goes with it, unless they still have a server of the old name.
 */
export function carryMcpChoices(home: Pick<GookoHome, "root">, userIds: readonly string[], from: string, to?: string): void {
  for (const userId of userIds) {
    const { mcpScopes, sharedMcpOff } = loadPersonSettings(home, userId);
    const { [from]: scopes, ...others } = mcpScopes;
    const off = sharedMcpOff.includes(from);
    if ((!scopes && !off) || listLayeredMcp(home, userId, {}).some((s) => s.name === from)) continue;
    savePersonSettings(home, userId, {
      mcpScopes: { ...others, ...(to && scopes ? { [to]: scopes } : {}) },
      sharedMcpOff: [...sharedMcpOff.filter((name) => name !== from), ...(to && off ? [to] : [])],
    });
  }
}
