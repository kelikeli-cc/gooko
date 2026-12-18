// The app's MCP requests (list, save, delete, toggle, probe, discover, import, sign in and out, a sign-in card closed)
// on the caller's own Pi directory: every person manages their own servers and logins (docs/multi-user.md §4.5).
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
import { listLayeredMcp, type McpLayer, personalMcp, sharedMcp, writeEffectiveMcp } from "./layers.ts";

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
  const source = layer === "shared" ? sharedMcp(ctx.home) : personalMcp(ctx.home, client.userId);
  const scopesNow = () => loadPersonSettings(ctx.home, client.userId).mcpScopes;
  const listed = () => listLayeredMcp(ctx.home, client.userId, scopesNow());
  // Pi reads each person's file made from both layers: a shared change reaches everyone, and their conversations
  // relaunch with it (src/mcp/live.ts).
  const people = () => (layer === "shared" ? ctx.store.accounts.listUsers().map((u) => u.id) : [client.userId]);
  const rewrite = () => {
    for (const id of people()) writeEffectiveMcp(ctx.home, id);
    ctx.mcp.renew(people());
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
      const server = saveMcpServer(source, {
        name,
        previousName,
        transport,
        enabled: bool("enabled"),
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
      });
      const settings = loadPersonSettings(ctx.home, client.userId);
      const nextScopes: Record<string, McpRoleScope> = { ...settings.mcpScopes };
      if (previousName && previousName !== server.name) {
        if (!scopes && nextScopes[previousName]) nextScopes[server.name] = nextScopes[previousName]!;
        delete nextScopes[previousName];
      }
      if (scopes) nextScopes[server.name] = scopes;
      savePersonSettings(ctx.home, client.userId, { mcpScopes: nextScopes });
      rewrite();
      return { server: listed().find((s) => s.name === server.name) ?? server };
    }
    case "delete_mcp": {
      const name = need("name");
      if (!deleteMcpServer(source, name)) throw clientError(`Integration not found: ${name}`, `找不到这个应用集成：${name}`);
      rewrite();
      ctx.mcp.forget(people(), name);
      const settings = loadPersonSettings(ctx.home, client.userId);
      if (Object.hasOwn(settings.mcpScopes, name)) {
        const nextScopes = { ...settings.mcpScopes };
        delete nextScopes[name];
        savePersonSettings(ctx.home, client.userId, { mcpScopes: nextScopes });
      }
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
        const off = new Set(loadPersonSettings(ctx.home, client.userId).sharedMcpOff);
        if (enabled) off.delete(name);
        else off.add(name);
        savePersonSettings(ctx.home, client.userId, { sharedMcpOff: [...off] });
        writeEffectiveMcp(ctx.home, client.userId);
        ctx.mcp.renew([client.userId]);
        if (!enabled) ctx.mcp.forget([client.userId], name);
        return { name, enabled };
      }
      if (!toggleMcpServer(source, name, enabled)) throw clientError(`Integration not found: ${name}`, `找不到这个应用集成：${name}`);
      rewrite();
      if (!enabled) ctx.mcp.forget(people(), name);
      return { name, enabled };
    }
    case "probe_mcp": {
      const env = { ...process.env, ...piEnv(mine), PATH: withAutomation(await toolPath(personGookoDir(mine, client.userId))) };
      return await probeMcpServers(mine, env);
    }
    // The host account's own tool configs hold its owner's tokens: only the owner is shown them.
    case "discover_mcp":
      return { candidates: discoverExternalMcpServers(source, ownProjects(), client.role === "owner", client.language) };
    case "parse_mcp_import":
      return { servers: previewMcpImport(need("text")) };
    case "import_mcp": {
      // Credentials are sealed in the caller's vault; a shared server reads them from there for everyone.
      const ids = strings("ids");
      const text = str("text");
      let imported: ReturnType<typeof saveMcpServer>[] = [];
      try {
        if (ids?.length) imported = importDiscoveredMcpServers(source, ownProjects(), client.role === "owner", ids, client.userId, ctx.secrets);
        else if (text) imported = importPastedMcpServers(source, text, client.userId, ctx.secrets);
      } finally {
        // What was saved before a server failed is saved: Pi's files follow it either way.
        rewrite();
      }
      return { imported, servers: listed() };
    }
    case "mcp_login_start": {
      const env = { ...process.env, ...piEnv(mine), PATH: withAutomation(await toolPath(personGookoDir(mine, client.userId))) };
      return await ctx.mcpLogin.start(mine, need("name"), env, { deviceId: client.deviceId, isLocal: client.isLocal, language: client.language });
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
      const env = { ...process.env, ...piEnv(mine), PATH: withAutomation(await toolPath(personGookoDir(mine, client.userId))) };
      await ctx.mcpLogin.logout(mine, need("name"), env);
      return { loggedOut: true };
    }
    default:
      return unknownRequest(method);
  }
}
