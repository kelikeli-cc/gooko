// What the live process timeline says besides its rows: the line under it (what is being thought or worked on) and
// the last output line under a running tool's own row. Pure, so Node unit tests cover every case.

import { thoughtLine } from "./turnFolding.ts";

/** A running tool shows its output under its row only after this long: most commands end sooner and must not flash. */
export const TOOL_TAIL_DELAY_MS = 1000;

interface TailStep {
  readonly status: "running" | "success" | "error";
  readonly startedAt?: number;
  readonly tail?: string;
}

/** The line under a running tool's row: its latest output line, once it has run for a second. */
export function toolTailLine(step: TailStep, now: number): string | undefined {
  if (step.status !== "running" || step.startedAt === undefined || now - step.startedAt < TOOL_TAIL_DELAY_MS) return undefined;
  const lines = step.tail?.trimEnd().split(/\r?\n|\r/);
  return lines?.[lines.length - 1]?.trim() || undefined;
}

type StatusStep =
  | { readonly kind: "thinking"; readonly text: string; readonly streaming?: boolean; readonly startedAt?: number }
  | { readonly kind: "tool"; readonly status: "running" | "success" | "error"; readonly thought?: { readonly text: string } }
  | { readonly kind: "narration" | "trigger" };

export type ProcessStatus =
  /** What the thought is about: its heading or first sentence. */
  | { readonly kind: "thought"; readonly text: string }
  /** Thinking with nothing to quote yet; `forMs` once it has lasted a second. */
  | { readonly kind: "thinking"; readonly forMs?: number };

/**
 * What the turn is working on between thoughts: the heading of the thought its running tools came from, or with none
 * running, of the thought before the tools that just finished (the next message has not started). That thought is
 * folded into a tool's row (`foldThoughts`) or is the thinking step right before the tools. Nothing when narration
 * stands between (that thought is a row of its own) or comes last.
 */
function workingOn(steps: readonly StatusStep[]): string | undefined {
  let at = steps.length - 1;
  const running = steps.findLastIndex((step) => step.kind === "tool" && step.status === "running");
  if (running >= 0) at = running;
  else if (steps[at]?.kind !== "tool") return undefined;
  for (; at >= 0; at--) {
    const step = steps[at]!;
    if (step.kind === "thinking") return thoughtLine(step.text) || undefined;
    if (step.kind !== "tool") return undefined;
    if (step.thought) return thoughtLine(step.thought.text) || undefined;
  }
  return undefined;
}

/**
 * The line under the timeline, for the whole live turn: what is being thought, else what the tools are for (the
 * thought before them). Never a tool's label or output (those are its row), and never narration (already a row).
 * `indicator`: a retry, compaction or stopped note is shown instead, so the line is not.
 */
export function processStatus(steps: readonly StatusStep[], active: boolean, now: number, indicator = false): ProcessStatus | undefined {
  if (indicator) return undefined;
  const live = steps.find((step) => step.kind === "thinking" && step.streaming === true);
  if (live?.kind === "thinking") {
    // The thought's heading or first sentence once there is one; how long until then.
    const text = thoughtLine(live.text, 80, true);
    if (text) return { kind: "thought", text };
    const forMs = live.startedAt === undefined ? 0 : now - live.startedAt;
    return forMs >= 1000 ? { kind: "thinking", forMs } : { kind: "thinking" };
  }
  const last = steps[steps.length - 1];
  if (last?.kind === "thinking" && active) {
    // Thought through, writing the next step: still what it is about.
    const text = thoughtLine(last.text);
    return text ? { kind: "thought", text } : { kind: "thinking" };
  }
  const text = active ? workingOn(steps) : undefined;
  return text ? { kind: "thought", text } : undefined;
}

/**
 * Whether the line's slot is laid out under the timeline: while the turn is live and the timeline open, from the first
 * thought among its steps on. All the line says comes from a thought, so steps without one leave no empty line; and
 * once there is one the slot stays, so the conversation grows by that line once and never moves as its words change.
 */
export function statusSlot(live: boolean, open: boolean, steps: readonly StatusStep[]): boolean {
  return live && open && steps.some((step) => step.kind === "thinking" || (step.kind === "tool" && step.thought !== undefined));
}
