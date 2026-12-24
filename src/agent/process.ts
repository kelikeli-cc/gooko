// The server's end of a conversation's agent: starts its process (start.ts), sends it commands, hears its events and
// answers what its extensions ask. What the two say is in channel.ts.
import { type ChildProcess, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { signalGroup } from "../jobs/command.ts";
import { jsonLines } from "../jsonl.ts";
import type { AgentEvent, AgentOptions, AgentState, AnswerOf, CommandOf, CommandType, Disposition, FromAgent, ToAgent } from "./channel.ts";
import { compileCache } from "./compile-cache.ts";

const START = fileURLToPath(new URL("./start.ts", import.meta.url));
/** With Node's 16 MB it keeps up to 200 MB of garbage after a long run; it works no slower with this. */
const NODE_FLAGS = ["--max-semi-space-size=4"];

export interface AgentProcessOptions {
  readonly agent: AgentOptions;
  readonly cwd: string;
  /** The child's whole environment; nothing is inherited implicitly. */
  readonly env: Record<string, string>;
  /** Wraps the node command, e.g. in a sandbox: gets `["node", ...flags, entry, options]` and the env, returns what to run. */
  readonly prepare?: (argv: string[], env: Record<string, string>) => Promise<{ argv: string[]; env: Record<string, string> }>;
  /**
   * Answers a call of Gooko's extensions (`undefined`: none). It gets no answer when this throws either. `signal`:
   * nobody waits for it any more (its turn was stopped, or the agent is gone).
   */
  readonly onHostCall?: (method: string, payload: unknown, signal: AbortSignal) => unknown;
  /** Lines the extensions leave for the server's log. */
  readonly onLog?: (line: string) => void;
  /** Called once when the process ends or fails, for whatever reason. */
  readonly onExit?: (error: Error) => void;
}

type Response = Extract<FromAgent, { type: "response" }>;
type Pending = { resolve: (response: Response) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };

/** What became of a prompt the agent took. */
export type Accepted = Exclude<Disposition, "compacting" | "stopped">;

/** The agent took too long: nobody knows whether it did what it was asked. */
export class NoAnswer extends Error {}

export class AgentProcess {
  readonly #options: AgentProcessOptions;
  #child: ChildProcess | undefined;
  #nextId = 0;
  #stderr = "";
  #exit: Error | undefined;
  readonly #pending = new Map<string, Pending>();
  /** The calls of its extensions that are being answered. */
  readonly #hostCalls = new Map<string, AbortController>();
  readonly #listeners = new Set<(event: AgentEvent) => void>();
  readonly #exitWaiters = new Set<(error: Error) => void>();
  /** The compaction going on: when it started, and its end. */
  #compaction: { readonly since: number; readonly over: PromiseWithResolvers<void> } | undefined;

  constructor(options: AgentProcessOptions) {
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

  /** Whether it can still be told something: not once it is being stopped. */
  get #listens(): boolean {
    const stdin = this.#child?.stdin;
    return Boolean(stdin && !this.#exit && !stdin.writableEnded && !stdin.destroyed);
  }

  /** The environment it was started with (before `prepare`): background commands of its conversation run with it. */
  get env(): Readonly<Record<string, string>> {
    return this.#options.env;
  }

  async start(): Promise<AgentState> {
    if (this.#child) throw new Error("agent process already started");
    const home = this.#options.env.GOOKO_HOME;
    // Node sends what the process asks for through the proxy of its environment, and keeps what it compiled for all agents.
    const base = {
      argv: [process.execPath, ...NODE_FLAGS, START, JSON.stringify(this.#options.agent)],
      env: { ...this.#options.env, NODE_USE_ENV_PROXY: "1", ...(home ? { NODE_COMPILE_CACHE: compileCache(home) } : {}) },
    };
    const { argv, env } = this.#options.prepare ? await this.#options.prepare(base.argv, base.env) : base;
    const [command, ...args] = argv;
    // Detached: the child leads its own process group, so stop() can end everything it started.
    const child = spawn(command!, args, { cwd: this.#options.cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    this.#child = child;
    child.stderr!.on("data", (chunk: Buffer) => {
      this.#stderr = (this.#stderr + chunk.toString()).slice(-64_000);
    });
    // Strict JSONL: lines end at LF only (src/jsonl.ts says why not readline).
    child.stdout!.on(
      "data",
      jsonLines((line) => this.#handle(line)),
    );
    child.once("exit", (code, signal) => this.#fail(new Error(`The agent exited (code ${code}, signal ${signal}). ${this.#stderr.slice(-2000)}`)));
    child.once("error", (error) => this.#fail(error));
    child.stdin!.on("error", (error) => this.#fail(error));
    // Answered once it has loaded its session, extensions and models.
    return await this.call({ type: "get_state" }, 60_000);
  }

  onEvent(listener: (event: AgentEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** What the agent answers to `command`; rejects with its reason when it refuses. */
  async call<T extends CommandType>(command: CommandOf<T>, timeoutMs = 30_000): Promise<AnswerOf<T>> {
    if (!this.#listens) throw this.#exit ?? new Error("The agent process is not running");
    const id = `g${++this.#nextId}`;
    const response = await new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new NoAnswer(`The agent did not answer ${command.type} within ${timeoutMs} ms`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#write({ ...command, id } as ToAgent);
    });
    if (response.error !== undefined) throw new Error(`${command.type}: ${response.error}`);
    return response.data as AnswerOf<T>;
  }

  /**
   * A prompt, handed over again when a compaction that was asked for ends: the agent takes none during one. Undefined
   * when a Stop came meanwhile (`keepWaiting` turned false, or the agent saw it). `waitMs` counts from the compaction's start, so prompts held one
   * after another behind the same compaction give up together rather than each waiting it out in turn.
   */
  async prompt(command: CommandOf<"prompt">, keepWaiting: () => boolean, waitMs = 15 * 60_000): Promise<Accepted | undefined> {
    for (;;) {
      const { disposition } = await this.call(command, 15 * 60_000);
      if (disposition === "stopped") return undefined;
      if (disposition !== "compacting") return disposition;
      // It can have ended since the agent answered: then the next try is taken.
      const compaction = this.#compaction;
      if (compaction) {
        const over = await Promise.race([compaction.over.promise.then(() => true), delay(compaction.since + waitMs - Date.now(), false, { ref: false })]);
        if (!over && this.running) throw new Error("A compaction is still going on");
      }
      if (!this.running) throw this.#exit ?? new Error("The agent process ended");
      if (!keepWaiting()) return undefined;
    }
  }

  getState(): Promise<AgentState> {
    return this.call({ type: "get_state" });
  }

  /** Resolves on the next agent_settled (or rejects if the process exits first). Pass an AbortSignal to cancel the wait cleanly. */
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
        reject(new NoAnswer(`No agent_settled within ${timeoutMs} ms`));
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

  /** Closes stdin (the agent ends its work and its store), then SIGKILL to the whole process group. */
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
    await Promise.race([exited, delay(graceMs + 2000, undefined, { ref: false })]);
    clearTimeout(timer);
    // Not held up by a process of its own that keeps stdout open.
    await Promise.race([closed, delay(1000, undefined, { ref: false })]);
  }

  /** Signals the whole process group (the agent and every command it started). */
  kill(signal: NodeJS.Signals = "SIGTERM"): void {
    const pid = this.#child?.pid;
    if (pid !== undefined) signalGroup(pid, signal);
  }

  #handle(line: string): void {
    let message: FromAgent;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.type === "response") {
      const pending = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      clearTimeout(pending?.timer);
      pending?.resolve(message);
      return;
    }
    if (message.type === "host_call") return void this.#answer(message.id, message.method, message.payload);
    if (message.type === "host_drop") return void this.#hostCalls.get(message.id)?.abort();
    if (message.type === "log") return void this.#options.onLog?.(message.line);
    if (message.type === "compaction_start") this.#compaction ??= { since: Date.now(), over: Promise.withResolvers() };
    if (message.type === "compaction_end") this.#compactionOver();
    for (const listener of [...this.#listeners]) listener(message);
  }

  async #answer(id: string, method: string, payload: unknown): Promise<void> {
    const call = new AbortController();
    this.#hostCalls.set(id, call);
    const answer = await Promise.resolve()
      .then(() => this.#options.onHostCall?.(method, payload, call.signal))
      .catch(() => undefined);
    this.#hostCalls.delete(id);
    this.#write({ type: "host_answer", id, answer });
  }

  #write(message: ToAgent): void {
    if (this.#listens) this.#child?.stdin?.write(`${JSON.stringify(message)}\n`);
  }

  #compactionOver(): void {
    this.#compaction?.over.resolve();
    this.#compaction = undefined;
  }

  #fail(error: Error): void {
    const first = !this.#exit;
    this.#exit ??= error;
    this.#compactionOver();
    // If the channel failed (e.g., stdin EPIPE) while the detached child group is still alive, terminate it so no orphans leak.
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
    for (const call of this.#hostCalls.values()) call.abort();
    for (const waiter of [...this.#exitWaiters]) waiter(error);
    this.#exitWaiters.clear();
    if (first) this.#options.onExit?.(error);
  }
}
