// Runs the tools of a conversation: the calls of an answer, which Durable starts, and the calls those tools make
// themselves. Extensions see every call before and after it, and the apps see each as a step.
//
// A question to the person can take days. Once the server stops waiting for the answer (`waits` in the tool's result),
// the call is parked in Durable: it holds no process, and is asked again when there is an answer.
import type { ToolCall } from "@earendil-works/pi-ai";
import { validateToolArguments } from "@earendil-works/pi-ai/utils/validation";
import type { ExtensionRunner, ToolResultEvent } from "@earendil-works/pi-coding-agent";
import { defineSignal, type ToolExecutionApi, type ToolExecutionResult, type ToolPark, type ToolRegistration } from "@earendil-works/pi-durable";
import { messageOf } from "./core.ts";
import type { AgentTool, Loadout, ToolOutcome, ToolResult } from "./loadout.ts";
import { combineUsage, NestedCallRunner, type NestedStep } from "./nested-calls.ts";
import { type AgentMessage, fromStored, packDetails, plain, toStored } from "./transcript.ts";

type Step =
  | Omit<Extract<NestedStep, { type: "tool_execution_start" }>, "parentToolCallId">
  | Omit<Extract<NestedStep, { type: "tool_execution_update" }>, "parentToolCallId">
  | Omit<Extract<NestedStep, { type: "tool_execution_end" }>, "parentToolCallId">;
export type ToolStep = Step | NestedStep;

export interface ToolCallHost {
  readonly runner: ExtensionRunner;
  readonly loadout: Loadout;
  /** Aborted when the person stops the run. */
  signal(): AbortSignal;
  /** Tells the extensions, then the server. */
  step(step: ToolStep): Promise<void>;
  /** A turn rests on a question: the process is there, the turn is not running. */
  resting(): boolean;
  /** The calls that are left all wait for the person. */
  rest(callId: string): void;
  /** What a parked call wakes to: true, the turn goes on with it; false, something else comes first. */
  goesOn(): Promise<boolean>;
  /** When the last answer came, with the calls that run now. */
  answeredAt(): number;
  /** Makes a result's pictures fit the model. */
  fit(content: ToolResult["content"]): Promise<ToolResult["content"]>;
}

const NO_LIMIT = { maxBytes: Number.MAX_SAFE_INTEGER, maxLines: Number.MAX_SAFE_INTEGER } as const;

/** Tools that ask the person. The server knows what came of a question, so asking it again is safe. */
const ASKS: ReadonlySet<string> = new Set(["ask_user"]);
export const asksPerson = (name: string): boolean => ASKS.has(name);

/** Wakes a parked call; what it goes on with, it asks (`goesOn`, the server). */
export const Wake = defineSignal({ name: "gooko.wake", version: 1, schema: { type: "boolean" } });

/** What a parked call keeps. */
interface Parked {
  readonly since: number;
  /** What it ends with when something else comes first; it is asked for then when not here. */
  readonly outcome?: ToolOutcome;
}

/** What extensions see of a result: Pi's event, and whether the turn ends with it. */
export type ToolResultGiven = ToolResultEvent & { readonly terminate?: true };

const failed = (text: string, terminate = false): ToolOutcome => ({
  result: { content: [{ type: "text", text }], details: {}, ...(terminate ? { terminate } : {}) },
  isError: true,
});
const STOPPED = "Operation aborted";

type Ready = { readonly args: Record<string, unknown> };
const isReady = (prepared: Ready | ToolOutcome): prepared is Ready => "args" in prepared;

/** The calls of one answer. All are checked in order before any runs, unless one of them wants to run alone. */
class Round {
  readonly #calls: readonly ToolCall[];
  readonly #prepared: ReadonlyMap<string, PromiseWithResolvers<void>>;
  readonly #oneByOne: boolean;
  readonly #results = new Map<string, ToolExecutionResult>();
  readonly #parked = new Set<string>();

  constructor(calls: readonly ToolCall[], oneByOne: boolean) {
    this.#calls = calls;
    this.#oneByOne = oneByOne;
    this.#prepared = new Map(calls.map((call) => [call.id, Promise.withResolvers<void>()]));
  }

