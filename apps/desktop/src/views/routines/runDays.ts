// The last days of a person's routines, a column a day in this Mac's time.
import type { ScheduleHistoryRun } from "../../../../../src/protocol.ts";

export const DAYS = 30;

export interface RunDay {
  /** Its midnight. */
  readonly start: number;
  readonly runs: number;
  /** The runs that failed or were blocked, earliest first. */
  readonly amiss: readonly ScheduleHistoryRun[];
}

/** The midnights of the last days, today's last. By the calendar: a day the clocks change is 23 or 25 hours long. */
export function lastDays(now: number): number[] {
  const today = new Date(now);
  return Array.from({ length: DAYS }, (_, i) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - (DAYS - 1 - i)).getTime());
}

export function runDays(runs: readonly ScheduleHistoryRun[], now: number): RunDay[] {
  const starts = lastDays(now);
  return starts.map((start, i) => {
    const its = runs.filter(({ at }) => at >= start && at < (starts[i + 1] ?? Number.POSITIVE_INFINITY));
    return { start, runs: its.length, amiss: its.filter((run) => run.amiss) };
  });
}
