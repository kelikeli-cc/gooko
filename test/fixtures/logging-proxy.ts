// The network of the proxy tests: an HTTP proxy that writes down everything it is asked for and leads names that exist
// nowhere (`model.lab.example.com`) to servers on this computer, and beside it the way around it: a listener that a
// request reaches when it does not take the proxy. In the agent's process every name resolves to this computer
// (lab-dns.mjs), so such a request does arrive there and is counted, instead of failing for want of a name.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, request, type Server, type ServerResponse } from "node:http";
import { type AddressInfo, connect, createServer as createNetServer, type Server as NetServer, type Socket } from "node:net";
import { join } from "node:path";
import { createServer as createTlsServer } from "node:tls";
import { fileURLToPath } from "node:url";

/** Loaded by the agent's process and what it starts (`NODE_OPTIONS`): no name leads out of this computer. */
export const LAB_DNS = fileURLToPath(new URL("lab-dns.mjs", import.meta.url));

const listening = (server: Server | NetServer, port = 0) =>
  new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve((server.address() as AddressInfo).port);
    });
  });

/** Joins two sockets until either ends; neither's error is anybody else's. */
function join2(a: Socket, b: Socket): void {
  const end = () => {
    a.destroy();
    b.destroy();
  };
  for (const socket of [a, b]) socket.on("error", end).on("close", end);
  a.pipe(b).pipe(a);
}

export interface ProxyRequest {
  /** `CONNECT` for a tunnel, else the method of a request with a whole address in it. */
  readonly method: string;
  /** Without the port. */
  readonly host: string;
  readonly port: number;
  /** Whether it was let through to its host. */
  readonly forwarded: boolean;
}

/** `forward`; `hang`: takes the request and never answers; a status: answers with that instead. */
export type ProxyBehaviour = "forward" | "hang" | 407 | 502;

export class LoggingProxy {
  readonly seen: ProxyRequest[] = [];
  /** Where a host name leads: a port of this computer. Any other name is refused, and `strangers` has it. */
  hosts: Record<string, number> = {};
  behaviour: ProxyBehaviour = "forward";
  /** `user:password` a request has to come with. */
  credentials: string | undefined;
  readonly #server = createHttpServer();
  readonly #clients = new Set<Socket>();
  #port = 0;

  constructor() {
    this.#server.on("connection", (socket: Socket) => {
      this.#clients.add(socket);
      socket.on("close", () => this.#clients.delete(socket)).on("error", () => socket.destroy());
    });
    this.#server.on("connect", (req: IncomingMessage, socket: Socket, head: Buffer) => this.#tunnel(req, socket, head));
    this.#server.on("request", (req: IncomingMessage, res: ServerResponse) => this.#forward(req, res));
  }

  async start(): Promise<this> {
    this.#port = await listening(this.#server);
    return this;
  }

  get url(): string {
    return `http://127.0.0.1:${this.#port}`;
  }

  /** The address with a user and password in it, as `GOOKO_HTTP_PROXY` may hold one. */
  urlFor(credentials: string): string {
    return `http://${credentials}@127.0.0.1:${this.#port}`;
  }

  /** Nothing listens on the port any more, until `resume`. */
  async stop(): Promise<void> {
    const closed = new Promise<void>((resolve) => this.#server.close(() => resolve()));
    this.drop();
    await closed;
  }

  async resume(): Promise<void> {
    await listening(this.#server, this.#port);
  }

  /** Cuts every connection where it is: tunnels in use, and those that wait for an answer. */
  drop(): void {
    for (const socket of this.#clients) socket.destroy();
  }

  reset(): void {
    this.seen.length = 0;
    this.hosts = {};
    this.behaviour = "forward";
    this.credentials = undefined;
    this.drop();
  }

  /** What it was asked for, each once: `CONNECT model.lab.example.com`. How many tunnels there were is chance. */
  facts(): string[] {
    return [...new Set(this.seen.map(({ method, host }) => `${method} ${host}`))].sort();
  }

  count(host: string): number {
    return this.seen.filter((request) => request.host === host).length;
  }

  /** Hosts asked for that no scenario planned. */
  strangers(): string[] {
    return [...new Set(this.seen.filter(({ host }) => this.hosts[host] === undefined).map(({ host }) => host))].sort();
  }

  /** The status it refuses this request with; undefined: it goes through. */
  #refusal(req: IncomingMessage, host: string): number | undefined {
    if (typeof this.behaviour === "number") return this.behaviour;
    if (this.credentials && req.headers["proxy-authorization"] !== `Basic ${Buffer.from(this.credentials).toString("base64")}`) return 407;
    return this.hosts[host] === undefined ? 502 : undefined;
  }

  #log(method: string, host: string, port: number, refusal: number | undefined): void {
    this.seen.push({ method, host, port, forwarded: refusal === undefined && this.behaviour === "forward" });
  }

  #tunnel(req: IncomingMessage, socket: Socket, head: Buffer): void {
    const target = new URL(`http://${req.url}`);
    const refusal = this.#refusal(req, target.hostname);
    this.#log("CONNECT", target.hostname, Number(target.port || 80), refusal);
    if (this.behaviour === "hang") return;
    if (refusal !== undefined) {
      const ask = refusal === 407 ? 'Proxy-Authenticate: Basic realm="lab"\r\n' : "";
      socket.end(`HTTP/1.1 ${refusal} Lab proxy says no\r\n${ask}Content-Length: 0\r\nConnection: close\r\n\r\n`);
      return;
    }
    const upstream = connect(this.hosts[target.hostname]!, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      join2(socket, upstream);
    });
    upstream.on("error", () => socket.destroy());
  }

  #forward(req: IncomingMessage, res: ServerResponse): void {
    if (!URL.canParse(req.url ?? "")) {
      res.writeHead(400).end();
      return;
    }
    const target = new URL(req.url!);
    const refusal = this.#refusal(req, target.hostname);
    this.#log(req.method ?? "", target.hostname, Number(target.port || 80), refusal);
    if (this.behaviour === "hang") return;
    if (refusal !== undefined) {
      res.writeHead(refusal, refusal === 407 ? { "proxy-authenticate": 'Basic realm="lab"' } : {}).end();
      return;
    }
    const { "proxy-authorization": _auth, "proxy-connection": _connection, ...headers } = req.headers;
    const upstream = request(
      { host: "127.0.0.1", port: this.hosts[target.hostname], method: req.method, path: `${target.pathname}${target.search}`, headers },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  }
}

