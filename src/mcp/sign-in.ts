// Whether an MCP server wants a sign-in its person has not made: most say so only when asked, by refusing to connect.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { conversationEnv, type GookoHome } from "../home.ts";
import { personHome } from "../people.ts";
import type { McpServerConfig } from "../protocol.ts";
import { maySignIn } from "./agent.ts";
import { mcpEnv } from "./env.ts";
import { probeMcpServers } from "./runtime.ts";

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

/** Asks the server now, unless its person signed in to it or its config says who they are. */
export async function asksForSignIn(home: GookoHome, userId: string, server: McpServerConfig): Promise<boolean> {
  if (!maySignIn(server)) return false;
  const own = personHome(home, userId);
  const hasCustomHeaders = Object.keys(server.headers ?? {}).length > 0;
  const fast = server.url && !hasCustomHeaders ? await probeSingleHttpNeedsAuth(server.url, conversationEnv(own)) : undefined;
  if (fast !== undefined) return fast;
  return probeMcpServers(own, await mcpEnv(home, userId))
    .then(({ servers }) => servers.some(({ name, state }) => name === server.name && state === "needs-auth"))
    .catch(() => false);
}
