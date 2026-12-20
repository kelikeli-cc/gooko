// The host's MCP connection to `cua-driver mcp`: one long-lived child, its tool list, calls with a timeout, a clean
// close. The protocol is Pi's own MCP client (`@earendil-works/pi-mcp`, what Pi connects its MCP servers with): version
// negotiation, framing, timeouts, and ending the driver's whole process group.
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { promisify } from "node:util";
import { McpClient, StdioTransport } from "@earendil-works/pi-mcp";

const execFileAsync = promisify(execFile);
const MCP_REQUEST_TIMEOUT_MS = 30_000;

/** The full tool list. From 0.77 a bare `mcp` serves four packed tools instead; 0.73 rejects the flag (exit 64). */
const LEGACY_ARGS: readonly string[] = ["mcp", "--legacy-mcp"];
const PLAIN_ARGS: readonly string[] = ["mcp"];

/** Per binary and its modification time: an update of the driver asks again. */
const argsCache = new Map<string, readonly string[]>();

/**
 * How to start this driver's MCP server, as the driver itself says (`cua-driver manifest`, `mcp_invocation.args`):
 * only the two forms Gooko knows, else the plain one.
 */
export async function driverMcpArgs(bin: string): Promise<readonly string[]> {
  let key: string;
  try {
    key = `${bin}\0${statSync(bin).mtimeMs}`;
  } catch {
    return PLAIN_ARGS;
  }
  const cached = argsCache.get(key);
  if (cached) return cached;
  let args = PLAIN_ARGS;
  try {
    const { stdout } = await execFileAsync(bin, ["manifest"], { timeout: 10_000, maxBuffer: 8 * 1024 * 1024 });
    const stated = (JSON.parse(stdout) as { mcp_invocation?: { args?: unknown } }).mcp_invocation?.args;
    const same = (known: readonly string[]) => Array.isArray(stated) && stated.length === known.length && known.every((arg, i) => stated[i] === arg);
    if (same(LEGACY_ARGS)) args = LEGACY_ARGS;
  } catch {
    // An older driver without `manifest`, or one that failed: the plain form, which every version takes.
  }
  argsCache.set(key, args);
  return args;
}

export interface McpToolSchema {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: unknown;
}

export interface McpCallContent {
  readonly type: string;
  readonly text?: string;
  readonly data?: string;
  readonly mimeType?: string;
}

export interface McpCallResponse {
  readonly content?: readonly McpCallContent[];
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
}

/** `cua-driver mcp`, connected on first use and again after it exits. */
export class StdioMcpClient {
  readonly #bin: string;
  #client: McpClient | undefined;
  #ready: Promise<void> | undefined;
  #tools: McpToolSchema[] = [];

  constructor(bin: string) {
    this.#bin = bin;
  }

  get connected(): boolean {
    return this.#client?.connectionState === "connected";
  }

  async ensureConnected(): Promise<void> {
    if (!this.#ready) {
      const ready = this.#start();
      this.#ready = ready;
      ready.catch(() => {
        if (this.#ready === ready) this.#ready = undefined;
      });
    }
    await this.#ready;
  }

  async #start(): Promise<void> {
    const args = await driverMcpArgs(this.#bin);
    await this.#connect(args);
    // A driver serving only its packed tools (`computer`, `browser`, …) when its manifest said otherwise: once more
    // with the full list, the tools Gooko calls by name.
    const names = new Set(this.#tools.map((t) => t.name));
    if (args !== LEGACY_ARGS && !names.has("get_window_state") && names.has("computer")) {
      await this.#closeClient();
      await this.#connect(LEGACY_ARGS);
    }
  }

  async #connect(args: readonly string[]): Promise<void> {
    const client = new McpClient({ name: "gooko", version: "0.1.0", requestTimeoutMs: MCP_REQUEST_TIMEOUT_MS });
    const transport = new StdioTransport({ command: this.#bin, args: [...args] });
    this.#client = client;
    // The driver exited or the connection closed: the next call starts it again.
    client.onClose(() => {
      if (this.#client !== client) return;
      this.#client = undefined;
      this.#ready = undefined;
    });
    try {
      await client.connect(transport);
      this.#tools = (await client.listTools()) as McpToolSchema[];
    } catch (error) {
      if (this.#client === client) this.#client = undefined;
      await client.close().catch(() => undefined);
      const stderr = transport.stderr.trim().slice(0, 400);
      throw new Error(`cua-driver ${args.join(" ")} failed to start: ${error instanceof Error ? error.message : String(error)}${stderr ? `: ${stderr}` : ""}`);
    }
  }

  async #closeClient(): Promise<void> {
    const client = this.#client;
    this.#client = undefined;
    await client?.close().catch(() => undefined);
  }

  async listTools(): Promise<readonly McpToolSchema[]> {
    await this.ensureConnected();
    return this.#tools;
  }

  /** `timeoutMs`: for a tool that waits longer than the usual 30 s on its own (a download). */
  async callTool(name: string, args: Record<string, unknown>, timeoutMs?: number): Promise<McpCallResponse> {
    await this.ensureConnected();
    const client = this.#client;
    if (!client) throw new Error("cua-driver mcp closed");
    return (await client.callTool(name, args, timeoutMs ? { timeoutMs } : undefined)) as McpCallResponse;
  }

  async close(): Promise<void> {
    const client = this.#client;
    this.#client = undefined;
    this.#ready = undefined;
    await client?.close();
  }
}
