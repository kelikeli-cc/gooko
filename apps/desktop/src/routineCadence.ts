// A routine's schedule as people pick and read it (every day at 9:45, weekdays, Mondays…), to and from the server's
// cron / once / manual / watch (a follow-up). Cron the picker cannot express stays as written under "custom".
import type { ScheduleInfo } from "../../../src/protocol.ts";
import { type CronWords, cronWords } from "./cronWords.ts";
import { dayOf, parseDay } from "./days.ts";
import { formatClock, formatClockValue, type SystemClock, weekDays } from "./systemClock.ts";

export type Frequency = "daily" | "weekdays" | "weekly" | "monthly" | "once" | "watch" | "manual" | "custom";

export interface CadenceForm {
  readonly frequency: Frequency;
  /** Time as typed, normalized to "HH:MM" when valid and settled. */
  readonly time: string;
  /** Days of the week, Sunday 0. */
  readonly days: readonly number[];
  readonly monthDay: number;
  /** A day and a time ("2026-12-24T09:30"): when a one-time routine runs, a follow-up's first check. */
  readonly runAt: string;
  /** A follow-up's last day. */
  readonly until: string;
  readonly cron: string;
}

type CadenceFields = Pick<ScheduleInfo, "kind" | "cronExpr" | "runAt" | "untilAt">;

/** How long a follow-up keeps looking unless told (the server's default). */
const WATCH_DAYS = 14;

