// An MCP server over HTTP (Streamable HTTP, answering as JSON or as an event stream) with the tools of lab-mcp-odd.ts,
// and with the authorization server it may ask people to sign in at: the same listener, told apart by path. A sign-in
// gives one code, a code or a refresh token gives one access token, and `expire` ends every access token at once.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { answer } from "./lab-mcp-odd.ts";

export interface LabMcpHttpOptions {
  readonly name: string;
  /** Answers as an event stream instead of JSON. */
  readonly sse?: boolean;
  /** Where clients think it is: its own origin, its authorization server's, and the page people sign in at. It asks for one. */
  readonly signIn?: { readonly origin: string; readonly issuer: string; readonly page?: string };
  /** Asks for this `Authorization` header (a key of the person's own). */
  readonly key?: string;
}

export class LabMcpHttp {
  /** What it was asked, each once, in order: `initialize`, `tools/call echo`, `token refresh_token`. */
  readonly asked: string[] = [];
  /** Refuses every refresh token from now on: only a new sign-in helps. */
  revoked = false;
  #options: LabMcpHttpOptions;
  readonly #server: Server;
  readonly #access = new Set<string>();
  #issued = 0;

  constructor(options: LabMcpHttpOptions) {
    this.#options = options;
    this.#server = createServer((req, res) => void this.#handle(req, res).catch(() => res.destroy()));
  }

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.#server.listen(0, "127.0.0.1", resolve));
    return this;
  }

  get port(): number {
    return (this.#server.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  /** Asks for a sign-in at its own address, on a page that is never opened: a computer's own server may do without TLS. */
  askForSignIn(): this {
    this.#options = { ...this.#options, signIn: { origin: this.origin, issuer: this.origin, page: "https://auth.lab.example.com/authorize" } };
    return this;
  }

  get origin(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  expire(): void {
    this.#access.clear();
  }

  #note(what: string): void {
    if (!this.asked.includes(what)) this.asked.push(what);
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString("utf8");
    const path = (req.url ?? "").split("?", 1)[0]!;
    const json = (status: number, value: unknown, headers: Record<string, string> = {}) =>
      res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(value));
    const { signIn, key, sse, name } = this.#options;
    if (signIn && path.startsWith("/.well-known/oauth-protected-resource"))
      return void json(200, { resource: `${signIn.origin}/mcp`, authorization_servers: [signIn.issuer] });
    if (signIn && path === "/.well-known/oauth-authorization-server")
      return void json(200, {
        issuer: signIn.issuer,
        authorization_endpoint: signIn.page ?? `${signIn.issuer}/authorize`,
        token_endpoint: `${signIn.issuer}/token`,
        registration_endpoint: `${signIn.issuer}/register`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
      });
    if (signIn && path === "/register") {
      this.#note("register");
      return void json(201, { ...(JSON.parse(body) as object), client_id: "lab-client" });
    }
    if (signIn && path === "/token") {
      const grant = new URLSearchParams(body).get("grant_type") ?? "";
      this.#note(`token ${grant}`);
      if (this.revoked && grant === "refresh_token") return void json(400, { error: "invalid_grant" });
      this.#issued += 1;
      const access = ["lab", "access", this.#issued].join("-");
      this.#access.add(access);
      return void json(200, { access_token: access, token_type: "Bearer", refresh_token: ["lab", "refresh", this.#issued].join("-"), expires_in: 3600 });
    }
    if (path !== "/mcp") return void res.writeHead(404).end();
    const given = req.headers.authorization ?? "";
    if (key ? given !== key : signIn && !this.#access.has(given.replace(/^Bearer /, ""))) {
      const where = signIn ? `Bearer resource_metadata="${signIn.origin}/.well-known/oauth-protected-resource/mcp"` : "Bearer";
      return void json(401, { error: "unauthorized" }, { "www-authenticate": where });
    }
    if (req.method !== "POST") {
      // The stream a server may talk on by itself: kept open and silent, as most do; a DELETE ends the session.
      if (req.method === "GET") res.writeHead(200, { "content-type": "text/event-stream" }).flushHeaders();
      else res.writeHead(200).end();
      return;
    }
    const message = JSON.parse(body) as { method?: string; params?: { name?: string } };
    this.#note(message.method === "tools/call" ? `tools/call ${message.params?.name}` : (message.method ?? "response"));
    const out = answer(message, name);
    if (!out) return void res.writeHead(202).end();
    const session = { "mcp-session-id": "lab-session" };
    if (!sse) return void json(200, out, session);
    res.writeHead(200, { "content-type": "text/event-stream", ...session });
    res.end(`event: message\ndata: ${JSON.stringify(out)}\n\n`);
  }
}
