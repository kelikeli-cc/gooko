// Where the client API listens (src/server.ts), and moving it without dropping a connection: each address gets its own
// HTTPS listener with the same request and upgrade handling, and one that stops accepting keeps what it already holds.
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server as HttpsServer } from "node:https";
import type { Duplex } from "node:stream";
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

/** Starts listening on `first`; rejects when it can't. */
export async function startListeners(options: {
  readonly tls: TlsIdentity;
  readonly port: number;
  readonly first: string;
  readonly onRequest: (request: IncomingMessage, response: ServerResponse) => void;
  readonly onUpgrade: (request: IncomingMessage, socket: Duplex, head: Buffer) => void;
}): Promise<Listeners> {
  const listenOn = (address: string) =>
    new Promise<HttpsServer>((resolve, reject) => {
      const server = createServer(
        { key: options.tls.key, cert: options.tls.cert, minVersion: "TLSv1.3", requestTimeout: REQUEST_TIMEOUT_MS },
        options.onRequest,
      );
      server.on("upgrade", options.onUpgrade);
      server.once("error", reject);
      server.listen(options.port, address, () => {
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
  // `server` is missing only when a switch could neither listen anew nor take the old address back.
  let listening: { server?: HttpsServer; address: string } = { server: await listenOn(options.first), address: options.first };

  const switchTo = async (address: string) => {
    const was = listening;
    if (was.server && was.address === address) return;
    let next: HttpsServer;
    try {
      next = await listenOn(address);
    } catch (error) {
      // Linux (and macOS between some addresses) takes one listening socket per port: stop accepting, then try again.
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || !was.server) throw error;
      retire(was.server);
      listening = { address: was.address };
      await new Promise((resolve) => setImmediate(resolve));
      try {
        next = await listenOn(address);
      } catch (again) {
        try {
          listening = { server: await listenOn(was.address), address: was.address };
        } catch (restore) {
          console.error(`${new Date().toISOString()} not listening: ${address} failed and ${was.address} could not be taken back:`, restore);
        }
        throw again;
      }
    }
    if (was.server && !retired.has(was.server)) retire(was.server);
    listening = { server: next, address };
    console.log(`${new Date().toISOString()} now listening on ${address}:${options.port}`);
  };

  return {
    address: () => listening.address,
    switchTo,
    close: () =>
      new Promise<void>((done) => {
        const servers = [...retired, ...(listening.server ? [listening.server] : [])];
        let open = servers.length;
        if (open === 0) done();
        for (const server of servers) {
          server.close(() => {
            open -= 1;
            if (open === 0) done();
          });
          server.closeAllConnections();
        }
      }),
  };
}