const pad = (n: number) => String(n).padStart(2, "0");
/** A moment as a day and a time in this computer's own time. */
const dayAndTime = (ms: number) => {
  const d = new Date(ms);
  return `${dayOf(ms)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** The moment of a day and a time, which may be as typed ("2026-12-24T930"); none when either is not one. */
export function momentOf(dayAndTime: string): number | undefined {
  const [day = "", time = ""] = dayAndTime.split("T");
  const [hour, minute] = (parseClock(time) ?? "").split(":").map(Number);
  return minute === undefined ? undefined : parseDay(day)?.setHours(hour!, minute);
}

const WHOLE = /^\d{1,2}$/;
/** Before or after noon, as a 12-hour clock writes it in English or Chinese. */
const MERIDIEM = /a\.?m\.?|p\.?m\.?|上午|下午|凌晨|早上|中午|晚上/i;
const AFTER_NOON = /^(?:p|下午|中午|晚上)/i;

/**
 * A typed time of day as "HH:MM": "9", "930", "9:30", "21.15", "0945", and on a 12-hour clock "9:30 PM", "930pm",
 * "下午3:05"; undefined when it is not one.
 */
export function parseClock(text: string): string | undefined {
  const marker = MERIDIEM.exec(text)?.[0];
  const raw = text.replace(MERIDIEM, "").trim().replace(/[.：]/g, ":");
  const match = /^(\d{1,2})(?::?(\d{2}))?$/.exec(raw);
  if (!match) return undefined;
  let hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  if (marker) {
    if (hour < 1 || hour > 12) return undefined;
    hour = (hour % 12) + (AFTER_NOON.test(marker) ? 12 : 0);
  }
  return hour <= 23 && minute <= 59 ? `${pad(hour)}:${pad(minute)}` : undefined;
}

/** `time` moved by `minutes`, around the clock. */
export function shiftClock(time: string, minutes: number): string {
  const [h = 0, m = 0] = time.split(":").map(Number);
  const total = (((h * 60 + m + minutes) % 1440) + 1440) % 1440;
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

type ReadCron = Pick<CadenceForm, "frequency" | "days" | "monthDay"> & { /** "HH:MM", earliest first. */ readonly times: readonly string[] };

/** The simple shapes of a 5-field cron, at one or several hours, or undefined when it needs the raw expression. */
function readCron(expr: string): ReadCron | undefined {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return undefined;
  const [minute, hour, dom, month, dow] = parts as [string, string, string, string, string];
  const hours = hour.split(",");
  if (!WHOLE.test(minute) || Number(minute) > 59 || month !== "*") return undefined;
  if (!hours.every((h) => WHOLE.test(h) && Number(h) <= 23)) return undefined;
  const times = [...new Set(hours.map((h) => `${pad(Number(h))}:${pad(Number(minute))}`))].sort();
  const base = { times, days: [] as number[], monthDay: 1 };
  if (dom === "*" && dow === "*") return { ...base, frequency: "daily" };
  if (dom === "*" && dow === "1-5") return { ...base, frequency: "weekdays", days: [1, 2, 3, 4, 5] };
  if (dom === "*" && /^\d(,\d)*$/.test(dow)) {
    const days = [...new Set(dow.split(",").map((d) => Number(d) % 7))].sort((a, b) => a - b);
    return days.every((d) => d >= 0 && d <= 6) ? { ...base, frequency: "weekly", days } : undefined;
  }
  if (WHOLE.test(dom) && dow === "*" && Number(dom) >= 1 && Number(dom) <= 31) return { ...base, frequency: "monthly", monthDay: Number(dom) };
  return undefined;
}

export function cadenceForm(schedule: CadenceFields | undefined, now = Date.now()): CadenceForm {
  const form: CadenceForm = {
    frequency: "weekdays",
    time: "09:00",
    days: [1],
    monthDay: 1,
    runAt: dayAndTime(schedule?.runAt ?? now + 3_600_000),
    until: dayOf(schedule?.untilAt ?? (schedule?.runAt ?? now) + WATCH_DAYS * 86_400_000),
    cron: schedule?.cronExpr ?? "0 9 * * 1-5",
  };
  if (!schedule) return form;
  if (schedule.kind === "once") return { ...form, frequency: "once" };
  if (schedule.kind === "watch") return { ...form, frequency: "watch" };
  if (schedule.kind === "manual") return { ...form, frequency: "manual" };
  const read = schedule.cronExpr ? readCron(schedule.cronExpr) : undefined;
  // The picker has one time of day: several stay as written.
  if (read?.times.length !== 1) return { ...form, frequency: "custom" };
  return { ...form, frequency: read.frequency, time: read.times[0]!, days: read.days.length ? read.days : form.days, monthDay: read.monthDay };
}

/** A one-time routine set to a time that is over; one that has run (`saved`) may keep its time, to be renamed. */
export function neverRuns(form: CadenceForm, saved: CadenceFields | undefined, now = Date.now()): boolean {
  if (form.frequency !== "once" || (saved?.kind === "once" && form.runAt === cadenceForm(saved).runAt)) return false;
  const at = momentOf(form.runAt);
  return at !== undefined && at <= now;
}

export function cadenceUsesClock(frequency: Frequency): boolean {
  return frequency === "daily" || frequency === "weekdays" || frequency === "weekly" || frequency === "monthly";
}

/** The server fields for a picked schedule, or undefined for an invalid time of day. */
export function cadenceFields(form: CadenceForm): CadenceFields | undefined {
  const time = parseClock(form.time);
  if (cadenceUsesClock(form.frequency) && time === undefined) return undefined;
  const [hour, minute] = (time ?? "").split(":");
  const at = `${Number(minute)} ${Number(hour)}`;
  switch (form.frequency) {
    case "daily":
      return { kind: "cron", cronExpr: `${at} * * *` };
    case "weekdays":
      return { kind: "cron", cronExpr: `${at} * * 1-5` };
    case "weekly":
      return { kind: "cron", cronExpr: `${at} * * ${[...form.days].sort((a, b) => a - b).join(",") || "1"}` };
    case "monthly":
      return { kind: "cron", cronExpr: `${at} ${form.monthDay} * *` };
    case "once":
      return { kind: "once", runAt: momentOf(form.runAt) };
    case "watch":
      // Through the end of its last day, this Mac's time.
      return { kind: "watch", runAt: momentOf(form.runAt), untilAt: momentOf(`${form.until}T23:59`) };
    case "manual":
      return { kind: "manual" };
    default:
      return { kind: "cron", cronExpr: form.cron.trim() };
  }
}

export interface CadenceLabels {
  readonly daily: (time: string) => string;
  readonly weekdays: (time: string) => string;
  readonly weekly: (days: string, time: string) => string;
  readonly monthly: (day: string, time: string) => string;
  readonly once: (time: string) => string;
  readonly watch: (until: string) => string;
  readonly manual: string;
  /** "Every 15 min", "Every hour". */
  readonly every: (minutes: number) => string;
  /** "10:00–18:45, every 15 min". */
  readonly between: (from: string, to: string, every: string) => string;
  /** Several days or times of day, one after another. */
  readonly list: (items: readonly string[]) => string;
}

/** Short weekday names in the interface language, Sunday 0. */
export const weekdayNames = (locale: string): string[] =>
  Array.from({ length: 7 }, (_, day) => new Intl.DateTimeFormat(locale, { weekday: "short" }).format(new Date(2024, 0, 7 + day)));

/** A day as its region writes it in numbers: "12/20" in the United States and China, "20/12" in Britain. */
const monthDay = (at: Date, locale: string) => new Intl.DateTimeFormat(locale, { month: "2-digit", day: "2-digit" }).format(at);

/**
 * How a routine's schedule reads: "工作日 10:00", "每天 11:10、15:10", "每周一、周三 09:00", "Weekdays 10:00 AM", "每天
 * 10:00–18:45，每 15 分钟"; cron without such words as written.
 * Its clock and the order of its days are this Mac's.
 */
export function describeCadence(schedule: CadenceFields, labels: CadenceLabels, locale: string, clock: SystemClock): string {
  if (schedule.kind === "manual") return labels.manual;
  if (schedule.kind === "once") {
    const at = schedule.runAt ? new Date(schedule.runAt) : undefined;
    return labels.once(at ? `${monthDay(at, locale)} ${formatClock(at, locale, clock.hourCycle)}` : "");
  }
  if (schedule.kind === "watch") {
    const until = schedule.untilAt ? new Date(schedule.untilAt) : undefined;
    return labels.watch(until ? monthDay(until, locale) : "");
  }
  const read: CronWords | undefined = cronWords(schedule.cronExpr ?? "");
  if (!read) return schedule.cronExpr ?? "";
  const { every, times = [], weekDays: days, monthDays } = read;
  const at = (value: string) => formatClockValue(value, locale, clock.hourCycle);
  const rhythm = every && labels.every(every.minutes);
  const time = rhythm === undefined ? labels.list(times.map(at)) : every?.from && every.to ? labels.between(at(every.from), at(every.to), rhythm) : rhythm;
  if (monthDays) return labels.monthly(labels.list(monthDays), time);
  // "Every 15 min" says every day already.
  if (!days || days.length === 7) return time === rhythm ? time.charAt(0).toUpperCase() + time.slice(1) : labels.daily(time);
  if (days.join() === "1,2,3,4,5") return labels.weekdays(time);
  const names = weekdayNames(locale);
  // In the order this Mac's week runs.
  const ordered = weekDays(clock.firstDay).filter((day) => days.includes(day));
  return labels.weekly(labels.list(ordered.map((d) => names[d]!)), time);
}

/** Every time zone this system knows, as IANA names ("UTC" first, which the list leaves out). */
const allZones = (): string[] => {
  try {
    return ["UTC", ...Intl.supportedValuesOf("timeZone").filter((zone) => zone !== "UTC")];
  } catch {
    return ["UTC"];
  }
};

const canonicalZones = new Map<string, string>();
/** A zone's canonical name ("Asia/Kolkata" and "Asia/Calcutta" are one zone); the name itself when it is not one. */
const canonicalZone = (zone: string): string => {
  let name = canonicalZones.get(zone);
  if (name === undefined) {
    try {
      name = new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone;
    } catch {
      name = zone;
    }
    canonicalZones.set(zone, name);
  }
  return name;
};

// Kept: the whole list is some 400 zones, two formats each, and the picker asks again as it opens.
const zoneNameFormats = new Map<string, Intl.DateTimeFormat>();
const zoneName = (locale: string, zone: string, style: "longGeneric" | "shortOffset", now: number): string => {
  const key = `${locale}|${zone}|${style}`;
  let format = zoneNameFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: style });
    zoneNameFormats.set(key, format);
  }
  return format.formatToParts(now).find((p) => p.type === "timeZoneName")?.value ?? "";
};

/**
 * Timezones to pick from: this Mac's, the routine's own, then every other one the system knows; named and with their
 * UTC offset. A zone already listed under another of its names is not listed again.
 */
export function timezoneOptions(locale: string, device: string, current: string, now = Date.now()): { value: string; label: string; description: string }[] {
  const seen = new Set<string>();
  const zones = [device, current, ...allZones()].filter((zone) => {
    if (!zone) return false;
    const key = canonicalZone(zone);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return zones.flatMap((zone) => {
    try {
      const part = (style: "longGeneric" | "shortOffset") => zoneName(locale, zone, style, now);
      if (zone === "UTC") return [{ value: zone, label: "UTC", description: zone }];
      const offset = part("shortOffset").replace(/^GMT$/, "GMT+0").replace(/^GMT/, "UTC");
      return [{ value: zone, label: `${part("longGeneric") || zone} (${offset})`, description: zone }];
    } catch {
      return [];
    }
  });
}
