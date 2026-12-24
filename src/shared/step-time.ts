// How long a step of a turn took, worked out once on the server from what is stored before it: a tool call from its
// measured time or its two stored times, a thought from the time its message took and how much of the message it is.

export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How long one tool call took: the measured time when it is within a day (0 counts), otherwise from the message that
 * called it to its result. A fallback under 100 ms (two stored times that say nothing) or over a day gives none.
 */
export function toolDurationMs(measuredMs: number | undefined, calledAt: number | undefined, resultAt: number | undefined): number | undefined {
  if (measuredMs !== undefined && measuredMs >= 0 && measuredMs <= DAY_MS) return measuredMs;
  if (calledAt === undefined || resultAt === undefined || !(resultAt >= calledAt)) return undefined;
  const diff = resultAt - calledAt;
  return Number.isFinite(diff) && diff >= 100 && diff <= DAY_MS ? Math.trunc(diff) : undefined;
}

/**
 * The part of a message that is thought, by what was written: a message's time also covers writing what follows the
 * thought (a whole file for a write, a long command). `written` is the length of everything in the message, thought
 * included.
 */
export function thoughtShare(thought: number, written: number): number {
  return written > 0 && thought > 0 ? Math.min(1, thought / written) : 0;
}

/**
 * How long a message's thinking took: the time from the entry stored before it to the message, by the thought's share
 * of it. None when either time is missing, the message came first or over a day later, or it comes to nothing.
 */
export function thinkingDurationMs(previousAt: number | undefined, at: number | undefined, share: number): number | undefined {
  if (previousAt === undefined || at === undefined || !(at >= previousAt)) return undefined;
  const gap = at - previousAt;
  if (!Number.isFinite(gap) || gap > DAY_MS) return undefined;
  const ms = Math.round(gap * share);
  return ms > 0 ? ms : undefined;
}
