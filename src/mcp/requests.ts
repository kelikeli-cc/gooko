// The app's MCP requests (list, save, delete, toggle, probe, discover, import, sign in and out, a sign-in card closed)
// on the caller's own Pi directory: every person manages their own servers and logins (docs/multi-user.md §4.5). No
// answer holds a credential, and what the form saves is sealed as an import is (src/mcp/credentials.ts).
import { clientError } from "../client-errors.ts";
import { makeParamHelpers, unknownRequest } from "../gooko/helpers.ts";
import type { GookoRequestContext } from "../gooko/requests.ts";
import { piEnv } from "../home.ts";
import {
  deleteMcpServer,
  discoverExternalMcpServers,
  importDiscoveredMcpServers,
  importPastedMcpServers,
  listMcpServers,
  previewMcpImport,
  probeMcpServers,
  saveMcpServer,
  toggleMcpServer,
} from "../mcp.ts";
import { personGookoDir, personHome } from "../people.ts";
import { loadProjects, toolPath } from "../projects.ts";
import type { ClientContext, McpExposure, McpOAuthConfig, McpRoleScope, McpTransport } from "../protocol.ts";
import { DEFAULT_MCP_SCOPE, loadPersonSettings, savePersonSettings } from "../settings.ts";
import type { MethodsIn } from "../shared/methods.ts";
import { withAutomation } from "../tools.ts";
import { mcpFileWith, normalizeNameKey, readRawMcpFile, type SaveMcpInput } from "./config.ts";
import { forClient, restoreKept, sealCredentials } from "./credentials.ts";
import { carryMcpChoices, listLayeredMcp, type McpLayer, personalMcp, sharedMcp, writeEffectiveMcp } from "./layers.ts";
import { withKeyRefused } from "./problems.ts";

