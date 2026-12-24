// Tools called by a tool (a codemode script, a subagent's own calls): each shows as a step under its caller, and the
// caller's result keeps a bounded record of them (after pi-coding-agent's core/nested-tool-calls, MIT).
import type { ToolCall, Usage } from "@earendil-works/pi-ai";
import type { AgentTool, ToolOutcome } from "./loadout.ts";
import type { ToolExtras } from "./transcript.ts";

const plus = (a: number | undefined, b: number | undefined) => (a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0));

export function combineUsage(a: Usage, b: Usage): Usage {
  const optional = {
    cacheWrite1h: plus(a.cacheWrite1h, b.cacheWrite1h),
    reasoning: plus(a.reasoning, b.reasoning),
    imageOutput: plus(a.imageOutput, b.imageOutput),
  };
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    ...(Object.fromEntries(Object.entries(optional).filter(([, count]) => count !== undefined)) as Partial<Usage>),
    totalTokens: a.totalTokens + b.totalTokens,
    cost: {
      input: a.cost.input + b.cost.input,
      output: a.cost.output + b.cost.output,
      cacheRead: a.cost.cacheRead + b.cost.cacheRead,
      cacheWrite: a.cost.cacheWrite + b.cost.cacheWrite,
      total: a.cost.total + b.cost.total,
      totalFromProvider: a.cost.totalFromProvider === true && b.cost.totalFromProvider === true,
    },
  };
}

const MAX_CALLS = 256;
const MAX_CALL_BYTES = 8 * 1024;
const MAX_TOTAL_BYTES = 32 * 1024;
const MAX_ERROR_CHARS = 500;

type NestedCalls = NonNullable<ToolExtras["nestedCalls"]>;
type NestedCall = { -readonly [K in keyof NestedCalls["calls"][number]]: NestedCalls["calls"][number][K] };

/** The calls made under one call of the model, at any depth. */
class CallRecord {
  readonly #calls: NestedCall[] = [];
  #complete = true;
  #bytes = 0;
  usage: Usage | undefined;

  start(call: ToolCall): NestedCall | undefined {
    if (this.#calls.length >= MAX_CALLS) {
      this.#complete = false;
      return undefined;
    }
    const json = JSON.stringify(call.arguments);
    const bytes = Buffer.byteLength(json);
    const fits = bytes <= MAX_CALL_BYTES && this.#bytes + bytes <= MAX_TOTAL_BYTES;
    if (fits) this.#bytes += bytes;
    else this.#complete = false;
    const nested: NestedCall = { id: call.id, name: call.name, status: "unfinished", ...(fits ? { arguments: JSON.parse(json) } : { argumentsBytes: bytes }) };
    this.#calls.push(nested);
    return nested;
  }

  finish(nested: NestedCall | undefined, { isError, result }: ToolOutcome, startedAt: number): void {
    if (result.usage) this.usage = this.usage ? combineUsage(this.usage, result.usage) : result.usage;
    if (!nested) return;
    nested.status = isError ? "error" : "ok";
    nested.durationMs = Math.round(performance.now() - startedAt);
    const text = result.content.map((part) => (part.type === "text" ? part.text : "")).filter(Boolean);
    if (isError && text.length > 0) nested.error = text.join("\n").slice(0, MAX_ERROR_CHARS);
  }

  get calls(): NestedCalls | undefined {
    if (this.#calls.length === 0 && this.#complete) return undefined;
    return { calls: this.#calls.map((call) => ({ ...call })), complete: this.#complete && this.#calls.every((call) => call.status !== "unfinished") };
  }
}

type Scope = { readonly record: CallRecord; next: number; readonly holdsQueue: boolean };

type Step = { readonly toolCallId: string; readonly toolName: string; readonly parentToolCallId: string };
export type NestedStep = Step &
  (
    | { readonly type: "tool_execution_start"; readonly args: Record<string, unknown> }
    | { readonly type: "tool_execution_update"; readonly args: Record<string, unknown>; readonly partialResult: ToolOutcome["result"] }
    | { readonly type: "tool_execution_end"; readonly result: ToolOutcome["result"]; readonly isError: boolean; readonly durationMs?: number }
  );

export interface NestedCallHost {
  tool(name: string): AgentTool | undefined;
  run(call: ToolCall, parentId: string, signal: AbortSignal | undefined, onUpdate: (partial: ToolOutcome["result"]) => Promise<void>): Promise<ToolOutcome>;
  step(step: NestedStep): Promise<void>;
}

export class NestedCallRunner {
  readonly #host: NestedCallHost;
  readonly #scopes = new Map<string, Scope>();
  /** Tools that must not run beside others wait for each other here. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(host: NestedCallHost) {
    this.#host = host;
  }

  async execute(
    parentId: string,
    name: string,
    args: unknown,
    options: { signal?: AbortSignal | undefined; onUpdate?: ((partial: ToolOutcome["result"]) => void) | undefined } = {},
  ): Promise<ToolOutcome & { toolCall: ToolCall }> {
    const scope = this.#scopes.get(parentId) ?? { record: new CallRecord(), next: 1, holdsQueue: false };
    this.#scopes.set(parentId, scope);
    const call: ToolCall = { type: "toolCall", id: `${parentId}/${scope.next++}`, name, arguments: (args ?? {}) as ToolCall["arguments"] };
    const step = { toolCallId: call.id, toolName: name, parentToolCallId: parentId };
    const nested = scope.record.start(call);
    const startedAt = performance.now();
    await this.#host.step({ type: "tool_execution_start", ...step, args: call.arguments });
    const alone = !scope.holdsQueue && this.#host.tool(name)?.executionMode === "sequential";
    const { promise: done, resolve: release } = Promise.withResolvers<void>();
    if (alone) {
      const before = this.#queue;
      this.#queue = done;
      await before;
    }
    this.#scopes.set(call.id, { record: scope.record, next: 1, holdsQueue: scope.holdsQueue || alone });
    let outcome: ToolOutcome;
    try {
      outcome = await this.#host.run(call, parentId, options.signal, async (partialResult) => {
        options.onUpdate?.(partialResult);
        await this.#host.step({ type: "tool_execution_update", ...step, args: call.arguments, partialResult });
      });
    } finally {
      this.#scopes.delete(call.id);
      release();
    }
    scope.record.finish(nested, outcome, startedAt);
    const { result, isError, durationMs } = outcome;
    await this.#host.step({ type: "tool_execution_end", ...step, result, isError, ...(durationMs === undefined ? {} : { durationMs }) });
    return { toolCall: call, ...outcome };
  }

  /** What was called under a call of the model, now that it has its result. */
  take(callId: string): { calls: NestedCalls | undefined; usage: Usage | undefined } {
    const record = this.#scopes.get(callId)?.record;
    this.#scopes.delete(callId);
    return { calls: record?.calls, usage: record?.usage };
  }

  clear(): void {
    this.#scopes.clear();
  }
}
