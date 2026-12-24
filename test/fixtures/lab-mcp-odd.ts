// MCP tools that do more than answer: fail, send an image or structured content, show their environment, end their own
// server. `answer` is the whole server, for a stdio one (this file run by itself) and one over HTTP (lab-mcp-http.ts).
// A stdio one waits `LAB_MCP_DELAY_MS` before it speaks; while the file `LAB_MCP_BLOCKED` is there it ends then instead.
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const DESCRIPTIONS: Record<string, string> = {
  echo: "Says the query back.",
  fails: "Answers with an error.",
  refuses: "Is refused by the protocol.",
  image: "Sends one pixel.",
  structured: "Sends structured content.",
  proxy_env: "Shows which proxy variables the server has.",
  crash: "Ends the server before it answers.",
};

interface Message {
  readonly id?: number | string;
  readonly method?: string;
  readonly params?: { readonly name?: string; readonly protocolVersion?: string; readonly arguments?: { readonly query?: string } };
}

/** The server's answer to one JSON-RPC message; undefined for a notification. */
export function answer(message: Message, name = "labodd"): object | undefined {
  const { id, method, params } = message;
  if (id === undefined) return undefined;
  const ok = (result: object) => ({ jsonrpc: "2.0", id, result });
  const text = (words: string, more: object = {}) => ok({ content: [{ type: "text", text: words }], ...more });
  if (method === "initialize")
    return ok({ protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name, version: "1" } });
  if (method === "tools/list")
    return ok({
      tools: Object.entries(DESCRIPTIONS).map(([tool, description]) => ({
        name: tool,
        description: `LAB-ODD ${tool}: ${description}`,
        inputSchema: { type: "object", properties: { query: { type: "string" } } },
      })),
    });
  if (method !== "tools/call") return ok({});
  switch (params?.name) {
    case "echo":
      return text(`echo ${name}: ${params?.arguments?.query ?? ""}`);
    case "fails":
      return text("the lab's tool could not do it", { isError: true });
    case "refuses":
      return { jsonrpc: "2.0", id, error: { code: -32602, message: "the lab refuses these arguments" } };
    case "image":
      return ok({
        content: [
          { type: "text", text: "a pixel" },
          { type: "image", data: PIXEL, mimeType: "image/png" },
        ],
      });
    case "structured":
      return text("two trains", { structuredContent: { trains: [{ to: "Lisbon", minutes: 12 }], late: false } });
    case "proxy_env":
      return text(
        Object.keys(process.env)
          .filter((key) => /^(https?|no|all)_proxy$/i.test(key))
          .sort()
          .map((key) => `${key}=${process.env[key]}`)
          .join("\n") || "no proxy variables",
      );
    case "crash":
      return process.exit(1);
    default:
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `no tool ${params?.name}` } };
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  setTimeout(
    () => {
      if (process.env.LAB_MCP_BLOCKED && existsSync(process.env.LAB_MCP_BLOCKED)) {
        process.stderr.write("the lab's server cannot start: it is blocked\n");
        process.exit(1);
      }
      createInterface({ input: process.stdin }).on("line", (line) => {
        const out = answer(JSON.parse(line) as Message, process.env.LAB_MCP_NAME);
        if (out) process.stdout.write(`${JSON.stringify(out)}\n`);
      });
    },
    Number(process.env.LAB_MCP_DELAY_MS ?? 0),
  );
}
