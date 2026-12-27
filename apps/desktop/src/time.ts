// "3 分钟前" / "3m ago" style times for lists, in the interface language's words and the system's region's order
// ("5 Jan" on a British Mac, "Jan 5" on an American one: regionLocale in i18n.ts).
import { systemClock } from "./clock.ts";
import { regionLocale } from "./i18n.ts";
import { clockOptions, formatClock, type HourCycle } from "./systemClock.ts";

const rtfCache = new Map<string, Intl.RelativeTimeFormat>();
const dtfCache = new Map<string, Intl.DateTimeFormat>();

const getRtf = (locale: string): Intl.RelativeTimeFormat => {
  let fmt = rtfCache.get(locale);
  if (!fmt) {
    fmt = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "narrow" });
    rtfCache.set(locale, fmt);
  }
  return fmt;
};

const getDtf = (key: string, locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => {
  const cacheKey = `${locale}:${key}`;
  let fmt = dtfCache.get(cacheKey);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale, options);
    dtfCache.set(cacheKey, fmt);
  }
  return fmt;
};

export function ago(at: number, now = Date.now()): string {
  const seconds = Math.round((at - now) / 1000);
  const format = getRtf(regionLocale());
  const abs = Math.abs(seconds);
  // Intl's "现在" reads oddly after "last active".
  if (abs < 45) return regionLocale().startsWith("zh") ? "刚刚" : format.format(0, "second");
  if (abs < 3600) return format.format(Math.round(seconds / 60), "minute");
  if (abs < 86_400) return format.format(Math.round(seconds / 3600), "hour");
  if (abs < 7 * 86_400) return format.format(Math.round(seconds / 86_400), "day");
  return shortDate(at);
}

/** Short calendar date ("11月26日" / "Nov 26") for absolute timestamps. */
export function shortDate(at: number): string {
  return getDtf("shortDate", regionLocale(), { month: "short", day: "numeric" }).format(at);
}

/** A day with its year ("2026年11月26日" / "Nov 26, 2026"). */
export function fullDate(at: number): string {
  return getDtf("ymd", regionLocale(), { year: "numeric", month: "short", day: "numeric" }).format(at);
}

/** A month with its year ("2026年11月" / "November 2026"). */
export function monthName(at: number): string {
  return getDtf("month", regionLocale(), { year: "numeric", month: "long" }).format(at);
}

/** A day as a heading, this year's without the year ("12月24日周四" / "Thu, Dec 24"). */
export function dayHeading(at: number, now = Date.now()): string {
  const year = new Date(at).getFullYear() === new Date(now).getFullYear() ? undefined : ("numeric" as const);
  return getDtf(year ? "heading-ymd" : "heading-md", regionLocale(), { year, month: "short", day: "numeric", weekday: "short" }).format(at);
}

/** The time of day alone, as this Mac writes it. */
export const clockTime = (at: number): string => formatClock(new Date(at), regionLocale(), systemClock().hourCycle);

const sameCalendarDay = (a: Date, b: Date): boolean => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/**
 * Compact timestamp shown on message hover, its clock as this Mac writes it (24 hours here):
 * - Today: "23:38"
 * - Within 6 days: "周五 22:41" / "Friday 22:41"
 * - Earlier this year: "11月20日 22:41" / "Nov 20, 22:41"
 * - Previous year: "2025年11月20日 22:41" / "Nov 20, 2025, 22:41"
 */
export function formatMessageTime(at: number, now = Date.now(), locale = regionLocale(), hourCycle: HourCycle = systemClock().hourCycle): string {
  const d = new Date(at);
  const ref = new Date(now);
  const hhmm = formatClock(d, locale, hourCycle);
  if (sameCalendarDay(d, ref)) return hhmm;
  const startOfRef = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate()).getTime();
  const startOfDate = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfRef - startOfDate) / 86_400_000);
  if (diffDays > 0 && diffDays < 7) {
    const weekday = getDtf("weekday", locale, { weekday: locale.startsWith("zh") ? "short" : "long" }).format(d);
    return `${weekday} ${hhmm}`;
  }
  const sameYear = d.getFullYear() === ref.getFullYear();
  const datePart = getDtf(sameYear ? "md" : "ymd", locale, {
    year: sameYear ? undefined : "numeric",
    month: "short",
    day: "numeric",
  }).format(d);
  return locale.startsWith("zh") ? `${datePart} ${hhmm}` : `${datePart}, ${hhmm}`;
}

/** Full localized date and time for timestamp tooltip ("Friday, 27 November 2026 at 22:41:27 GMT+8"). */
export function formatMessageTimeFull(at: number, locale = regionLocale(), hourCycle: HourCycle = systemClock().hourCycle): string {
  return getDtf(`full-${hourCycle}`, locale, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    ...clockOptions(hourCycle),
    second: "2-digit",
    timeZoneName: "short",
  }).format(at);
}

/** Token counts for people: 812, 24k, 3.1M, 52M, 2.1B. */
export function tokenAmount(tokens: number): string {
  if (tokens < 1000) return String(Math.round(tokens));
  if (tokens < 999_500) return `${Math.round(tokens / 1000)}k`;
  if (tokens < 999.5e6) return `${(tokens / 1e6).toFixed(tokens < 1e7 ? 1 : 0)}M`;
  return `${(tokens / 1e9).toFixed(1)}B`;
}

/** Dollars: $0.42, $270.50, $1,234. */
export function costAmount(dollars: number): string {
  const digits = dollars < 999.5 ? 2 : 0;
  return `$${dollars.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}
