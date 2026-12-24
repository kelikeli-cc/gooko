// Runs the tools of a conversation: the calls of an answer and the calls those tools make themselves, both of which
// Durable starts. Extensions see every call before and after it, and the apps see each as a step.
//
// A question to the person can take days. Once the server stops waiting for the answer (`waits` in the tool's result),
// the call is parked in Durable: it holds no process, and is asked again when there is an answer.
import { type Context, withAbortSignal } from "@earendil-works/chord/context";
import type { ToolCall } from "@earendil-works/pi-ai";
import type { ExtensionRunner, ToolResultEvent } from "@earendil-works/pi-coding-agent";
import {
  type Agent,
  defineSignal,
  type JsonObject,
  type NestedToolSlot,
  type ToolExecutionApi,
  type ToolExecutionResult,
  type ToolHookCall,
  type ToolHooks,
  type ToolPark,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { ctx, messageOf } from "./core.ts";
import { CUT_OFF, type LeftRun } from "./cut-off.ts";
import { durableTool, isWithinScripts } from "./durable-tools.ts";
import type { AgentTool, Loadout, ReachableTool, ToolOutcome, ToolResult } from "./loadout.ts";
import { combineUsage, nestedCallsOf, usageOf } from "./nested-calls.ts";
import { looseSchema, mcpSchema } from "./output-schema.ts";
import { type AgentMessage, fromStored, packDetails, plain, toStored } from "./transcript.ts";

/** `parentToolCallId`: the call that made this one, unless the model did. */
type StepOf = { readonly toolCallId: string; readonly toolName: string; readonly parentToolCallId?: string };
export type ToolStep = StepOf &
  (
    | { readonly type: "tool_execution_start"; readonly args: Record<string, unknown> }
    | { readonly type: "tool_execution_update"; readonly args: Record<string, unknown>; readonly partialResult: ToolResult }
    | { readonly type: "tool_execution_end"; readonly result: ToolResult; readonly isError: boolean; readonly durationMs?: number }
  );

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
  /** What a parked question wakes to: true, the turn goes on with it; false, something else comes first. Fails when `signal` aborts. */
  goesOn(signal: AbortSignal | undefined): Promise<boolean>;
  /** Makes a result's pictures fit the model. */
  fit(content: ToolResult["content"]): Promise<ToolResult["content"]>;
  /** The tools as they are now: Durable shows a call those of the moment it started. */
  agent(): Promise<Agent>;
  /** The calls that tools made in the running round. */
  nested(): Promise<readonly NestedToolSlot[]>;
  /** Why the servers named in a tool's name or a script did not come, if that is known. */
  whyMissing(text: string): string | undefined;
}

const NO_LIMIT = { maxBytes: Number.MAX_SAFE_INTEGER, maxLines: Number.MAX_SAFE_INTEGER } as const;

/** Tools that ask the person. The server knows what came of a question, so asking it again is safe. */
const ASKS: ReadonlySet<string> = new Set(["ask_user"]);
export const asksPerson = (name: string): boolean => ASKS.has(name);

/** Wakes a parked call; what it goes on with, it asks (`goesOn`, the server). */
export const Wake = defineSignal({ name: "gooko.wake", version: 1, schema: { type: "boolean" } });

/** `outcome`: what the call ends with when something else comes first; it is asked for then when not here. */
const park = (callId: string, outcome?: ToolOutcome): ToolPark => ({
  kind: "sleep",
  signals: [Wake.key(callId)],
  ...(outcome ? { checkpoint: toStored(outcome) } : {}),
});

/** What extensions see of a result: Pi's event, and whether the turn ends with it. */
export type ToolResultGiven = ToolResultEvent & { readonly terminate?: true };

const failed = (text: string, terminate = false): ToolOutcome => ({
  result: { content: [{ type: "text", text }], details: {}, ...(terminate ? { terminate } : {}) },
  isError: true,
});
const STOPPED = "Operation aborted";

