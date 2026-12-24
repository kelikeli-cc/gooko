// What a conversation's history panel is looking at, and the days it groups and filters by. Days are the person's own.
import type { ConversationRecord, RecordKind } from "../../../../../src/protocol.ts";
import { parseDay } from "../../days.ts";

export interface HistorySearch {
  readonly kind: RecordKind;
  readonly query: string;
  /** Only this day (`2026-11-20`). */
  readonly day?: string;
}

export const EMPTY_SEARCH: HistorySearch = { kind: "message", query: "" };

export const isNarrowed = ({ query, day }: HistorySearch): boolean => query.trim() !== "" || day !== undefined;

/** The day's first moment and the next day's, by this computer's calendar (a day of 23 or 25 hours too). */
export function daySpan(day: string): { readonly sinceMs: number; readonly untilMs: number } | undefined {
  const since = parseDay(day);
  return since && { sinceMs: since.getTime(), untilMs: new Date(since.getFullYear(), since.getMonth(), since.getDate() + 1).getTime() };
}

/** Records under the month they are from, in the order they came. */
export function byMonth<T extends ConversationRecord>(records: readonly T[]): { readonly month: number; readonly records: readonly T[] }[] {
  const groups: { month: number; records: T[] }[] = [];
  for (const record of records) {
    const at = new Date(record.timestampMs);
    const month = new Date(at.getFullYear(), at.getMonth()).getTime();
    const last = groups.at(-1);
    if (last?.month === month) last.records.push(record);
    else groups.push({ month, records: [record] });
  }
  return groups;
}
