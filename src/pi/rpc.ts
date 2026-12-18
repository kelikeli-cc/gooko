// A Pi RPC child process. Same protocol and types as Pi's exported RpcClient, which Gooko cannot use as is: RpcClient
// always spawns `node <cli>` with three stdio pipes (no sandbox wrapper) and cannot answer extension_ui_request, the
// channel Gooko's bridge extension talks over (docs/pi-reuse.md).
import { type ChildProcess, spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type {
  JsonAgentSessionEvent,
  RpcCommand,
  RpcExtensionUIRequest,
  RpcExtensionUIResponse,
  RpcResponse,
  RpcSessionState,
} from "@earendil-works/pi-coding-agent";

/** Pi's RPC entry (`pi --mode rpc`) of the version this repository pins. */
export const PI_RPC_ENTRY = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent/rpc-entry"));
/** Pi's command line (the package's `bin.pi`, beside the RPC entry), run with this Node: no `node` on PATH needed. */
export const PI_CLI_ENTRY = join(dirname(PI_RPC_ENTRY), "cli.js");

export type DialogRequest = Extract<RpcExtensionUIRequest, { method: "select" | "confirm" | "input" | "editor" }>;
type DialogAnswer = Omit<RpcExtensionUIResponse, "type" | "id">;

interface ExtensionError {
  readonly type: "extension_error";
  readonly extensionPath: string;
  readonly event: string;
  readonly error: string;
}

export type PiEvent = JsonAgentSessionEvent | ExtensionError;

export interface PiProcessOptions {
  /** Pi CLI arguments after `--mode rpc` (session, extensions, prompts...). */
  readonly args: readonly string[];
  readonly cwd: string;
  /** The child's whole environment; nothing is inherited implicitly. */
  readonly env: Record<string, string>;
  /** Wraps the node command, e.g. in a sandbox: gets `["node", entry, ...args]` and the env, returns what to run. */
  readonly prepare?: (argv: string[], env: Record<string, string>) => Promise<{ argv: string[]; env: Record<string, string> }>;
  /** Answers a dialog an extension opened. Unanswered dialogs are cancelled. */
  readonly onDialog?: (request: DialogRequest) => Promise<DialogAnswer> | DialogAnswer;
  /** Fire-and-forget extension UI (notify, setStatus...). */
  readonly onUiEvent?: (request: RpcExtensionUIRequest) => void;
  /** Called once when the process ends or fails, for whatever reason. */
  readonly onExit?: (error: Error) => void;
}

type Pending = { resolve: (response: RpcResponse) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };
export type CommandBody = RpcCommand extends infer C ? (C extends RpcCommand ? Omit<C, "id"> : never) : never;

const DIALOGS = new Set(["select", "confirm", "input", "editor"]);

export class PiProcess {
  readonly #options: PiProcessOptions;
  #child: ChildProcess | undefined;
  #buffer = "";
  // A multi-byte character (Chinese text) can be split across pipe chunks: decode as a stream, never per chunk.
  readonly #decoder = new StringDecoder("utf8");
  #nextId = 0;
  #stderr = "";
  #exit: Error | undefined;
  readonly #pending = new Map<string, Pending>();
  readonly #listeners = new Set<(event: PiEvent) => void>();
  readonly #exitWaiters = new Set<(error: Error) => void>();
  /** When the compaction running now started (undefined: none). */
  #compactingSince: number | undefined;

  constructor(options: PiProcessOptions) {
    this.#options = options;
  }

  get pid(): number | undefined {
    return this.#child?.pid;
  }

  get running(): boolean {
    return this.#alive && !this.#exit;
  }

  get #alive(): boolean {
    return this.#child !== undefined && this.#child.exitCode === null && this.#child.signalCode === null;
  }

  /** The environment it was started with (before `prepare`): background commands of its conversation run with it. */
  get env(): Readonly<Record<string, string>> {
    return this.#options.env;
  }

  get stderr(): string {
    return this.#stderr;
  }

  async start(): Promise<RpcSessionState> {
    if (this.#child) throw new Error("Pi process already started");
    const base = { argv: [process.execPath, PI_RPC_ENTRY, ...this.#options.args], env: this.#options.env };
    const { argv, env } = this.#options.prepare ? await this.#options.prepare(base.argv, base.env) : base;
    const [command, ...args] = argv;
    // Detached: the child leads its own process group, so stop() can end everything it started.
    const child = spawn(command!, args, { cwd: this.#options.cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    this.#child = child;
    child.stderr!.on("data", (chunk: Buffer) => {
      this.#stderr = (this.#stderr + chunk.toString()).slice(-64_000);
    });
    child.stdout!.on("data", (chunk: Buffer) => this.#read(chunk));
    child.once("exit", (code, signal) => this.#fail(new Error(`Pi exited (code ${code}, signal ${signal}). ${this.#stderr.slice(-2000)}`)));
    child.once("error", (error) => this.#fail(error));
    child.stdin!.on("error", (error) => this.#fail(error));
    // get_state answers once Pi has loaded its session, extensions and models.
    return await this.call<RpcSessionState>({ type: "get_state" }, 60_000);
  }

  onEvent(listener: (event: PiEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async send(command: CommandBody, timeoutMs = 30_000): Promise<RpcResponse> {
    const child = this.#child;
    if (!child?.stdin || this.#exit || child.stdin.writableEnded || child.stdin.destroyed) {
      throw this.#exit ?? new Error("Pi process not started");
    }
    const id = `g${++this.#nextId}`;
    const response = await new Promise<RpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`Pi did not answer ${command.type} within ${timeoutMs} ms`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      try {
        child.stdin!.write(`${JSON.stringify({ ...command, id })}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
    if (!response.success) throw new Error(`${command.type}: ${response.error}`);
    return response;
  }

  /** Data of a successful response, typed by the command. */
  async call<T>(command: CommandBody, timeoutMs?: number): Promise<T> {
    const response = await this.send(command, timeoutMs);
    return (response as { data?: T }).data as T;
  }

  /**
   * A prompt, handed over again when a compaction Pi was asked for (`/compact`, an extension's `ctx.compact()`) ends: Pi
   * refuses prompts during one instead of queueing them, before taking anything. Undefined when `keepWaiting` turned
   * false (a Stop) meanwhile. `waitMs` counts from the compaction's start, so prompts held one after another behind the
   * same compaction give up together rather than each waiting it out in turn.
   */
  async prompt(command: Extract<CommandBody, { type: "prompt" }>, keepWaiting: () => boolean, waitMs = 15 * 60_000): Promise<string | undefined> {
    const asked = Date.now();
    const until = () => (this.#compactingSince ?? asked) + waitMs;
    for (;;) {
      try {
        return (await this.call<{ disposition: string }>(command, 15 * 60_000)).disposition;
      } catch (error) {
        if (!/while compaction is in progress/.test(String(error)) || !this.running || Date.now() > until()) throw error;
      }
      do await delay(Math.min(250, waitMs));
      while (this.#compactingSince !== undefined && keepWaiting() && this.running && Date.now() < until());
      if (!keepWaiting()) return undefined;
    }
  }

  getState(): Promise<RpcSessionState> {
    return this.call({ type: "get_state" });
  }

  /** Resolves on the next agent_settled (or rejects if Pi exits first). Pass an AbortSignal to cancel the wait cleanly. */
  settled(timeoutMs = 600_000, signal?: AbortSignal): Promise<void> {
    if (this.#exit) return Promise.reject(this.#exit);
    if (signal?.aborted) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        stop();
        this.#exitWaiters.delete(onExit);
        signal?.removeEventListener("abort", onAbort);
      };
      const onExit = (error: Error) => {
        cleanup();
        reject(error);
      };
      const onAbort = () => {
        cleanup();
        resolve();
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`No agent_settled within ${timeoutMs} ms`));
      }, timeoutMs);
      timer.unref?.();
      const stop = this.onEvent((event) => {
        if (event.type !== "agent_settled") return;
        cleanup();
        resolve();
      });
      this.#exitWaiters.add(onExit);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /**
   * Waits for a running turn to settle (up to `timeoutMs`), then stops. Closing stdin alone is not enough: Pi treats
   * EOF as "dispose", which aborts the active run.
   */
  async drain(timeoutMs = 120_000): Promise<void> {
    if (!this.running) return;
    const state = await this.getState().catch(() => undefined);
    if (state?.isStreaming || state?.isCompacting || (state?.pendingMessageCount ?? 0) > 0) {
      await this.settled(timeoutMs).catch(() => undefined);
    }
    await this.stop();
  }

  /** Closes stdin (Pi disposes the runtime, aborting active work), then SIGKILL to the whole process group. */
  async stop(graceMs = 5_000): Promise<void> {
    const child = this.#child;
    if (!child || !this.#alive) return;
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    // Its last lines may still be on their way at "exit": "close" comes once stdout is read to the end.
    const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
    try {
      child.stdin!.end();
    } catch {
      this.kill("SIGTERM");
    }
    const timer = setTimeout(() => this.kill("SIGKILL"), graceMs);
    timer.unref();
    // Bounded even if no exit event ever comes (a stuck process group): SIGKILL plus two seconds.
    await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, graceMs + 2000).unref())]);
    clearTimeout(timer);
    // Not held up by a process of its own that keeps stdout open.
    await Promise.race([closed, new Promise<void>((resolve) => setTimeout(resolve, 1000).unref())]);
  }

  /** Signals the whole process group (Pi and every command it started). */
  kill(signal: NodeJS.Signals = "SIGTERM"): void {
    const pid = this.#child?.pid;
    if (pid === undefined) return;
    try {
      process.kill(-pid, signal);
    } catch {
      // already gone
    }
  }

  #read(chunk: Buffer): void {
    // Strict JSONL: split on LF only (not readline, which also splits on U+2028/U+2029 inside JSON strings).
    const startSearch = this.#buffer.length;
    this.#buffer += this.#decoder.write(chunk);
    let newline = this.#buffer.indexOf("\n", startSearch);
    if (newline === -1) return;
    let offset = 0;
    while (newline !== -1) {
      const line = this.#buffer.slice(offset, newline).replace(/\r$/, "");
      offset = newline + 1;
      if (line) this.#handle(line);
      newline = this.#buffer.indexOf("\n", offset);
    }
    this.#buffer = this.#buffer.slice(offset);
  }

  #handle(line: string): void {
    let record: { type?: string; id?: string; method?: string } & Partial<Omit<ExtensionError, "type">>;
    try {
      record = JSON.parse(line);
    } catch {
      return;
    }
    if (record.type === "response" && record.id && this.#pending.has(record.id)) {
      const pending = this.#pending.get(record.id)!;
      this.#pending.delete(record.id);
      clearTimeout(pending.timer);
      pending.resolve(record as RpcResponse);
      return;
    }
    if (record.type === "extension_ui_request") {
      void this.#ui(record as RpcExtensionUIRequest);
      return;
    }
    if (record.type === "extension_error") {
      const { extensionPath, event, error } = record;
      if (typeof extensionPath !== "string" || typeof event !== "string" || typeof error !== "string") return;
    }
    if (record.type === "compaction_start") this.#compactingSince ??= Date.now();
    if (record.type === "compaction_end") this.#compactingSince = undefined;
    for (const listener of [...this.#listeners]) listener(record as PiEvent);
  }

  async #ui(request: RpcExtensionUIRequest): Promise<void> {
    if (!DIALOGS.has(request.method)) {
      this.#options.onUiEvent?.(request);
      return;
    }
    let answer: DialogAnswer;
    try {
      answer = this.#options.onDialog ? await this.#options.onDialog(request as DialogRequest) : { cancelled: true };
    } catch {
      answer = { cancelled: true };
    }
    const stdin = this.#child?.stdin;
    if (this.running && stdin && !stdin.writableEnded && !stdin.destroyed) {
      try {
        stdin.write(`${JSON.stringify({ type: "extension_ui_response", id: request.id, ...answer })}\n`);
      } catch (error) {
        this.#fail(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  #fail(error: Error): void {
    const first = !this.#exit;
    this.#exit ??= error;
    // If RPC failed (e.g., stdin EPIPE) while the detached child group is still alive, terminate it so no orphans leak.
    if (first && this.#alive) {
      this.kill("SIGTERM");
      const killTimer = setTimeout(() => {
        if (this.#alive) this.kill("SIGKILL");
      }, 3_000);
      killTimer.unref();
    }
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.#pending.clear();
    for (const waiter of [...this.#exitWaiters]) waiter(error);
    this.#exitWaiters.clear();
    if (first) this.#options.onExit?.(error);
  }
}
