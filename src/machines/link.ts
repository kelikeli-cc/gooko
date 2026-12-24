// The connection a person's own computer keeps to the server so that their agents can work on it. The desktop app there
// opens it (apps/desktop/electron/machine-access.ts), pinned and with the device's token like the app's own, and only
// while its switch is on: the server cannot reach a computer whose app did not come to it. It carries pi-env: the app
// starts the daemon when it is asked to and passes its bytes, both ways, as binary messages.
import type { Transport, TransportEvents } from "@earendil-works/pi-env";
import type { WebSocket } from "ws";

/** Said as text by the server. `serve`: start a daemon with this token; `end`: stop the one that runs. */
export type ToMachine = { readonly t: "serve"; readonly token: string } | { readonly t: "end" };
/** Said as text by the app: the daemon of that token is gone. */
export type FromMachine = { readonly t: "ended"; readonly token: string; readonly reason: string };

/** A frame of pi-env may be as large as the largest message a socket takes, so its bytes go in pieces. */
const PIECE_BYTES = 2 ** 20;

export function* pieces(bytes: Uint8Array): Generator<Uint8Array> {
  for (let at = 0; at < bytes.length; at += PIECE_BYTES) yield bytes.subarray(at, at + PIECE_BYTES);
}

/** The server's end: a byte stream to a daemon on that computer, one at a time. */
export class MachineLink {
  readonly #socket: WebSocket;
  #daemon: { readonly token: string; readonly events: TransportEvents } | undefined;

  constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.on("message", (data: Buffer, isBinary) => {
      if (isBinary) return this.#daemon?.events.data(data);
      const said = parse(data);
      if (said?.t === "ended" && said.token === this.#daemon?.token) this.#end(said.reason);
    });
    socket.on("close", () => this.#end("it went offline"));
  }

  get open(): boolean {
    return this.#socket.readyState === this.#socket.OPEN;
  }

  /** What is under way ends now, not when the other side has answered: it may be gone. */
  close(code: number, reason: string): void {
    this.#end(reason);
    this.#socket.close(code, reason);
  }

  /** `transport` of a pi-env `Connection`. */
  serve(token: string, events: TransportEvents): Transport {
    if (!this.open) throw new Error("it is offline");
    this.#daemon = { token, events };
    this.#say({ t: "serve", token });
    return {
      write: (data) => {
        if (this.#daemon?.token === token && this.open) for (const piece of pieces(data)) this.#socket.send(piece, { compress: false });
      },
      close: () => {
        if (this.#daemon?.token !== token) return;
        this.#daemon = undefined;
        this.#say({ t: "end" });
      },
    };
  }

  #end(reason: string): void {
    const daemon = this.#daemon;
    this.#daemon = undefined;
    daemon?.events.end(reason);
  }

  #say(message: ToMachine): void {
    if (this.open) this.#socket.send(JSON.stringify(message));
  }
}

function parse(data: Buffer): FromMachine | undefined {
  try {
    const value = JSON.parse(data.toString()) as Partial<FromMachine> | null;
    return value?.t === "ended" && typeof value.token === "string" ? { t: "ended", token: value.token, reason: String(value.reason).slice(0, 500) } : undefined;
  } catch {
    return undefined;
  }
}