  call(id: string): ToolCall | undefined {
    return this.#calls.find((call) => call.id === id);
  }

  async turnOf(id: string): Promise<void> {
    const place = this.#calls.findIndex((call) => call.id === id);
    const before = this.#calls.slice(0, Math.max(0, place));
    await Promise.all(before.map((call) => this.#prepared.get(call.id)!.promise));
  }

  isPrepared(id: string): void {
    this.#prepared.get(id)?.resolve();
  }

  /** One after another, a call behind this one would wait for the person too. */
  get mayPark(): boolean {
    return !this.#oneByOne;
  }

  park(id: string): void {
    this.#parked.add(id);
  }

  result(id: string): ToolExecutionResult | undefined {
    return this.#results.get(id);
  }

  ended(id: string, result: ToolExecutionResult): void {
    this.#parked.delete(id);
    this.#results.set(id, result);
  }

  /** The question all of it waits for, once nothing else of it runs. */
  get restsOn(): string | undefined {
    return this.#parked.size + this.#results.size === this.#calls.length ? [...this.#parked][0] : undefined;
  }

  async allPrepared(): Promise<void> {
    if (!this.#oneByOne) await Promise.all([...this.#prepared.values()].map(({ promise }) => promise));
  }
}

const park = (callId: string, checkpoint: Parked): ToolPark => ({
  kind: "sleep",
  signals: [Wake.key(callId)],
  checkpoint: toStored(checkpoint),
});

export class ToolCalls {
  readonly #host: ToolCallHost;
  readonly #nested: NestedCallRunner;
  #round = new Round([], false);
  /** Calls of an answer are under way, or about to be. */
  running = false;

  constructor(host: ToolCallHost) {
    this.#host = host;
    const tool = (name: string) => host.loadout.callable().find((candidate) => candidate.name === name);
    this.#nested = new NestedCallRunner({
      tool,
      step: (step) => host.step(step),
      run: (call, parentId, signal, onUpdate) => this.#runNested(tool(call.name), call, parentId, signal, onUpdate),
    });
  }

  /** A tool calls another (`ctx.executeTool`). */
  readonly execute = (...args: Parameters<NestedCallRunner["execute"]>): ReturnType<NestedCallRunner["execute"]> => this.#nested.execute(...args);

  /** An answer with these calls is about to be stored. */
  startRound(calls: readonly ToolCall[]): void {
    const alone = calls.some((call) => this.#host.loadout.active.find((tool) => tool.name === call.name)?.executionMode === "sequential");
    this.#round = new Round(calls, alone);
    this.running = calls.length > 0;
  }

  /** The turn that rested is at work again. */
  goOn(): void {
    this.running = true;
  }

  endRound(): void {
    this.running = false;
  }

  endRun(): void {
    this.running = false;
    this.#nested.clear();
  }

  /** The tool as Durable runs it. */
  registration(tool: AgentTool): ToolRegistration {
    const { name, description, parameters, constrainedSampling, prepareArguments, executionMode } = tool;
    return {
      name,
      description,
      parameters,
      ...(constrainedSampling === undefined ? {} : { constrainedSampling }),
      ...(prepareArguments ? { prepareArguments } : {}),
      ...(executionMode ? { executionMode } : {}),
      ...(asksPerson(name) ? { replay: "safe" as const } : {}),
      outputLimits: NO_LIMIT,
      execute: (args, api) => {
        const call = this.#round.call(api.callId) ?? { type: "toolCall", id: api.callId, name, arguments: args as ToolCall["arguments"] };
        if (api.wake) return this.#wake(tool, call, api);
        // Left by a process that died while it asked: the turn goes on only when its person answers.
        if (this.#host.resting()) return Promise.resolve(park(call.id, { since: this.#host.answeredAt() }));
        return this.#runCall(tool, call, args as Record<string, unknown>);
      },
    };
  }

  /** A call that waited: there is an answer, or something else came first and it ends as it was. */
  async #wake(tool: AgentTool, call: ToolCall, { checkpoint }: ToolExecutionApi): Promise<ToolExecutionResult> {
    const goesOn = await this.#host.goesOn();
    const { since, outcome } = fromStored<Parked>(checkpoint);
    const ended = (!goesOn && outcome) || (await this.#execute(tool, call, call.arguments, undefined, this.#host.signal(), async () => undefined));
    return this.#finish(this.#round, call, { ...ended, durationMs: Date.now() - since });
  }

  async #runCall(tool: AgentTool, call: ToolCall, args: Record<string, unknown>): Promise<ToolExecutionResult | ToolPark> {
    const round = this.#round;
    const { id } = call;
    await round.turnOf(id);
    const step = { toolCallId: id, toolName: call.name };
    await this.#host.step({ type: "tool_execution_start", ...step, args: call.arguments });
    const prepared = await this.#ask(call, args, undefined);
    round.isPrepared(id);
    if (isReady(prepared)) await round.allPrepared();
    const outcome = !isReady(prepared)
      ? prepared
      : await this.#execute(tool, call, prepared.args, undefined, this.#host.signal(), (partialResult) =>
          this.#host.step({ type: "tool_execution_update", ...step, args: call.arguments, partialResult }),
        );
    if (!("waits" in outcome.result) || !round.mayPark) return this.#finish(round, call, outcome);
    round.park(id);
    this.#maybeRest(round);
    return park(id, { since: Date.now() - (outcome.durationMs ?? 0), outcome });
  }

  #maybeRest(round: Round): void {
    const { restsOn } = round;
    if (restsOn !== undefined) this.#host.rest(restsOn);
  }

