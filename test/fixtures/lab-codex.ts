// A stand-in for the ChatGPT backend that Codex models talk to: a WebSocket (`/codex/responses`), and the same answers
// as an event stream for a client that falls back to a plain request. It says one line and counts who came which way.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";

/** A token as ChatGPT gives them, of an account that does not exist: three parts, the middle one names the account. */
export const labCodexToken = () => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return [part({ alg: "none" }), part({ "https://api.openai.com/auth": { chatgpt_account_id: "lab-account" } }), "lab"].join(".");
};

export class LabCodex {
  /** Turns away the WebSocket's opening request. */
  refuseSockets = false;
  sockets = 0;
  streams = 0;
  readonly #server: Server;
  readonly #sockets = new WebSocketServer({ noServer: true });
  #answers = 0;

  constructor() {
    this.#server = createServer((req, res) => {
      req.resume().on("end", () => {
        this.streams += 1;
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (const event of this.#answer("as a stream")) res.write(`data: ${JSON.stringify(event)}\n\n`);
        res.end();
      });
    });
    this.#server.on("upgrade", (req, socket, head) => {
      socket.on("error", () => socket.destroy());
      if (this.refuseSockets) {
        socket.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        return;
      }
      this.#sockets.handleUpgrade(req, socket, head, (client) => {
        this.sockets += 1;
        client.on("message", () => {
          for (const event of this.#answer("over a WebSocket")) client.send(JSON.stringify(event));
        });
      });
    });
  }

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.#server.listen(0, "127.0.0.1", resolve));
    return this;
  }

  get port(): number {
    return (this.#server.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    for (const client of this.#sockets.clients) client.terminate();
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  #answer(how: string): unknown[] {
    this.#answers += 1;
    const id = `resp_lab_${this.#answers}`;
    const text = `Answered ${how}.`;
    const item = { type: "message", id: `msg_lab_${this.#answers}`, role: "assistant" };
    const usage = { input_tokens: 10, output_tokens: 5, total_tokens: 15, input_tokens_details: { cached_tokens: 0 } };
    return [
      { type: "response.created", response: { id, status: "in_progress" } },
      { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
      { type: "response.content_part.added", output_index: 0, content_index: 0, item_id: item.id, part: { type: "output_text", text: "", annotations: [] } },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, item_id: item.id, delta: text },
      { type: "response.output_item.done", output_index: 0, item: { ...item, status: "completed", content: [{ type: "output_text", text, annotations: [] }] } },
      { type: "response.completed", response: { id, status: "completed", usage } },
    ];
  }
}
