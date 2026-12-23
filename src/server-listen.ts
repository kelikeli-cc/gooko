// Where the client API listens (src/server.ts), and moving it without dropping a connection: each address gets its own
// HTTPS listener with the same request and upgrade handling, and one that stops accepting keeps what it already holds.
// Listening on one address of the machine keeps loopback beside it: the updater, the CLI and the host's own app reach
// the server there.
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server as HttpsServer } from "node:https";
import type { Duplex } from "node:stream";
import { isAnyBind, isLoopbackBind } from "./pairing.ts";
import { LOOPBACK_BIND } from "./settings.ts";
import type { TlsIdentity } from "./tls.ts";

/**
 * How long one request may take to arrive whole. Node cuts it off after 5 minutes, which the largest attachment
 * (`MAX_UPLOAD_BYTES`) needs a 14 Mbit/s uplink for. One that stalls ends sooner (`UPLOAD_IDLE_TIMEOUT_MS`).
 */
const REQUEST_TIMEOUT_MS = 60 * 60_000;

export interface Listeners {
  /** The address listened on now. */
  address(): string;
  /** Listens on `address` instead (nothing when it already does). Rejects, still on the old address, when it can't. */
  switchTo(address: string): Promise<void>;
  /** Stops every listener, also the ones still holding connections, once they are closed. */
  close(): Promise<void>;
}

/** Every socket a listen address needs. */
const socketsFor = (address: string) => (isAnyBind(address) || isLoopbackBind(address) ? [address] : [LOOPBACK_BIND, address]);
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code;

/**
 * Starts listening on `first`; rejects when it can't. One address the machine does not have yet (a mesh VPN that comes
 * up after the server at boot) is no failure: the server listens on loopback and takes the address once it is there.
 */
export async function startListeners(options: {
  readonly tls: TlsIdentity;
  readonly port: number;
  readonly first: string;
  readonly onRequest: (request: IncomingMessage, response: ServerResponse) => void;
  readonly onUpgrade: (request: IncomingMessage, socket: Duplex, head: Buffer) => void;
  /** How often a missing first address is tried again. */
  readonly retryMs?: number;
  /** For tests: the address a listener really binds. */
  readonly bindTo?: (address: string) => string;
}): Promise<Listeners> {
  const listenOn = (address: string) =>
    new Promise<HttpsServer>((resolve, reject) => {
      const server = createServer(
        { key: options.tls.key, cert: options.tls.cert, minVersion: "TLSv1.3", requestTimeout: REQUEST_TIMEOUT_MS },
        options.onRequest,
      );
      server.on("upgrade", options.onUpgrade);
      server.once("error", reject);
      server.listen(options.port, options.bindTo?.(address) ?? address, () => {
        server.off("error", reject);
        server.on("error", (error) => console.error(`${new Date().toISOString()} listener ${address}:`, error));
        resolve(server);
      });
    });
  /** Listeners that stopped accepting and still hold connections (HTTP requests finishing; WebSockets until they close). */
  const retired = new Set<HttpsServer>();
  const retire = (server: HttpsServer) => {
    retired.add(server);
    server.close(() => retired.delete(server));
  };
  const log = (text: string, ...rest: unknown[]) => console.error(`${new Date().toISOString()} ${text}`, ...rest);
  /** What accepts connections now, by address; empty only when a switch could neither listen anew nor go back. */
  const open = new Map<string, HttpsServer>();
  let current = options.first;

  /**
   * Accepts connections on these addresses and no other. The others stop first: Linux (and macOS between some
   * addresses) takes one listening socket per port. What they already hold goes on.
   */
  const listenAt = async (addresses: readonly string[]) => {
    for (const [at, server] of open) {
      if (addresses.includes(at)) continue;
      open.delete(at);
      retire(server);
    }
    await new Promise((resolve) => setImmediate(resolve));
    for (const at of addresses) if (!open.has(at)) open.set(at, await listenOn(at));
  };

  const move = async (address: string) => {
    if (address === current && open.size > 0) return;
    const before = [...open.keys()];
    try {
      await listenAt(socketsFor(address));
    } catch (error) {
      await listenAt(before).catch((restore: unknown) => log(`not listening: ${address} failed and ${before.join(", ")} could not be taken back:`, restore));
      throw error;
    }
    current = address;
    console.log(`${new Date().toISOString()} now listening on ${address}:${options.port}`);
  };

  let retry: NodeJS.Timeout | undefined;
  let moving: Promise<unknown> = Promise.resolve();
  /** One move at a time; one that worked ends the wait for the first address. */
  const switchTo = (address: string) => {
    const run = moving.then(async () => {
      await move(address);
      clearInterval(retry);
    });
    moving = run.catch(() => undefined);
    return run;
  };

  for (const at of socketsFor(options.first)) {
    try {
      open.set(at, await listenOn(at));
    } catch (error) {
      if (errorCode(error) !== "EADDRNOTAVAIL" || !open.has(LOOPBACK_BIND)) {
        for (const server of open.values()) server.close();
        throw error;
      }
      current = LOOPBACK_BIND;
      log(`${at} is not an address of this machine yet: listening on ${LOOPBACK_BIND} until it is`);
      retry = setInterval(() => void switchTo(at).catch(() => undefined), options.retryMs ?? 10_000);
      retry.unref();
    }
  }

  return {
    address: () => current,
    switchTo,
    close: () =>
      new Promise<void>((done) => {
        clearInterval(retry);
        const servers = [...retired, ...open.values()];
        let left = servers.length;
        if (left === 0) done();
        for (const server of servers) {
          server.close(() => {
            left -= 1;
            if (left === 0) done();
          });
          server.closeAllConnections();
        }
      }),
  };
}
