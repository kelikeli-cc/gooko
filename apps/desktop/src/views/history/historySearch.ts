// What a conversation's history panel is looking at, and the days it groups and filters by. Days are the person's own.
import type { ConversationRecord, RecordKind } from "../../../../../src/protocol.ts";

export interface HistorySearch {
  readonly kind: RecordKind;
  readonly query: string;
  /** Only this day, as a date input writes it (`2026-11-20`). */
  readonly day?: string;
}

export const EMPTY_SEARCH: HistorySearch = { kind: "message", query: "" };

export const isNarrowed = ({ query, day }: HistorySearch): boolean => query.trim() !== "" || day !== undefined;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The day's first moment and the next day's, by this computer's calendar (a day of 23 or 25 hours too). */
export function daySpan(day: string): { readonly sinceMs: number; readonly untilMs: number } | undefined {
  const [, year, month, date] = (DAY.exec(day) ?? []).map(Number);
  if (!year || !month || !date) return undefined;
  return { sinceMs: new Date(year, month - 1, date).getTime(), untilMs: new Date(year, month - 1, date + 1).getTime() };
}

/** Today as a date input writes it: the last day there is anything to look for. */
export function dayOf(at: number): string {
  const date = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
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