/** The way around the proxy: whoever connects to an invented name directly ends up here. */
export class DirectRoute {
  connections = 0;
  /** What the callers wanted, as far as the first line says (nothing readable from TLS). */
  readonly wanted: string[] = [];
  /** Where it leads, when a scenario is about going direct; without one nobody gets anywhere. */
  target: number | undefined;
  readonly #server = createNetServer((socket) => {
    this.connections += 1;
    socket.on("error", () => socket.destroy());
    socket.once("data", (first) => {
      this.wanted.push(
        first
          .toString("latin1")
          .split("\r\n", 1)[0]!
          .replace(/[^ -~]/g, "."),
      );
      if (this.target === undefined) {
        socket.destroy();
        return;
      }
      const upstream = connect(this.target, "127.0.0.1");
      upstream.write(first);
      join2(socket, upstream);
    });
  });
  port = 0;

  async start(): Promise<this> {
    this.port = await listening(this.#server);
    return this;
  }

  reset(): void {
    this.connections = 0;
    this.wanted.length = 0;
    this.target = undefined;
  }

  close(): void {
    this.#server.close();
  }
}

export interface LabTls {
  /** The certificate to trust, for `NODE_EXTRA_CA_CERTS`. */
  readonly ca: string;
  /** A listener that takes the TLS off and hands on to a plain server's port; its own port. */
  front(target: number): Promise<number>;
}

/** A certificate of the lab's own for these names, made in `dir`, and TLS in front of the lab's plain servers. */
export function labTls(dir: string, names: readonly string[]): LabTls {
  const at = mkdtempSync(join(dir, "tls-"));
  const [key, cert] = [join(at, "key.pem"), join(at, "cert.pem")];
  const san = `subjectAltName=${names.map((name) => `DNS:${name}`).join(",")}`;
  const made = ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2", "-subj", "/CN=Gooko lab"];
  execFileSync("openssl", [...made, "-addext", san, "-keyout", key, "-out", cert], { stdio: "ignore" });
  return {
    ca: cert,
    front: async (target) => {
      const server = createTlsServer({ key: readFileSync(key), cert: readFileSync(cert) }, (socket) => join2(socket, connect(target, "127.0.0.1")));
      server.on("tlsClientError", () => undefined);
      server.unref();
      return listening(server);
    },
  };
}