const isParked = (given: object): given is ToolPark => "kind" in given;
const textOf = ({ result }: ToolOutcome) => (result.content ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");

/** Tools the model has from its next request on. */
type Loads = { readonly addsTools?: readonly string[] | undefined };

/** The result of one of Durable's own tools, as extensions read results. */
const fromDurable = ({ output, details, isError, control }: ToolExecutionResult): ToolResult & Loads => ({
  content: [...(output ?? [])],
  details,
  ...(isError ? { isError } : {}),
  ...(control?.addTools ? { addsTools: control.addTools } : {}),
});

/** A call the extensions have heard of. */
interface Begun {
  readonly call: ToolCall;
  /** The call that made it, unless the model did. */
  readonly parentToolCallId?: string;
  /** What an extension said in place of running it. */
  refused?: ToolOutcome;
}

const stepOf = ({ call, parentToolCallId }: Begun) => ({
  toolCallId: call.id,
  toolName: call.name,
  ...(parentToolCallId ? { parentToolCallId } : {}),
});

/** A tool that runs, and can call others. */
interface Caller {
  readonly api: ToolExecutionApi;
  readonly context: Context;
  made: number;
}

/** What a tool here (`ctx.executeTool`) wants of its call and gets from it. */
interface Asked {
  readonly signal?: AbortSignal | undefined;
  readonly onUpdate?: ((partial: ToolResult) => void) | undefined;
  outcome?: ToolOutcome;
}

/** The calls of one answer. All are checked in order before any runs, unless one of them wants to run alone. */
class Round {
  readonly #calls: readonly ToolCall[];
  readonly #prepared: ReadonlyMap<string, PromiseWithResolvers<void>>;
  readonly #oneByOne: boolean;
  /** The calls that are over; undefined: parked. */
  readonly #results = new Map<string, ToolExecutionResult | undefined>();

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

  /** Taken up again after a restart: what was still to be checked then waits for nothing. */
  isTakenUp(parked: Iterable<string>): void {
    for (const { resolve } of this.#prepared.values()) resolve();
    for (const id of parked) this.park(id);
  }

  /** One after another, a call behind this one would wait for the person too. */
  get mayPark(): boolean {
    return !this.#oneByOne;
  }

  park(id: string): void {
    this.#results.set(id, undefined);
  }

  result(id: string): ToolExecutionResult | undefined {
    return this.#results.get(id);
  }

  ended(id: string, result: ToolExecutionResult): void {
    this.#results.set(id, result);
  }

  /** One question waits for the person already. */
  get hasParked(): boolean {
    return [...this.#results.values()].includes(undefined);
  }

  /** The question all of it waits for, once nothing else of it runs. */
  get restsOn(): string | undefined {
    return this.#results.size === this.#calls.length ? [...this.#results].find(([, result]) => !result)?.[0] : undefined;
  }

  async allPrepared(): Promise<void> {
    if (!this.#oneByOne) await Promise.all([...this.#prepared.values()].map(({ promise }) => promise));
  }
}

export class ToolCalls {
  readonly #host: ToolCallHost;
  readonly #begun = new Map<string, Begun>();
  readonly #callers = new Map<string, Caller>();
  readonly #asked = new Map<string, Asked>();
  /** Scripts that wait for a server that is still connecting: no code of theirs runs, so none hears of a Stop. */
  readonly #waiting = new Set<string>();
  /** Calls made by tools that must not run beside others: each waits for the one before it. */
  readonly #alone = new Set<string>();
  #lastAlone: Promise<void> = Promise.resolve();
  #round = new Round([], false);
  /** Calls of an answer are under way, or about to be. */
  running = false;

  constructor(host: ToolCallHost) {
    this.#host = host;
  }

  /** An answer with these calls is about to be stored; `left`: it was, and the agent that ran them is gone. */
  startRound(calls: readonly ToolCall[], left?: LeftRun): void {
    const alone = calls.some((call) => this.#host.loadout.active.find((tool) => tool.name === call.name)?.executionMode === "sequential");
    this.#round = new Round(left ? calls.filter(({ id }) => left.calls.has(id)) : calls, alone);
    if (left) this.#round.isTakenUp(left.parked);
    this.running = calls.length > 0;
  }

  /** All that is under way waits for a server to connect. */
  get onlyWaits(): boolean {
    return this.#waiting.size > 0 && this.#callers.size === 0;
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
    for (const calls of [this.#begun, this.#callers, this.#asked, this.#waiting]) calls.clear();
  }

  /** The tool as Durable runs it. */
  registration({ tool, ...reached }: ReachableTool): ToolRegistration {
    const { name, description, parameters, outputSchema, constrainedSampling, prepareArguments, executionMode } = tool;
    const replay = asksPerson(name) ? "safe" : durableTool(name)?.replay;
    return {
      name,
      description,
      parameters,
      ...reached,
      ...(outputSchema ? { structuredOutputSchema: name.startsWith("mcp__") ? mcpSchema(outputSchema) : looseSchema(outputSchema) } : {}),
      ...(constrainedSampling === undefined ? {} : { constrainedSampling }),
      ...(prepareArguments ? { prepareArguments } : {}),
      ...(executionMode ? { executionMode } : {}),
      ...(replay ? { replay } : {}),
      outputLimits: NO_LIMIT,
      execute: (args, api, context) => this.#run(tool, args as Record<string, unknown>, api, context),
    };
  }

  /** A tool calls another (`ctx.executeTool`). */
  async execute(
    callerId: string,
    name: string,
    args: unknown,
    options: Pick<Asked, "signal" | "onUpdate"> = {},
  ): Promise<ToolOutcome & { readonly toolCall: ToolCall }> {
    const caller = this.#callers.get(callerId);
    const key = `c${caller ? ++caller.made : 0}`;
    const toolCall: ToolCall = { type: "toolCall", id: `${callerId}/${key}`, name, arguments: (args ?? {}) as ToolCall["arguments"] };
    if (!caller) return { toolCall, ...failed("Nested tool calls are not available in this context") };
    const asked: Asked = { ...options };
    this.#asked.set(toolCall.id, asked);
    try {
      const { diagnostics } = await caller.api.executeTool(name, plain(args ?? {}) as JsonObject, caller.context, { key });
      return { toolCall, ...(asked.outcome ?? failed(diagnostics.map(({ message }) => message).join("\n"))) };
    } catch (error) {
      return { toolCall, ...failed(caller.context.abortSignal?.aborted ? STOPPED : messageOf(error)) };
    } finally {
      this.#asked.delete(toolCall.id);
    }
  }

  readonly hooks: Pick<ToolHooks, "beforeTool"> = {
    beforeTool: async ({ parent, ...call }, _api, context) => {
      // The question of a turn that rests is only parked again (`#run`).
      if (isWithinScripts(call.name) || this.#host.resting()) return undefined;
      const round = this.#round;
      if (!parent) await round.turnOf(call.id);
      const begun = await this.#begin(call, parent?.callId);
      const said = await this.#ask(begun, call.arguments, this.#signalOf(call.id, context));
      round.isPrepared(call.id);
      if ("args" in said) return { arguments: plain(said.args) as JsonObject };
      begun.refused = said;
      return { block: textOf(said) };
    },
  };

  /** The extensions and the server hear of a call, with what the model wrote. */
  async #begin(call: ToolCall, parentToolCallId: string | undefined): Promise<Begun> {
    const written = this.#round.call(call.id) ?? { type: "toolCall", id: call.id, name: call.name, arguments: call.arguments };
    const begun: Begun = { call: written, ...(parentToolCallId ? { parentToolCallId } : {}) };
    this.#begun.set(call.id, begun);
    await this.#host.step({ type: "tool_execution_start", ...stepOf(begun), args: written.arguments });
    return begun;
  }

  /** Aborted when the person stops the run, when the tool that made the call stops it, and when that tool is over. */
  #signalOf(id: string, { abortSignal }: Context): AbortSignal {
    const signals = [this.#host.signal(), abortSignal, this.#asked.get(id)?.signal];
    return AbortSignal.any(signals.filter((signal) => signal !== undefined));
  }

  async #run(tool: AgentTool, args: Record<string, unknown>, api: ToolExecutionApi, given: Context): Promise<ToolExecutionResult | ToolPark> {
    const { callId: id, wake } = api;
    // Left by a process that died while it asked: the turn goes on only when its person answers.
    if (!wake && this.#host.resting()) return park(id);
    const asks = asksPerson(tool.name);
    const woken = wake !== undefined && asks;
    this.#waiting.delete(id);
    const begun = this.#begun.get(id) ?? (await this.#takeUp(id, tool.name, args, woken));
    const round = this.#round;
    if (!begun.parentToolCallId) await round.allPrepared();
    // First: until the turn is at work again, whatever asks for its signal finds it stopped.
    const goesOn = woken && (await this.#host.goesOn(given.abortSignal));
    const signal = this.#signalOf(id, given);
    const context = withAbortSignal(signal, given);
    this.#callers.set(id, { api, context, made: 0 });
    try {
      const execute = () => this.#execute(tool, begun, args, signal, api, context);
      if (woken) return await this.#finish(begun, await this.#woken(api, goesOn, execute));
      const outcome = await (tool.executionMode === "sequential" && begun.parentToolCallId ? this.#oneAtATime(id, execute) : execute());
      if (isParked(outcome)) {
        this.#waiting.add(id);
        return outcome;
      }
      if (!asks || !("waits" in outcome.result) || begun.parentToolCallId || !round.mayPark || round.hasParked)
        return await this.#finish(begun, outcome, tool.outputSchema !== undefined);
      round.park(id);
      this.#maybeRest();
      return park(id, outcome);
    } finally {
      this.#callers.delete(id);
    }
  }

  /** Durable runs the calls of a script side by side, also those of a tool that must run alone. */
  async #oneAtATime<T>(id: string, run: () => Promise<T>): Promise<T> {
    // Made by a call that has its turn: that one waits for this.
    if ([...this.#alone].some((holder) => id.startsWith(`${holder}/`))) return run();
    const before = this.#lastAlone;
    const over = Promise.withResolvers<void>();
    this.#lastAlone = over.promise;
    await before;
    this.#alone.add(id);
    try {
      return await run();
    } finally {
      this.#alone.delete(id);
      over.resolve();
    }
  }

  /** A call this process did not begin. One that waited was told of by the last one. */
  async #takeUp(id: string, name: string, args: Record<string, unknown>, waited: boolean): Promise<Begun> {
    const call: ToolCall = { type: "toolCall", id, name, arguments: args as ToolCall["arguments"] };
    if (waited) return { call };
    return this.#begin(call, this.#round.call(id) ? undefined : id.slice(0, id.lastIndexOf("/")));
  }

  /**
   * A question that waited: there is an answer, or something else came first and it ends as it was. It is asked for in
   * both cases: an agent may have died between taking an answer and storing it.
   */
  async #woken(api: ToolExecutionApi, goesOn: boolean, ask: () => Promise<ToolOutcome | ToolPark>): Promise<ToolOutcome> {
    const unanswered = fromStored<ToolOutcome | undefined>(api.checkpoint);
    const asked = (await ask()) as ToolOutcome;
    const hasNone = asked.isError || "waits" in asked.result;
    const { result, isError } = (!goesOn && hasNone && unanswered) || asked;
    const startedAt = (await api.getTask(api.taskId, ctx))?.startedAt;
    return { result, isError, ...(startedAt === undefined ? {} : { durationMs: Date.now() - startedAt }) };
  }

  #maybeRest(): void {
    const { restsOn } = this.#round;
    if (restsOn !== undefined) this.#host.rest(restsOn);
  }

  async #execute(
    tool: AgentTool,
    begun: Begun,
    args: Record<string, unknown>,
    signal: AbortSignal,
    api: ToolExecutionApi,
    context: Context,
  ): Promise<ToolOutcome | ToolPark> {
    if (signal.aborted) return failed(STOPPED);
    const { call } = begun;
    const own = durableTool(tool.name);
    const updates: Promise<void>[] = [];
    let running = true;
    const onUpdate = (partialResult: ToolResult) => {
      if (!running) return;
      this.#asked.get(call.id)?.onUpdate?.(partialResult);
      updates.push(this.#host.step({ type: "tool_execution_update", ...stepOf(begun), args: call.arguments, partialResult }));
    };
    const startedAt = performance.now();
    let outcome: ToolOutcome;
    try {
      const given = await (own ? own.execute(args, { ...api, agent: () => this.#host.agent() }, context) : tool.execute(call.id, args, signal, onUpdate));
      if (isParked(given)) return given;
      const result = "content" in given ? given : fromDurable(given);
      // A script that names the tools of a server that is not there reads only that they do not exist.
      const why = own && result.isError ? this.#host.whyMissing(JSON.stringify(args)) : undefined;
      if (why) result.content.push({ type: "text", text: why });
      outcome = { result, isError: result.isError === true };
    } catch (error) {
      outcome = failed(signal.aborted && own ? await this.#cutOff(call.id) : messageOf(error));
    }
    const durationMs = Math.round(performance.now() - startedAt);
    running = false;
    await Promise.all(updates);
    return { ...(await this.#review(begun, args, outcome)), durationMs };
  }

  async #madeBy(id: string): Promise<NestedToolSlot[]> {
    return (await this.#host.nested()).filter((slot) => slot.callId.startsWith(`${id}/`));
  }

  /** What the model reads of a script that was stopped: which calls it had made. */
  async #cutOff(id: string): Promise<string> {
    const { calls } = nestedCallsOf(await this.#madeBy(id)) ?? { calls: [] };
    const made = calls.map(({ name, status }) => `${name} (${status})`).join(", ");
    return made ? `${STOPPED}\n\nTool calls made before that (they are not undone): ${made}` : STOPPED;
  }

  /** Tells of the end of a call, and makes its result what Durable stores. `typed`: the tool says what a script gets. */
  async #finish(begun: Begun, outcome: ToolOutcome, typed = false): Promise<ToolExecutionResult> {
    const { call, parentToolCallId } = begun;
    const { result, isError, durationMs } = outcome;
    await this.#host.step({
      type: "tool_execution_end",
      ...stepOf(begun),
      result,
      isError,
      ...(durationMs === undefined ? {} : { durationMs }),
    });
    this.#begun.delete(call.id);
    this.#waiting.delete(call.id);
    const asked = this.#asked.get(call.id);
    if (asked) asked.outcome = outcome;
    const caller = this.#callers.get(call.id);
    const made = caller && (caller.made > 0 || durableTool(call.name)) ? await this.#madeBy(call.id) : [];
    const { addsTools, structuredContent, terminate } = result as ToolResult & Loads;
    if (addsTools) this.#host.loadout.load(addsTools);
    const nestedUsage = usageOf(made);
    const usage = result.usage && nestedUsage ? combineUsage(result.usage, nestedUsage) : (result.usage ?? nestedUsage);
    const nestedCalls = nestedCallsOf(made);
    const control = { ...(terminate ? { terminate } : {}), ...(addsTools ? { addTools: addsTools } : {}) };
    const stored = {
      output: plain(result.content ?? []),
      ...(structuredContent === undefined || !typed ? {} : { structuredOutput: plain(structuredContent) as never }),
      isError,
      // Nobody reads the details of a call a tool made.
      ...(parentToolCallId ? {} : { details: packDetails(result.details, nestedCalls ? { nestedCalls } : {}) as never }),
      ...(usage ? { usage } : {}),
      ...(Object.keys(control).length > 0 ? { control } : {}),
    } satisfies ToolExecutionResult;
    if (!parentToolCallId) {
      this.#round.ended(call.id, stored);
      this.#maybeRest();
    }
    return stored;
  }

  /**
   * Durable's own word on a call that did not come to its end here, in the words the model has always read. `lost`:
   * the agent that made the call is gone.
   */
  async explain({ parent, ...call }: ToolHookCall, result: ToolExecutionResult, lost: boolean): Promise<ToolExecutionResult | undefined> {
    const problem = result.diagnostics?.find((diagnostic) => diagnostic.severity === "error");
    if (!problem || isWithinScripts(call.name)) return undefined;
    if (lost)
      return parent
        ? undefined
        : {
            output: [{ type: "text", text: "No result provided" }],
            isError: true,
            details: packDetails(undefined, { hidden: true }) as never,
            diagnostics: [],
          };
    const round = this.#round;
    const known = round.result(call.id);
    if (known) return { ...known, diagnostics: [] };
    if (!parent) await round.turnOf(call.id);
    const begun = this.#begun.get(call.id) ?? (await this.#begin(call, parent?.callId));
    const why = problem.code === "tool_unavailable" ? this.#host.whyMissing(call.name) : undefined;
    const text =
      problem.code === "aborted"
        ? STOPPED
        : problem.code === "interrupted"
          ? `${CUT_OFF} Something it started may still run.`
          : why
            ? `Tool ${call.name} is not available: ${why}`
            : problem.message;
    const outcome = begun.refused ?? failed(this.#host.signal().aborted ? STOPPED : text);
    round.isPrepared(call.id);
    const stored = await this.#finish(begun, outcome);
    // A script reads why its call failed there.
    return { ...stored, diagnostics: parent ? [{ ...problem, message: textOf(outcome) }] : [] };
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

  /** What the extensions say before a call: they may change its arguments or refuse it. */
  async #ask(begun: Begun, args: Record<string, unknown>, signal: AbortSignal): Promise<{ readonly args: Record<string, unknown> } | ToolOutcome> {
    if (signal.aborted) return failed(STOPPED);
    const input = structuredClone(args);
    try {
      const said = await this.#host.runner.emitToolCall({ type: "tool_call", ...stepOf(begun), input });
      if (signal.aborted) return failed(STOPPED);
      return said?.block ? failed(said.reason || "Tool execution was blocked", said.terminate === true) : { args: input };
    } catch (error) {
      return failed(messageOf(error));
    }
  }

  /** What the extensions make of a result, and its pictures at a size the model takes. */
  async #review(begun: Begun, input: Record<string, unknown>, { result, isError }: ToolOutcome): Promise<ToolOutcome> {
    try {
      const { structuredContent, usage } = result;
      const given: ToolResultGiven = {
        type: "tool_result",
        ...stepOf(begun),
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
