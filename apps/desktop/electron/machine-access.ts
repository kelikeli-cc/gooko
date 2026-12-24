// Lets the agents of this app's person work on this computer (src/machines): while the switch is on, the app keeps a
// second connection to the server, pinned and with this device's token like the first, and runs pi-env's daemon behind
// it when the server asks. The switch is this computer's alone: nothing the server or an agent says turns it on, it
// holds for one pairing, and turning it off ends the connection and what runs.
import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type WebSocket from "ws";
import { loginShellPath } from "../../../src/login-path.ts";
import { type FromMachine, pieces, type ToMachine } from "../../../src/machines/link.ts";
import { handleIpc, type IpcRegistrar, type Trusted } from "./ipc-main.ts";
import { bundledServerTree } from "./server-install.ts";
import { openAny } from "./transport.ts";
import type { WindowState } from "./window-state.ts";

/** The pairing in use: where the server may be, and what proves who this is. */
interface PairedWith {
  readonly deviceId: string;
  readonly fp: string;
  readonly token: string;
  readonly urls: () => readonly string[];
}

interface MachineAccessOptions {
  readonly ipcMain: IpcRegistrar;
  readonly trusted: Trusted;
  /** Where pi-env's program for this computer is. */
  readonly daemon: () => string;
  /** Whether the server runs on this very computer: its agents are here already. */
  readonly isHere: () => boolean;
  /** This computer's choice, as it is kept. */
  readonly saved: () => WindowState["machine"];
  readonly save: (choice: WindowState["machine"]) => void;
  /** The environment its commands get; the login shell's PATH beside this process's own when not given. */
  readonly env?: () => Promise<NodeJS.ProcessEnv>;
}

const RETRY_MS = [1_000, 5_000, 15_000, 60_000];
/** The server pings every 25 s. */
const QUIET_MS = 60_000;
/** How long a connection in doubt has to answer a ping. */
const ANSWER_MS = 5_000;
/** Closed by the server for good: not a device of its any more, or a server from before this. */
const REFUSED = new Set([4400, 4401, 4403]);
/** How much may wait to be sent before the daemon is held back. */
const HIGH_WATER = 8 * 2 ** 20;

/** Asked once: it starts the person's whole shell, and a daemon starts again after every pause. */
let shellPath: Promise<string> | undefined;
const shellEnv = async () => {
  shellPath ??= loginShellPath(process.env.PATH ?? "");
  return { ...process.env, PATH: await shellPath };
};

export function createMachineAccess(options: MachineAccessOptions) {
  const { daemon, isHere, saved, save, env = shellEnv } = options;
  let pairing: PairedWith | undefined;
  let socket: WebSocket | undefined;
  /** Stops what runs here for `socket`. */
  let stopDaemon: (() => void) | undefined;
  let retry: NodeJS.Timeout | undefined;
  let tries = 0;
  /** Counts up whenever what is under way is no longer wanted. */
  let current = 0;

  const available = () => process.platform !== "win32" && pairing !== undefined && !isHere() && fs.existsSync(daemon());
  const choice = () => {
    const kept = saved();
    return kept && kept.deviceId === pairing?.deviceId ? kept : undefined;
  };

  function hangUp(): void {
    current += 1;
    clearTimeout(retry);
    // At once: the close takes as long as the server's answer to it.
    stopDaemon?.();
    stopDaemon = undefined;
    socket?.close(1000);
    socket = undefined;
  }

  /** Tells the server how the switch stands, and stays on the line while it is on. */
  async function connect(): Promise<void> {
    hangUp();
    const mine = current;
    const [to, kept] = [pairing, choice()];
    if (!to || !kept || (kept.on && !available())) return;
    const again = () => {
      if (mine !== current) return;
      retry = setTimeout(() => void connect(), RETRY_MS[Math.min(tries, RETRY_MS.length - 1)]).unref();
      tries += 1;
    };
    const opened = await openAny(to.urls(), to.fp).catch(() => undefined);
    if (mine !== current) return void opened?.socket.terminate();
    if (!opened) return again();
    const line = opened.socket;
    socket = line;
    const quiet = setTimeout(() => line.terminate(), QUIET_MS).unref();
    const heard = () => {
      tries = 0;
      quiet.refresh();
    };
    const stop = kept.on ? serveDaemon(line, daemon(), env) : undefined;
    stopDaemon = stop;
    line.on("ping", heard);
    line.on("message", heard);
    line.on("close", (code) => {
      clearTimeout(quiet);
      stop?.();
      if (mine !== current) return;
      socket = undefined;
      // It has noted that the switch is off: there is nothing left to say.
      if (!kept.on && code === 1000) save(undefined);
      else if (!REFUSED.has(code)) again();
    });
    line.send(JSON.stringify({ t: "machine", token: to.token, on: kept.on }));
  }

  /** Whether the switch is on; null where there is none: this computer cannot be worked on. */
  const state = (): boolean | null => (available() ? choice()?.on === true : null);

  const channels = handleIpc(options.ipcMain, {
    "gooko:machineAccess": async (event, on) => {
      if (!options.trusted(event)) throw new Error("untrusted sender");
      if (typeof on === "boolean" && pairing && state() === !on) {
        save({ deviceId: pairing.deviceId, on });
        tries = 0;
        void connect();
      }
      return state();
    },
  });

  return {
    channels,
    /** The app is paired with this server now, or (undefined) with none: a choice made for another pairing is dropped. */
    paired(next: PairedWith | undefined): void {
      hangUp();
      pairing = next;
      if (saved() && !choice()) save(undefined);
    },
    /** The app's own connection is up: so can this one be. */
    reachable(): void {
      const line = socket;
      // One that is closing already is connected again when it is closed.
      if (line && line.readyState !== line.OPEN) return void line.terminate();
      if (line) {
        // The app's own connection was made again: after sleep this one is likely dead too, and would not say so for a while.
        const late = setTimeout(() => line.terminate(), ANSWER_MS).unref();
        line.once("pong", () => clearTimeout(late));
        line.ping();
        return;
      }
      tries = 0;
      void connect();
    },
    stop: hangUp,
  };
}