  async #finish(round: Round, call: ToolCall, outcome: ToolOutcome): Promise<ToolExecutionResult> {
    const { result, isError, durationMs } = outcome;
    await this.#host.step({
      type: "tool_execution_end",
      toolCallId: call.id,
      toolName: call.name,
      result,
      isError,
      ...(durationMs === undefined ? {} : { durationMs }),
    });
    const { calls: nestedCalls, usage: nestedUsage } = this.#nested.take(call.id);
    const usage = result.usage && nestedUsage ? combineUsage(result.usage, nestedUsage) : (result.usage ?? nestedUsage);
    const stored = {
      output: plain(result.content ?? []),
      isError,
      details: packDetails(result.details, { nestedCalls }) as never,
      ...(usage ? { usage } : {}),
      ...(result.terminate ? { control: { terminate: true } } : {}),
    } satisfies ToolExecutionResult;
    round.ended(call.id, stored);
    this.#maybeRest(round);
    return stored;
  }

  /**
   * Durable's own word on a call that did not come to its end here, in the words the model has always read. `lost`:
   * the agent that made the call is gone.
   */
  async explain(call: ToolCall, result: ToolExecutionResult, lost: boolean): Promise<ToolExecutionResult | undefined> {
    const problem = result.diagnostics?.find((diagnostic) => diagnostic.severity === "error");
    if (!problem) return undefined;
    if (lost)
      return {
        output: [{ type: "text", text: "No result provided" }],
        isError: true,
        details: packDetails(undefined, { hidden: true }) as never,
        diagnostics: [],
      };
    const round = this.#round;
    const known = round.result(call.id);
    if (known) return { ...known, diagnostics: [] };
    await round.turnOf(call.id);
    await this.#host.step({ type: "tool_execution_start", toolCallId: call.id, toolName: call.name, args: call.arguments });
    const text = problem.code === "tool_unavailable" ? this.#host.loadout.missingTool(call.name) : problem.code === "aborted" ? STOPPED : problem.message;
    round.isPrepared(call.id);
    return { ...(await this.#finish(round, call, failed(this.#host.signal().aborted ? STOPPED : text))), diagnostics: [] };
  }

  /** The result of a call in an answer that ran into the output limit: its arguments may lack some, so it does not run. */
  async refuseCut({ id, name, arguments: args }: ToolCall): Promise<AgentMessage> {
    const { result, isError } = failed(
      `Tool call "${name}" was not executed: the response hit the output token limit, so its arguments may be truncated. Re-issue the tool call with complete arguments.`,
    );
    const call = { toolCallId: id, toolName: name };
    await this.#host.step({ type: "tool_execution_start", ...call, args });
    await this.#host.step({ type: "tool_execution_end", ...call, result, isError });
    return { role: "toolResult", ...call, content: result.content, details: result.details, isError, timestamp: Date.now() };
  }

  async #runNested(
    tool: AgentTool | undefined,
    call: ToolCall,
    parentId: string,
    signal: AbortSignal | undefined,
    onUpdate: (partial: ToolResult) => Promise<void>,
  ): Promise<ToolOutcome> {
    if (signal?.aborted) return failed(STOPPED);
    if (!tool) return failed(`Tool ${call.name} not found`);
    let args: Record<string, unknown>;
    try {
      const prepared = tool.prepareArguments ? { ...call, arguments: tool.prepareArguments(call.arguments) as ToolCall["arguments"] } : call;
      args = validateToolArguments(tool, prepared) as Record<string, unknown>;
    } catch (error) {
      return failed(messageOf(error));
    }
    const prepared = await this.#ask(call, args, parentId, signal);
    return isReady(prepared) ? this.#execute(tool, call, prepared.args, parentId, signal, onUpdate) : prepared;
  }

  /** What the extensions say before a call: they may change its arguments or refuse it. */
  async #ask(
    call: ToolCall,
    args: Record<string, unknown>,
    parentToolCallId: string | undefined,
    signal: AbortSignal | undefined = this.#host.signal(),
  ): Promise<Ready | ToolOutcome> {
    if (signal?.aborted) return failed(STOPPED);
    const input = structuredClone(args);
    try {
      const said = await this.#host.runner.emitToolCall({
        type: "tool_call",
        toolName: call.name,
        toolCallId: call.id,
        ...(parentToolCallId ? { parentToolCallId } : {}),
        input,
      });
      if (signal?.aborted) return failed(STOPPED);
      return said?.block ? failed(said.reason || "Tool execution was blocked", said.terminate === true) : { args: input };
    } catch (error) {
      return failed(messageOf(error));
    }
  }

  async #execute(
    tool: AgentTool,
    call: ToolCall,
    args: Record<string, unknown>,
    parentToolCallId: string | undefined,
    signal: AbortSignal | undefined,
    onUpdate: (partial: ToolResult) => Promise<void>,
  ): Promise<ToolOutcome> {
    if (signal?.aborted) return failed(STOPPED);
    const updates: Promise<void>[] = [];
    let running = true;
    const startedAt = performance.now();
    let outcome: ToolOutcome;
    try {
      const result = await tool.execute(call.id, args, signal, (partial) => {
        if (running) updates.push(onUpdate(partial));
      });
      outcome = { result, isError: result.isError === true };
    } catch (error) {
      outcome = failed(messageOf(error));
    }
    const durationMs = Math.round(performance.now() - startedAt);
    running = false;
    await Promise.all(updates);
    return { ...(await this.#review(call, args, outcome, parentToolCallId)), durationMs };
  }

  /** What the extensions make of a result, and its pictures at a size the model takes. */
  async #review(call: ToolCall, input: Record<string, unknown>, { result, isError }: ToolOutcome, parentToolCallId: string | undefined): Promise<ToolOutcome> {
    try {
      const { structuredContent, usage } = result;
      const given: ToolResultGiven = {
        type: "tool_result",
        toolName: call.name,
        toolCallId: call.id,
        ...(parentToolCallId ? { parentToolCallId } : {}),
        input,
        content: result.content,
        details: result.details,
        ...(structuredContent === undefined ? {} : { structuredContent }),
        isError,
        ...(usage ? { usage } : {}),
        ...(result.terminate ? { terminate: true } : {}),
      };
      const changed = await this.#host.runner.emitToolResult(given);
      const content = await this.#host.fit(changed?.content ?? result.content ?? []);
      const structured = changed ? changed.structuredContent : structuredContent;
      const { structuredContent: _old, ...rest } = result;
      const details = changed?.details ?? result.details;
      return {
        result: {
          ...rest,
          content,
          details,
          ...(structured === undefined ? {} : { structuredContent: structured }),
          ...(changed?.usage ? { usage: changed.usage } : {}),
        } as ToolResult,
        isError: changed?.isError ?? isError,
      };
    } catch (error) {
      return failed(messageOf(error));
    }
  }
}
