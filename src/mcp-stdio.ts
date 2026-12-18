// The host's MCP connection to `cua-driver mcp`: one long-lived child, its tool list, calls with a timeout, a clean
// close. The protocol is Pi's own MCP client (`@earendil-works/pi-mcp`, what Pi connects its MCP servers with): version
// negotiation, framing, timeouts, and ending the driver's whole process group.
import { McpClient, StdioTransport } from "@earendil-works/pi-mcp";

const MCP_REQUEST_TIMEOUT_MS = 30_000;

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
    const client = new McpClient({ name: "gooko", version: "0.1.0", requestTimeoutMs: MCP_REQUEST_TIMEOUT_MS });
    const transport = new StdioTransport({ command: this.#bin, args: ["mcp"] });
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
      throw new Error(`cua-driver mcp failed to start: ${error instanceof Error ? error.message : String(error)}${stderr ? `: ${stderr}` : ""}`);
    }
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
