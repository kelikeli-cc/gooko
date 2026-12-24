// Calendar days as text, "2026-12-24", in this computer's own time: what a day picker holds, and the arithmetic behind
// it. Text of this form sorts by time, so days compare with < and >. No DOM: tested from Node (test/desktop-days.test.ts).

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (n: number) => String(n).padStart(2, "0");
const write = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** The day a moment falls on. */
export const dayOf = (at: number): string => write(new Date(at));

/** A day's first moment; none when it is not a day. */
export function parseDay(day: string): Date | undefined {
  const [, year, month, date] = (DAY.exec(day) ?? []).map(Number);
  return year && month && date ? new Date(year, month - 1, date) : undefined;
}

const parts = (day: string): [year: number, month: number, date: number] => {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  return [year, month - 1, date];
};

export function addDays(day: string, days: number): string {
  const [year, month, date] = parts(day);
  return write(new Date(year, month, date + days));
}

/** The same date in another month, or that month's last day when it is shorter (31 January, then 28 February). */
export function addMonths(day: string, months: number): string {
  const [year, month, date] = parts(day);
  const last = new Date(year, month + months + 1, 0).getDate();
  return write(new Date(year, month + months, Math.min(date, last)));
}

/** The weeks of the month `day` is in, each starting on `firstDay` (Sunday 0); a place outside the month is empty. */
export function monthWeeks(day: string, firstDay: number): (string | undefined)[][] {
  const [year, month] = parts(day);
  const blanks = (new Date(year, month, 1).getDay() - firstDay + 7) % 7;
  const length = new Date(year, month + 1, 0).getDate();
  return Array.from({ length: Math.ceil((blanks + length) / 7) }, (_, week) =>
    Array.from({ length: 7 }, (_, place) => {
      const date = week * 7 + place - blanks + 1;
      return date >= 1 && date <= length ? `${day.slice(0, 7)}-${pad(date)}` : undefined;
    }),
  );
}
