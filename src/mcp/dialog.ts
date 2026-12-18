// An assistant's own MCP tools (`list_mcp_servers`, `save_mcp_server`, `remove_mcp_server`, extensions/mcp-tools.ts):
// the person's own servers, the layer Settings writes too (src/mcp/layers.ts). Never the generated `pi/mcp.json`,
// which the layers overwrite, and never the shared servers, which are the owner's to change in Settings.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { GookoDialogContext } from "../gooko/dialog.ts";
import { piEnv } from "../home.ts";
import { probeMcpServers, saveMcpServer } from "../mcp.ts";
import { personGookoDir, personHome } from "../people.ts";
import { toolPath } from "../projects.ts";
import type { McpRoleScope } from "../protocol.ts";
import { DEFAULT_MCP_SCOPE, loadPersonSettings, savePersonSettings } from "../settings.ts";
import type { ConversationRow } from "../store.ts";
import { withAutomation } from "../tools.ts";
import { agentMcpInput, awaitsSignIn, describeForAgent, maySignIn } from "./agent.ts";
import { readRawMcpFile } from "./config.ts";
import { listLayeredMcp, personalMcp, writeEffectiveMcp } from "./layers.ts";

const TAKES_EFFECT =
  "Saved to your person's own MCP servers. Your conversations relaunch with it once their current turn ends (this one too), so its tools are not in this turn: end the turn now.";

/** Fast single-URL HTTP 401 probe (respects Gooko's proxy env); returns `undefined` on ambiguous 405/error to allow fallback. */
async function probeSingleHttpNeedsAuth(url: string, env: NodeJS.ProcessEnv): Promise<boolean | undefined> {
  const payload = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "gooko", version: "0.1.0" } },
  });
  const curlStatus = async (method: "POST" | "GET"): Promise<string | undefined> => {
    const args = [
      "-sS",
      "-g",
      "-L",
      "--max-redirs",
      "5",
      "-o",
      "/dev/null",
      "-w",
      "%{http_code}",
      "--max-time",
      "8",
      "-X",
      method,
      "-H",
      "Accept: application/json, text/event-stream",
      ...(method === "POST" ? ["-H", "Content-Type: application/json", "-d", payload] : []),
      "--",
      url,
    ];
    try {
      const { stdout } = await promisify(execFile)("curl", args, { env, timeout: 10_000 });
      return stdout.trim();
    } catch {
      return undefined;
    }
  };
  const code = await curlStatus("POST");
  if (code === "401") return true;
  if (code === "405") {
    const getCode = await curlStatus("GET");
    return getCode === "401" ? true : getCode ? false : undefined;
  }
  return code ? false : undefined;
}

export async function handleMcpDialog(
  ctx: GookoDialogContext,
  row: ConversationRow,
  method: string,
  input: Readonly<Record<string, unknown>>,
): Promise<unknown> {
  const userId = row.userId;
  const own = personalMcp(ctx.home, userId);
  const scopes = () => loadPersonSettings(ctx.home, userId).mcpScopes;
  const listed = () => listLayeredMcp(ctx.home, userId, scopes());
  const probe = async () => {
    const home = personHome(ctx.home, userId);
    const env = { ...process.env, ...piEnv(home), PATH: withAutomation(await toolPath(personGookoDir(home, userId))) };
    return await probeMcpServers(home, env);
  };
  const name = () => {
    const value = typeof input.name === "string" ? input.name.trim() : "";
    if (!value) throw new Error("name is required");
    return value;
  };

  switch (method) {
    case "list_mcp_servers": {
      const servers = listed().map(describeForAgent);
      if (input.probe !== true) return { servers };
      const probed = await probe();
      const live = new Map(probed.servers.map((s) => [s.name, s]));
      ctx.mcp.signInAsked(
        row.id,
        probed.servers.filter((s) => s.enabled && s.state === "needs-auth").map((s) => s.name),
      );
      return {
        servers: servers.map((server) => {
          const found = live.get(String(server.name));
          return found ? { ...server, state: found.state, tools: found.tools.length, ...(found.error ? { error: found.error } : {}) } : server;
        }),
        ...(probed.errors.length ? { errors: probed.errors } : {}),
      };
    }
    case "save_mcp_server": {
      const serverName = name();
      const existing = readRawMcpFile(own).mcpServers?.[serverName];
      // A saved secret goes into a server only once the person allowed it in this conversation (request_secret).
      const allowed = new Set(ctx.secrets.listSnapshot({ conversationId: row.id }).authorizedForConversation ?? []);
      const usable = (secret: string) => allowed.has(secret) && ctx.secrets.hasPermanent(secret);
      const saved = saveMcpServer(own, agentMcpInput(input, existing, userId, usable));
      // Which conversations may use it, beside Gooko and assistants: coding sessions and routines, when asked.
      if (typeof input.in_sessions === "boolean" || typeof input.in_routines === "boolean") {
        const current = scopes()[saved.name] ?? DEFAULT_MCP_SCOPE;
        const next: McpRoleScope = {
          main: current.main,
          session: typeof input.in_sessions === "boolean" ? input.in_sessions : current.session,
          run: typeof input.in_routines === "boolean" ? input.in_routines : current.run,
        };
        savePersonSettings(ctx.home, userId, { mcpScopes: { ...scopes(), [saved.name]: next } });
      }
      writeEffectiveMcp(ctx.home, userId);
      const server = listed().find((s) => s.name === saved.name);
      // Most OAuth servers refuse to connect without a sign-in, so their tools never show and no call is refused:
      // ask once now (Pi's `needs-auth`) rather than leave the person without a card.
      let needsSignIn = server ? awaitsSignIn(server) : false;
      if (!needsSignIn && server && maySignIn(server)) {
        const hasCustomHeaders = Boolean(server.headers && Object.keys(server.headers).length > 0);
        if (server.transport === "http" && server.url && !hasCustomHeaders) {
          const home = personHome(ctx.home, userId);
          const fast = await probeSingleHttpNeedsAuth(server.url, { ...process.env, ...piEnv(home) });
          needsSignIn =
            fast ??
            (await probe()
              .then((p) => p.servers.some((s) => s.name === server.name && s.state === "needs-auth"))
              .catch(() => false));
        } else {
          needsSignIn = await probe()
            .then((p) => p.servers.some((s) => s.name === server.name && s.state === "needs-auth"))
            .catch(() => false);
        }
      }
      const resume = input.resume === true;
      ctx.mcp.renew([userId]);
      ctx.mcp.saved(row.id, saved.name, { resume, needsSignIn });
      return {
        saved: { ...(server ? describeForAgent(server) : { name: saved.name }), ...(needsSignIn ? { needs_sign_in: true } : {}) },
        note: needsSignIn
          ? `${TAKES_EFFECT} It also needs your person's sign-in: a card to sign in is above their composer${resume ? "; you are woken once they have signed in" : ""}. Tell them in one sentence.`
          : `${TAKES_EFFECT}${resume ? " You are woken in the new conversation process to go on." : ""} If the server turns out to need a sign-in, a card for it appears when a call is refused.`,
      };
    }
    default:
      throw new Error(`unknown MCP method ${method}`);
  }
}
