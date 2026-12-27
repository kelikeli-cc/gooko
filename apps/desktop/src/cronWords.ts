// A cron the picker cannot express, as far as it reads as "on these days, at these times": day ranges, several days of
// a month, and every so many minutes or hours of a day.

export interface CronWords {
  /** Days of the week, Sunday 0; none: every day. */
  readonly weekDays?: readonly number[];
  /** Days of the month, as ranges ("28–31") and single days. */
  readonly monthDays?: readonly string[];
  /** "HH:MM", earliest first. */
  readonly times?: readonly string[];
  /** Or: every so many minutes from the first to the last time of the day; without them, around the clock. */
  readonly every?: { readonly minutes: number; readonly from?: string; readonly to?: string };
}

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

interface Part {
  readonly from: number;
  readonly to: number;
  readonly step: number;
}

// One field: "*", "5", "1-5", "*/15", "10-18/2", and lists of them.
function parts(field: string, min: number, max: number): Part[] | undefined {
  const out: Part[] = [];
  for (const text of field.split(",")) {
    const match = /^(?:\*|(\d{1,2})(?:-(\d{1,2}))?)(?:\/(\d{1,2}))?$/.exec(text);
    if (!match) return undefined;
    const from = match[1] === undefined ? min : Number(match[1]);
    const to = match[1] === undefined ? max : match[2] !== undefined ? Number(match[2]) : match[3] === undefined ? from : max;
    const step = Number(match[3] ?? 1);
    if (from < min || to > max || from > to || step < 1) return undefined;
    out.push({ from, to, step });
  }
  return out;
}

const values = (list: readonly Part[]): number[] =>
  [...new Set(list.flatMap(({ from, to, step }) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step)))].sort(
    (a, b) => a - b,
  );

/** The times of day: a few by name, or a steady rhythm; undefined when neither says it. */
function timesOf(minuteField: string, hourField: string): Pick<CronWords, "times" | "every"> | undefined {
  const minuteParts = parts(minuteField, 0, 59);
  const hourParts = parts(hourField, 0, 23);
  if (!minuteParts || !hourParts) return undefined;
  const at = values(hourParts).flatMap((hour) => values(minuteParts).map((minute) => hour * 60 + minute));
  if (at.length <= 3) return { times: at.map(clock) };
  const step = at[1]! - at[0]!;
  if (at.some((minute, i) => i > 0 && minute - at[i - 1]! !== step)) return at.length <= 6 ? { times: at.map(clock) } : undefined;
  // The same gap over midnight: it never stops.
  if (at[0]! + 1440 - at.at(-1)! === step) return { every: { minutes: step } };
  return { every: { minutes: step, from: clock(at[0]!), to: clock(at.at(-1)!) } };
}

export function cronWords(expr: string): CronWords | undefined {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return undefined;
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string];
  // Cron runs on either when both are given: no short words for that.
  if (month !== "*" || (dom !== "*" && dow !== "*")) return undefined;
  const times = timesOf(minute, hour);
  if (!times) return undefined;
  if (dow !== "*") {
    const days = parts(dow, 0, 7);
    return days && { ...times, weekDays: [...new Set(values(days).map((day) => day % 7))].sort((a, b) => a - b) };
  }
  if (dom === "*") return times;
  const days = parts(dom, 1, 31);
  if (!days || days.some((part) => part.step !== 1)) return undefined;
  return { ...times, monthDays: days.map(({ from, to }) => (from === to ? String(from) : `${from}–${to}`)) };
}
