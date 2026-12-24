// The calls a tool made itself (a codemode script's, a subagent's), as the result of the calling tool keeps them: each
// shows as a step under it. Durable has them while the caller runs; this is what stays.
import type { Usage } from "@earendil-works/pi-ai";
import type { NestedToolSlot } from "@earendil-works/pi-durable";
import { isWithinScripts } from "./durable-tools.ts";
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

type NestedCalls = NonNullable<ToolExtras["nestedCalls"]>;
type NestedCall = NestedCalls["calls"][number];

/** What of `slots` is kept: all calls up to a number, and their arguments as long as they are not too much. */
export function nestedCallsOf(slots: readonly NestedToolSlot[]): NestedCalls | undefined {
  const made = slots.filter(({ name }) => !isWithinScripts(name));
  if (made.length === 0) return undefined;
  let bytes = 0;
  let complete = made.length <= MAX_CALLS;
  const calls = made.slice(0, MAX_CALLS).map(({ callId, name, arguments: args, summary }): NestedCall => {
    const size = Buffer.byteLength(JSON.stringify(args));
    const fits = size <= MAX_CALL_BYTES && bytes + size <= MAX_TOTAL_BYTES;
    if (fits) bytes += size;
    if (!fits || !summary) complete = false;
    const { isError, durationMs, error } = summary ?? {};
    return {
      id: callId,
      name,
      ...(fits ? { arguments: args } : { argumentsBytes: size }),
      status: summary ? (isError ? "error" : "ok") : "unfinished",
      ...(durationMs === undefined ? {} : { durationMs }),
      ...(error ? { error } : {}),
    };
  });
  return { calls, complete };
}

export function usageOf(slots: readonly NestedToolSlot[]): Usage | undefined {
  const usages = slots.flatMap(({ summary }) => (summary?.usage ? [summary.usage as Usage] : []));
  return usages.length > 0 ? usages.reduce(combineUsage) : undefined;
}
