// The app's MCP requests (list, save, delete, toggle, probe, discover, import, sign in and out, a sign-in card closed)
// on the caller's own Pi directory: every person manages their own servers and logins (docs/multi-user.md §4.5). No
// answer holds a credential, and what the form saves is sealed as an import is (src/mcp/credentials.ts).
import { clientError, invalidParams } from "../client-errors.ts";
import type { Answers, RequestCall } from "../gooko/answers.ts";
import { makeParamHelpers } from "../gooko/helpers.ts";
import type { GookoRequestContext } from "../gooko/requests.ts";
import {
  deleteMcpServer,
  discoverExternalMcpServers,
  importDiscoveredMcpServers,
  importPastedMcpServers,
  previewMcpImport,
  probeMcpServers,
  saveMcpServer,
  toggleMcpServer,
} from "../mcp.ts";
import { personHome } from "../people.ts";
import { loadProjects } from "../projects.ts";
import type { McpExposure, McpOAuthConfig, McpRoleScope, McpTransport } from "../protocol.ts";
import { DEFAULT_MCP_SCOPE, loadPersonSettings, savePersonSettings } from "../settings.ts";
import { mcpFileWith, normalizeNameKey, readRawMcpFile, type SaveMcpInput } from "./config.ts";
import { forClient, restoreKept, sealCredentials } from "./credentials.ts";
import { mcpEnv } from "./env.ts";
import { carryMcpChoices, listLayeredMcp, type McpLayer, personalMcp, sharedMcp, writeEffectiveMcp } from "./layers.ts";