export async function handleMcpRequest(
  ctx: GookoRequestContext,
  method: MethodsIn<"mcp">,
  params: Readonly<Record<string, unknown>>,
  client: ClientContext,
): Promise<unknown> {
  const { typed, str, bool, strings, record, need } = makeParamHelpers(params);
  const mine = personHome(ctx.home, client.userId); // with the caller's own Pi directory: their MCP sign-ins and the file Pi reads
  const ownProjects = () => loadProjects(ctx.home).filter((p) => p.userId === client.userId);
  // Which layer a change goes to: the caller's own servers, or the shared ones (the owner's; access.ts checks).
  const layer: McpLayer = str("layer") === "shared" ? "shared" : "personal";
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
  const piEnvOf = async (userId: string) => {
    const home = personHome(ctx.home, userId);
    return { ...process.env, ...piEnv(home), PATH: withAutomation(await toolPath(personGookoDir(home, userId))) };
  };
  // On or off, for the caller alone: a shared server's own file says nothing of it (src/mcp/layers.ts).
  const turnSharedOn = (name: string, on: boolean) => {
    const others = loadPersonSettings(ctx.home, client.userId).sharedMcpOff.filter((n) => n !== name);
    savePersonSettings(ctx.home, client.userId, { sharedMcpOff: on ? others : [...others, name] });
  };
  /**
   * Signs people out of a server that is going, or going to another name or URL: Pi keeps a sign-in by both, so it
   * would stay behind with nothing to show it. While the server is still in the file Pi reads.
   */
  const signOut = async (of: McpLayer, name: string, people = peopleOf(of)) => {
    const signedIn = people.filter((id) => listLayeredMcp(ctx.home, id, {}).some((s) => s.name === name && s.layer === of && s.hasOAuthToken));
    await Promise.all(
      signedIn.map(async (id) => {
        try {
          await ctx.mcpLogin.logout(personHome(ctx.home, id), name, await piEnvOf(id));
        } catch (error) {
          console.error(`signing ${id} out of the MCP server ${name}:`, error);
        }
      }),
    );
  };
  switch (method) {
    case "list_mcp":
      return { servers: listed() };
    case "save_mcp": {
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
        if (!scopes) throw new Error("scopes is required");
        if (!listed().some((s) => s.name === name)) throw clientError(`Integration not found: ${name}`, `找不到这个应用集成：${name}`);
        savePersonSettings(ctx.home, client.userId, { mcpScopes: { ...scopesNow(), [name]: scopes } });
        // Which roles see a server is a launch argument (`--exclude-tools`).
        ctx.mcp.renew([client.userId]);
        return { server: listed().find((s) => s.name === name) };
      }
      const transport = need("transport") as McpTransport;
      if (transport !== "http" && transport !== "stdio") throw clientError(`Invalid transport: ${String(transport)}`, `无效的传输类型：${String(transport)}`);
      const rawToolExp = typed("toolExposure", "object") as Record<string, unknown> | undefined;
      const toolExposure = rawToolExp
        ? (Object.fromEntries(Object.entries(rawToolExp).filter(([, v]) => typeof v === "string")) as Record<string, McpExposure>)
        : undefined;
      const rawOAuth = typed("oauth", "object") as McpOAuthConfig | undefined;
      // Another layer when it moves: from the person's own servers to the shared ones, or back.
      const from: McpLayer = previousName && str("previousLayer") ? (str("previousLayer") === "shared" ? "shared" : "personal") : layer;
      const stored = readRawMcpFile(placeOf(from)).mcpServers?.[previousName ?? name];
      const moved = from !== layer ? stored : undefined;
      if (from !== layer && !moved) throw clientError(`Integration not found: ${previousName}`, `找不到这个应用集成：${previousName}`);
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
        timeout: typed("timeout", "number") as number | undefined,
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
      if (stored && (before !== saving.name || stored.url !== next?.url)) await signOut(from, before);
      else if (others.length > 0) await signOut(from, before, others);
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
    }
    case "delete_mcp": {
      const name = need("name");
      const stored = readRawMcpFile(source).mcpServers?.[name];
      if (!stored) throw clientError(`Integration not found: ${name}`, `找不到这个应用集成：${name}`);
      // The shared server an own one stood in for takes over, with the same sign-in when it is at the same URL.
      const shared = layer === "personal" ? Object.entries(readRawMcpFile(placeOf("shared")).mcpServers ?? {}) : [];
      if (!shared.some(([other, entry]) => normalizeNameKey(other) === normalizeNameKey(name) && entry.url === stored.url)) await signOut(layer, name);
      deleteMcpServer(source, name);
      const people = peopleOf(layer);
      carryMcpChoices(ctx.home, people, name);
      rewrite(people);
      ctx.mcp.forget(people, name);
      return { deleted: name };
    }
    case "toggle_mcp": {
      const name = need("name");
      const enabled = bool("enabled");
      if (enabled === undefined) throw new Error("enabled is required");
      if (layer === "shared") {
        // A shared server is turned on or off for the caller alone.
        if (!listMcpServers(sharedMcp(ctx.home), {}).some((s) => s.name === name))
          throw clientError(`Integration not found: ${name}`, `找不到这个应用集成：${name}`);
        turnSharedOn(name, enabled);
        rewrite([client.userId]);
        if (!enabled) ctx.mcp.forget([client.userId], name);
        return { name, enabled };
      }
      if (!toggleMcpServer(source, name, enabled)) throw clientError(`Integration not found: ${name}`, `找不到这个应用集成：${name}`);
      rewrite([client.userId]);
      if (!enabled) ctx.mcp.forget([client.userId], name);
      return { name, enabled };
    }
    case "probe_mcp": {
      const { servers, errors } = await probeMcpServers(mine, await piEnvOf(client.userId));
      const settings = new Map(listed().map((s) => [s.name, s]));
      return { servers: servers.map((s) => withKeyRefused(s, settings.get(s.name))), errors };
    }
    // The host account's own tool configs hold its owner's tokens: only the owner is shown them.
    case "discover_mcp":
      return { candidates: discoverExternalMcpServers(source, ownProjects(), client.role === "owner", client.language) };
    case "parse_mcp_import":
      return { servers: previewMcpImport(need("text"), source) };
    case "import_mcp": {
      // Credentials are sealed in the caller's vault; a shared server reads them from there for everyone.
      const ids = strings("ids");
      const text = str("text");
      let imported: ReturnType<typeof saveMcpServer>[] = [];
      try {
        if (ids?.length) imported = importDiscoveredMcpServers(source, ownProjects(), client.role === "owner", ids, client.userId, ctx.secrets);
        else if (text) imported = importPastedMcpServers(source, text, client.userId, ctx.secrets);
        if (layer === "shared") for (const server of imported) turnSharedOn(server.name, server.enabled);
      } finally {
        // What was saved before a server failed is saved: Pi's files follow it either way.
        rewrite(peopleOf(layer));
      }
      const names = new Set(imported.map((s) => s.name));
      const servers = listed();
      return { imported: servers.filter((s) => names.has(s.name) && s.layer === layer), servers };
    }
    case "mcp_login_start": {
      return await ctx.mcpLogin.start(mine, need("name"), await piEnvOf(client.userId), {
        deviceId: client.deviceId,
        isLocal: client.isLocal,
        language: client.language,
      });
    }
    case "mcp_login_complete":
      return await ctx.mcpLogin.complete(mine.piDir, need("loginId"), need("redirectUrl"), client.language);
    case "mcp_login_status":
      return ctx.mcpLogin.status(mine.piDir, need("loginId"), client.language);
    case "mcp_login_cancel":
      return { cancelled: ctx.mcpLogin.cancel(mine.piDir, need("loginId")) };
    case "dismiss_mcp_signin":
      ctx.mcp.dismiss(need("conversation"), need("server"));
      return { dismissed: true };
    case "mcp_logout": {
      await ctx.mcpLogin.logout(mine, need("name"), await piEnvOf(client.userId));
      return { loggedOut: true };
    }
    default:
      return unknownRequest(method);
  }
}
