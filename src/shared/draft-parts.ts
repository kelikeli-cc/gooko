// What is streaming now, as the parts of a stored message (`AssistantPart`): thoughts and text in the order the model
// writes them, and each running tool as a `tool_call` where it started. The server keeps one per run for snapshots and
// the desktop app keeps its own from the same `live` events, so both change it here.

import type { ToolStep } from "./tool-step.ts";

/** A tool running now: the stored call's shape, with when it started. `args` are cut for the wire; `step` was worked out from the whole of them. */
export interface DraftToolCall {
  readonly type: "tool_call";
  readonly callId: string;
  readonly name: string;
  readonly args: unknown;
  readonly step: ToolStep;
  readonly startedAt: number;
  /** Last line it printed so far. */
  readonly tail?: string;
}

export type DraftPart =
  | {
      readonly type: "text" | "thinking";
      readonly text: string;
      /** The part finished (a thought over while the answer streams). */
      readonly done?: boolean;
    }
  | DraftToolCall;

/** The parts once the message being streamed is over or stored: the tools still running, where they were. */
export function runningParts(parts: readonly DraftPart[]): readonly DraftPart[] {
  return parts.some((part) => part.type !== "tool_call") ? parts.filter((part) => part.type === "tool_call") : parts;
}

/** More blocks than any message has: a block index beyond it is not one (filling the gap up to it would never end well). */
const MAX_BLOCKS = 1024;

/** Whether `index` can be the place of a block in a message being written. */
export const isBlockIndex = (index: unknown): index is number => typeof index === "number" && Number.isInteger(index) && index >= 0 && index < MAX_BLOCKS;

/**
 * The parts after one streamed change to the message's block `contentIndex`. A running tool is no block of the message
 * being written, so the blocks are counted without them; a block the stream skipped (a tool call being written) is an
 * empty text. Every other part stays the same object; an index that is none changes nothing.
 */
export function streamedParts(
  parts: readonly DraftPart[],
  contentIndex: number,
  kind: "text" | "thinking",
  change: { readonly delta?: string; readonly content?: string; readonly ended: boolean },
): readonly DraftPart[] {
  if (!isBlockIndex(contentIndex)) return parts;
  const next = [...parts];
  let at = -1;
  let blocks = 0;
  for (let i = 0; i < next.length; i += 1) {
    if (next[i]!.type === "tool_call") continue;
    if (blocks === contentIndex) {
      at = i;
      break;
    }
    blocks += 1;
  }
  if (at < 0) {
    for (; blocks < contentIndex; blocks += 1) next.push({ type: "text", text: "" });
    at = next.length;
  }
  const before = next[at];
  const text = before && before.type !== "tool_call" ? before.text : "";
  next[at] = {
    type: kind,
    text: change.ended && typeof change.content === "string" ? change.content : text + (change.delta ?? ""),
    ...(change.ended ? { done: true } : {}),
  };
  return next;
}

/** The parts with a tool that started now, after what is there (in place when the call is already among them). */
export function startedTool(parts: readonly DraftPart[], call: DraftToolCall): readonly DraftPart[] {
  const at = parts.findIndex((part) => part.type === "tool_call" && part.callId === call.callId);
  return at < 0 ? [...parts, call] : parts.map((part, i) => (i === at ? call : part));
}

/** The parts with a running tool's last printed line; the same parts when the tool is not among them or printed nothing new. */
export function tailedTool(parts: readonly DraftPart[], callId: string, tail: string | undefined): readonly DraftPart[] {
  if (!tail) return parts;
  const at = parts.findIndex((part) => part.type === "tool_call" && part.callId === callId);
  const tool = parts[at];
  if (tool?.type !== "tool_call" || tool.tail === tail) return parts;
  return parts.map((part, i) => (i === at ? { ...tool, tail } : part));
}

/** The parts without a tool that ended. */
export function endedTool(parts: readonly DraftPart[], callId: string): readonly DraftPart[] {
  return parts.some((part) => part.type === "tool_call" && part.callId === callId)
    ? parts.filter((part) => part.type !== "tool_call" || part.callId !== callId)
    : parts;
}