export function mcpAnswers(ctx: GookoRequestContext, { params, client }: RequestCall): Answers<"mcp"> {
  const mine = personHome(ctx.home, client.userId); // with the caller's own Pi directory: their MCP sign-ins and the file Pi reads
  const ownProjects = () => loadProjects(ctx.home).filter((p) => p.userId === client.userId);
  // Which layer a change goes to: the caller's own servers, or the shared ones (the owner's; access.ts checks).
  const layer: McpLayer = makeParamHelpers(params).str("layer") === "shared" ? "shared" : "personal";
  const placeOf = (of: McpLayer) => (of === "shared" ? sharedMcp(ctx.home) : personalMcp(ctx.home, client.userId));
  const source = placeOf(layer);
  const scopesNow = () => loadPersonSettings(ctx.home, client.userId).mcpScopes;
  const listed = () => listLayeredMcp(ctx.home, client.userId, scopesNow()).map((s) => forClient(s, s.layer !== "shared" || client.role === "owner"));
  // Pi reads each person's file made from both layers: a shared change reaches everyone, and their conversations
  // relaunch with it (src/mcp/live.ts).
  const peopleOf = (of: McpLayer) => (of === "shared" ? ctx.store.accounts.listUsers().map((u) => u.id) : [client.userId]);
  const rewrite = (people: readonly string[]) => {
    for (const id of people) writeEffectiveMcp(ctx.home, id);
    ctx.mcp.renew(people);
  };
  // On or off, for the caller alone: a shared server's own file says nothing of it (src/mcp/layers.ts).
  const turnSharedOn = (name: string, on: boolean) => {
    const { sharedMcpOff } = loadPersonSettings(ctx.home, client.userId);
    if (sharedMcpOff.includes(name) !== on) return;
    const others = sharedMcpOff.filter((n) => n !== name);
    savePersonSettings(ctx.home, client.userId, { sharedMcpOff: on ? others : [...others, name] });
  };
  /**
   * Signs people out of a server that is going, or going to another name or URL: Pi keeps a sign-in by both, so it
   * would stay behind with nothing to show it. While the server is still in the file Pi reads.
   */
  const signOut = async (of: McpLayer, name: string, people: readonly string[]) => {
    const signedIn = people.filter((id) => listLayeredMcp(ctx.home, id, {}).some((s) => s.name === name && s.layer === of && s.hasOAuthToken));
    await Promise.all(
      signedIn.map(async (id) => {
        try {
          await ctx.mcpLogin.logout(personHome(ctx.home, id), name);
        } catch (error) {
          console.error(`signing ${id} out of the MCP server ${name}:`, error);
        }
      }),
    );
  };
  return {
    "mcp.list": () => ({ servers: listed() }),
    "mcp.save": async ({ typed, str, bool, strings, record, need }) => {
      const name = need("name");
      const previousName = str("previousName") || undefined;
      const rawScopes = typed("scopes", "object") as Record<string, unknown> | undefined;
      let scopes: McpRoleScope | undefined;
      if (rawScopes) {
        scopes = {
          main: typeof rawScopes.main === "boolean" ? rawScopes.main : DEFAULT_MCP_SCOPE.main,
          session: typeof rawScopes.session === "boolean" ? rawScopes.session : DEFAULT_MCP_SCOPE.session,
          run: typeof rawScopes.run === "boolean" ? rawScopes.run : DEFAULT_MCP_SCOPE.run,
        };
      }
      // Which conversations may use a server: the person's own choice, whichever layer it is in.
      if (bool("scopesOnly")) {
        if (!scopes) throw invalidParams("scopes is required");
        if (!listed().some((s) => s.name === name)) throw clientError(`Integration not found: ${name}`, `找不到这个应用集成：${name}`, "not_found");
        savePersonSettings(ctx.home, client.userId, { mcpScopes: { ...scopesNow(), [name]: scopes } });
        // Which roles see a server is a launch argument (`--exclude-tools`).
        ctx.mcp.renew([client.userId]);
        return { server: listed().find((s) => s.name === name) };
      }
      const transport = need("transport") as McpTransport;
      if (transport !== "http" && transport !== "stdio")
        throw clientError(`Invalid transport: ${String(transport)}`, `无效的传输类型：${String(transport)}`, "invalid_params");
      const rawToolExp = typed("toolExposure", "object") as Record<string, unknown> | undefined;
      const toolExposure = rawToolExp
        ? (Object.fromEntries(Object.entries(rawToolExp).filter(([, v]) => typeof v === "string")) as Record<string, McpExposure>)
        : undefined;
      const rawOAuth = typed("oauth", "object") as McpOAuthConfig | undefined;
      // Another layer when it moves: from the person's own servers to the shared ones, or back.
      const from: McpLayer = previousName && str("previousLayer") ? (str("previousLayer") === "shared" ? "shared" : "personal") : layer;
      const stored = readRawMcpFile(placeOf(from)).mcpServers?.[previousName ?? name];
      const moved = from !== layer ? stored : undefined;
      if (from !== layer && !moved) throw clientError(`Integration not found: ${previousName}`, `找不到这个应用集成：${previousName}`, "not_found");
      const given: SaveMcpInput = {
        name,
        previousName: moved ? undefined : previousName,
        create: bool("create"),
        transport,
        enabled: layer === "shared" ? true : bool("enabled"),
        exposure: str("exposure") as McpExposure | undefined,
        description: str("description"),
        url: str("url"),
        headers: record("headers"),
        command: str("command"),
        args: strings("args"),
        env: record("env"),
        cwd: str("cwd"),
        timeout: typed("timeout", "number"),
        oauth: rawOAuth,
        toolExposure,
        scopes,
      };
      // Refused before anything is saved: a key sealed for a server that is not would stay in the vault.
      const input = restoreKept(given, stored);
      const saving = mcpFileWith(source, input, moved);
      const before = previousName ?? saving.name;
      const next = saving.file.mcpServers?.[saving.name];
      const others = moved && from === "shared" ? peopleOf(from).filter((id) => id !== client.userId) : [];
      await signOut(from, before, stored && (before !== saving.name || stored.url !== next?.url) ? peopleOf(from) : others);
      const server = saveMcpServer(source, sealCredentials(input, client.userId, ctx.secrets, { stored }), moved);
      if (moved) deleteMcpServer(placeOf(from), before);
      const people = [...new Set([...peopleOf(layer), ...peopleOf(from)])];
      if (before !== server.name || moved) carryMcpChoices(ctx.home, people, before, server.name);
      const without = before !== server.name ? people : others;
      if (without.length > 0) ctx.mcp.forget(without, before);
      if (scopes) savePersonSettings(ctx.home, client.userId, { mcpScopes: { ...scopesNow(), [server.name]: scopes } });
      const enabled = bool("enabled");
      if (layer === "shared" && enabled !== undefined) turnSharedOn(server.name, enabled);
      rewrite(people);
      return { server: listed().find((s) => s.name === server.name) };
    },
    "mcp.delete": async ({ need }) => {
      const name = need("name");
      const stored = readRawMcpFile(source).mcpServers?.[name];
      if (!stored) throw clientError(`Integration not found: ${name}`, `找不到这个应用集成：${name}`, "not_found");
      // The shared server an own one stood in for takes over, with the same sign-in when it is at the same URL.
      const shared = layer === "personal" ? Object.entries(readRawMcpFile(placeOf("shared")).mcpServers ?? {}) : [];
      if (!shared.some(([other, entry]) => normalizeNameKey(other) === normalizeNameKey(name) && entry.url === stored.url))
        await signOut(layer, name, peopleOf(layer));
      deleteMcpServer(source, name);
      const people = peopleOf(layer);
      carryMcpChoices(ctx.home, people, name);
      rewrite(people);
      ctx.mcp.forget(people, name);
      return { deleted: name };
    },
    "mcp.setEnabled": ({ bool, need }) => {
      const name = need("name");
      const enabled = bool("enabled");
      if (enabled === undefined) throw invalidParams("enabled is required");
      const found = layer === "shared" ? Boolean(readRawMcpFile(source).mcpServers?.[name]) : toggleMcpServer(source, name, enabled);
      if (!found) throw clientError(`Integration not found: ${name}`, `找不到这个应用集成：${name}`, "not_found");
      // A shared server is turned on or off for the caller alone.
      if (layer === "shared") turnSharedOn(name, enabled);
      rewrite([client.userId]);
      if (!enabled) ctx.mcp.forget([client.userId], name);
      return { name, enabled };
    },
    "mcp.probe": async () => await probeMcpServers(mine, await mcpEnv(ctx.home, client.userId)),
    // The host account's own tool configs hold its owner's tokens: only the owner is shown them.
    "mcp.discover": () => ({ candidates: discoverExternalMcpServers(source, ownProjects(), client.role === "owner", client.language) }),
    "mcp.parseImport": ({ need }) => ({ servers: previewMcpImport(need("text"), source) }),
    "mcp.import": ({ str, strings }) => {
      // Credentials are sealed in the caller's vault; a shared server reads them from there for everyone.
      const ids = strings("ids");
      const text = str("text");
      let imported: ReturnType<typeof saveMcpServer>[] = [];
      try {
        if (ids?.length) imported = importDiscoveredMcpServers(source, ownProjects(), client.role === "owner", ids, client.userId, ctx.secrets);
        else if (text) imported = importPastedMcpServers(source, text, client.userId, ctx.secrets);
        if (layer === "shared") {
          for (const server of imported) {
            turnSharedOn(server.name, server.enabled);
            // Off for the caller alone: left in the file, it would be off for everyone from the next start (`settleSharedOff`).
            if (!server.enabled) toggleMcpServer(source, server.name, true);
          }
        }
      } finally {
        // What was saved before a server failed is saved: Pi's files follow it either way.
        rewrite(peopleOf(layer));
      }
      const names = new Set(imported.map((s) => s.name));
      const servers = listed();
      return { imported: servers.filter((s) => names.has(s.name) && s.layer === layer), servers };
    },
    "mcp.login.start": async ({ need }) => {
      return await ctx.mcpLogin.start(mine, need("name"), await mcpEnv(ctx.home, client.userId), {
        deviceId: client.deviceId,
        isLocal: client.isLocal,
        language: client.language,
      });
    },
    "mcp.login.complete": ({ need }) => ctx.mcpLogin.complete(mine.piDir, need("loginId"), need("redirectUrl"), client.language),
    "mcp.login.get": ({ need }) => ctx.mcpLogin.status(mine.piDir, need("loginId"), client.language),
    "mcp.login.cancel": ({ need }) => ({ cancelled: ctx.mcpLogin.cancel(mine.piDir, need("loginId")) }),
    "mcp.login.dismiss": ({ need }) => {
      ctx.mcp.dismiss(need("conversationId"), need("server"));
      return { dismissed: true };
    },
    "mcp.logout": async ({ need }) => {
      await ctx.mcpLogin.logout(mine, need("name"));
      return { loggedOut: true };
    },
  };
}
