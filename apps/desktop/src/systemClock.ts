// How this Mac writes a clock time and which day starts its week, and clock times written that way. The interface
// language decides the words (AM/PM or 上午/下午, weekday names); the Mac decides 12 or 24 hours and the first day of
// the week (System Settings, General, Language & Region). The main process reads the Mac's settings
// (electron/system-clock.ts); the window keeps them (clock.ts). No DOM: tested from Node (test/desktop-clock.test.ts).

export type HourCycle = "h12" | "h23";

export interface SystemClock {
  readonly hourCycle: HourCycle;
  /** The day a week starts on, Sunday 0 (as `Date#getDay`). */
  readonly firstDay: number;
}

/** What macOS says about the clock, as the main process reads it. */
export interface MacClockSettings {
  /** `app.getSystemLocale()`: the Mac's language and region ("en-DE", "zh-Hans-CN", "en-US@rg=gbzzzz"). */
  readonly locale: string;
  /** `AppleICUForce24HourTime`: the "24-hour time" switch is on where the region would write 12 hours. */
  readonly force24?: boolean;
  /** `AppleICUForce12HourTime`: the switch is off where the region would write 24 hours. */
  readonly force12?: boolean;
  /** `AppleFirstWeekday`'s `gregorian` entry, Sunday 1 to Saturday 7: a first day picked by hand. */
  readonly firstWeekday?: number;
}

/** A week as `Intl.Locale` gives it: days Monday 1 to Sunday 7. */
type WeekInfo = { readonly firstDay: number; readonly weekend?: readonly number[] };
type WeekLocale = Intl.Locale & { getWeekInfo?(): WeekInfo; readonly weekInfo?: WeekInfo };

/** ICU keywords of a macOS locale identifier ("@fw=mon;hours=h23") as their BCP 47 `-u-` keys; `rg` is read apart. */
const ICU_KEYS: Record<string, string> = { fw: "fw", hours: "hc" };

/**
 * A macOS or BCP 47 locale identifier as an `Intl.Locale`; English when it is not one. A region set apart from the
 * language ("en_US@rg=gbzzzz": English, formats of the United Kingdom) becomes the locale's region.
 */
function toLocale(identifier: string): WeekLocale {
  const [base = "", keywords = ""] = identifier.replace(/_/g, "-").split("@");
  const pairs = keywords.split(";").map((pair) => pair.split("=").map((part) => part.trim().toLowerCase()));
  const region = pairs
    .find(([key]) => key === "rg")?.[1]
    ?.slice(0, 2)
    .toUpperCase();
  const extension = pairs.flatMap(([key = "", value = ""]) => (ICU_KEYS[key] && value ? [`${ICU_KEYS[key]}-${value}`] : []));
  for (const tag of [extension.length ? `${base}-u-${extension.join("-")}` : base, base]) {
    try {
      return new Intl.Locale(tag, region && /^[A-Z]{2}$/.test(region) ? { region } : {}) as WeekLocale;
    } catch {
      // The next, plainer form.
    }
  }
  return new Intl.Locale("en") as WeekLocale;
}

/** What a locale alone says ("en-US": 12 hours, Sunday; "en-GB": 24 hours, Monday); Monday when it says no first day. */
export function localeClock(identifier: string): SystemClock {
  const locale = toLocale(identifier);
  const cycle = new Intl.DateTimeFormat(locale.toString(), { hour: "numeric" }).resolvedOptions().hourCycle;
  const week = locale.getWeekInfo?.() ?? locale.weekInfo;
  return { hourCycle: cycle === "h11" || cycle === "h12" ? "h12" : "h23", firstDay: week ? week.firstDay % 7 : 1 };
}

/**
 * The day a working week starts on, Sunday 0: the first day after the region's weekend. Monday where the weekend is
 * Saturday and Sunday (also where the calendar starts its weeks on Sunday, as in the United States), Sunday where it is
 * Friday and Saturday; Monday when the locale does not say.
 */
export function workWeekStart(identifier: string): number {
  const locale = toLocale(identifier);
  const weekend = (locale.getWeekInfo?.() ?? locale.weekInfo)?.weekend;
  if (!weekend?.length) return 1;
  const off = new Set(weekend.map((day) => day % 7));
  for (let day = 0; day < 7; day += 1) if (!off.has(day) && off.has((day + 6) % 7)) return day;
  return 1;
}

/** This Mac's clock: its region's, unless the 24-hour switch or the first day of the week was set by hand. */
export function macClock(settings: MacClockSettings): SystemClock {
  const region = localeClock(settings.locale);
  const weekday = settings.firstWeekday;
  return {
    hourCycle: settings.force24 ? "h23" : settings.force12 ? "h12" : region.hourCycle,
    firstDay: weekday !== undefined && Number.isInteger(weekday) && weekday >= 1 && weekday <= 7 ? weekday - 1 : region.firstDay,
  };
}

/** The `Intl.DateTimeFormat` options of a clock time ("15:05", "3:05 PM"), for a format that also writes a date. */
export const clockOptions = (hourCycle: HourCycle): Intl.DateTimeFormatOptions => ({
  hour: hourCycle === "h23" ? "2-digit" : "numeric",
  minute: "2-digit",
  hourCycle,
});

const formats = new Map<string, Intl.DateTimeFormat>();

/** A clock time as a person reads it, in `locale`'s words: "15:05", "3:05 PM", "下午3:05". */
export function formatClock(at: number | Date, locale: string, hourCycle: HourCycle): string {
  const key = `${locale}|${hourCycle}`;
  let format = formats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, clockOptions(hourCycle));
    formats.set(key, format);
  }
  return format.format(at);
}

/** A stored "HH:MM" (a setting, a schedule's time of day) as a person reads it; anything else as it is. */
export function formatClockValue(value: string, locale: string, hourCycle: HourCycle): string {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  return match ? formatClock(new Date(2000, 0, 1, Number(match[1]), Number(match[2])), locale, hourCycle) : value;
}

/** The days of a week in order from `firstDay`, Sunday 0. */
export const weekDays = (firstDay: number): number[] => Array.from({ length: 7 }, (_, i) => (firstDay + i) % 7);