/** Runs the daemon the server asks for on `socket`, one at a time; returns how to stop it for good. */
function serveDaemon(socket: WebSocket, daemon: string, env: () => Promise<NodeJS.ProcessEnv>): () => void {
  /** `early`: what the server sent before the daemon was there to hear it; it speaks first. */
  let running: { readonly token: string; readonly early: Buffer[]; child?: ChildProcess } | undefined;
  let over = false;

  const stop = () => {
    const child = running?.child;
    running = undefined;
    // The end of its input, or SIGTERM: either way it stops the commands it runs.
    child?.stdin?.end();
    child?.kill();
  };

  async function start(token: string): Promise<void> {
    stop();
    const mine: typeof running = { token, early: [] };
    running = mine;
    const environment = await env();
    if (running !== mine) return;
    const child = spawn(daemon, ["serve", "--token", token], { cwd: os.homedir(), env: environment, stdio: ["pipe", "pipe", "pipe"] });
    mine.child = child;
    child.stdin.on("error", () => undefined);
    for (const data of mine.early.splice(0)) child.stdin.write(data);
    let said = "";
    const ended = (reason: string) => {
      if (running !== mine) return;
      running = undefined;
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify({ t: "ended", token, reason } satisfies FromMachine));
    };
    child.stdout.on("data", (chunk: Buffer) => {
      if (running !== mine || socket.readyState !== socket.OPEN) return;
      for (const piece of pieces(chunk)) {
        socket.send(piece, { compress: false }, () => socket.bufferedAmount < HIGH_WATER / 2 && child.stdout.isPaused() && child.stdout.resume());
      }
      if (socket.bufferedAmount > HIGH_WATER) child.stdout.pause();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      said = (said + chunk.toString()).slice(-400);
    });
    child.on("error", (error) => ended(error.message));
    child.on("exit", (code, signal) => ended(`pi-env ended (${signal ?? code}) ${said}`.trim()));
  }

  socket.on("message", (data: Buffer, isBinary) => {
    if (over) return;
    if (isBinary) return void (running?.child ? running.child.stdin?.write(data) : running?.early.push(data));
    const message = parse(data);
    if (message?.t === "serve" && /^[0-9a-f]+$/.test(message.token)) void start(message.token);
    else if (message?.t === "end") stop();
  });
  return () => {
    over = true;
    stop();
  };
}

function parse(data: Buffer): ToMachine | undefined {
  try {
    return JSON.parse(data.toString()) as ToMachine;
  } catch {
    return undefined;
  }
}

/** Where pi-env is: in the server's copy inside the packaged app, or in the checkout's own packages. */
export function piEnvDaemon(app: { readonly isPackaged: boolean; getAppPath(): string }): string {
  const server = bundledServerTree(app) ?? path.join(app.getAppPath(), "..", "..");
  return path.join(server, "node_modules", "@earendil-works", "pi-env", "bin", `pi-env-${process.platform}-${process.arch}`, "pi-env");
}
