// Pure cron parsing and next-run time math for routines (5-field cron via croner, one-shot, and watch schedules).

import { Cron, CronPattern } from "croner";
import { clientError } from "../client-errors.ts";
import type { ScheduleInfo } from "../protocol.ts";

/** The host's time zone, for routines that do not name one. */
export const DEFAULT_TIMEZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const DAY_MS = 24 * 3600_000;
/** How long a follow-up keeps checking when nobody said, and the longest anyone may say. */
export const WATCH_DEFAULT_DAYS = 14;
export const WATCH_MAX_DAYS = 60;

/**
 * When a follow-up that found nothing looks again: after as long as it has been looking, at least a day and at most
 * three (days 0, 1, 2, 4, 7, 10, 13 of a two-week watch). Null: that would be past its last day, so it ends.
 */
export function nextWatchCheck(schedule: Pick<ScheduleInfo, "runAt" | "untilAt">, now: number): number | null {
  const first = schedule.runAt ?? now;
  const next = now + Math.min(3 * DAY_MS, Math.max(DAY_MS, now - first));
  return schedule.untilAt !== undefined && next > schedule.untilAt ? null : next;
}

interface ParsedCron {
  readonly minutes: Set<number>;
  readonly hours: Set<number>;
  readonly doms: Set<number>;
  readonly months: Set<number>;
  readonly dows: Set<number>;
  readonly domWild: boolean;
  readonly dowWild: boolean;
}

const CRON_FIELD_MAX = [59, 23, 31, 12, 7] as const;

/** Normalizes standard 5-field cron (expanding Vixie `N/S` to `N-max/S` for croner) or `@nickname` expressions. */
function normalizeCronExpr(expr: string): string {
  const trimmed = expr.trim();
  if (trimmed.startsWith("@")) return trimmed;
  const parts = trimmed.split(/\s+/);
  if (parts.length !== 5) {
    throw clientError(
      "A cron expression has 5 fields: minute hour day month weekday (e.g. 0 10 * * 1-5, or @daily / @weekly)",
      "Cron 表达式需要 5 段：分 时 日 月 周（例如 0 10 * * 1-5，或 @daily / @weekly）",
    );
  }
  return parts
    .map((field, idx) =>
      field
        .split(",")
        .map((segment) => {
          const match = /^(\d+)\/(\d+)$/.exec(segment);
          return match ? `${match[1]}-${CRON_FIELD_MAX[idx]!}/${match[2]}` : segment;
        })
        .join(","),
    )
    .join(" ");
}

function bitmapToSet(bitmap: readonly number[], offset = 0): Set<number> {
  const out = new Set<number>();
  for (let i = 0; i < bitmap.length; i += 1) {
    if (bitmap[i]) out.add(i + offset);
  }
  return out;
}

function toCronError(expr: string, error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  const trimmed = expr.trim();
  return /invalid value|out of range/i.test(message)
    ? clientError(`Cron value out of range: ${trimmed}`, `Cron 数值超出范围：${trimmed}`, "invalid_params")
    : clientError(`Invalid cron expression: ${trimmed}`, `无效的 Cron 表达式：${trimmed}`, "invalid_params");
}

export function parseCron(expr: string): ParsedCron {
  const normalized = normalizeCronExpr(expr);
  let pattern: CronPattern;
  try {
    pattern = new CronPattern(normalized, undefined, { mode: "5-part" });
  } catch (error) {
    throw toCronError(expr, error);
  }
  return {
    minutes: bitmapToSet(pattern.minute, 0),
    hours: bitmapToSet(pattern.hour, 0),
    doms: bitmapToSet(pattern.day, 1),
    months: bitmapToSet(pattern.month, 1),
    dows: bitmapToSet(pattern.dayOfWeek, 0),
    domWild: pattern.starDOM,
    dowWild: pattern.starDOW,
  };
}

export function validateTimezone(tz: string): string {
  const trimmed = tz.trim() || DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
  } catch {
    throw clientError(`Invalid time zone: ${trimmed}`, `无效的时区：${trimmed}`, "invalid_params");
  }
  return trimmed;
}

function createCronJob(expr: string, timezone: string): Cron {
  const normalized = normalizeCronExpr(expr);
  const tz = validateTimezone(timezone);
  try {
    return new Cron(normalized, { timezone: tz, mode: "5-part", paused: true });
  } catch (error) {
    throw toCronError(expr, error);
  }
}

/** Finds the next timestamp (ms, strictly after `afterMs`) matching a 5-field cron expression (or `@nickname`) in `timezone`. */
export function nextCronTime(expr: string, timezone: string, afterMs = Date.now()): number | null {
  return createCronJob(expr, timezone).nextRun(new Date(afterMs))?.getTime() ?? null;
}

export function computeNextRun(
  schedule: Pick<ScheduleInfo, "enabled" | "kind" | "cronExpr" | "runAt" | "untilAt" | "timezone">,
  afterMs = Date.now(),
): number | null {
  if (!schedule.enabled || schedule.kind === "manual") return null;
  if (schedule.kind === "once") return schedule.runAt && schedule.runAt > afterMs ? schedule.runAt : null;
  // A follow-up's first check, or at once when that time has come (saved late, or turned back on) and its last day
  // has not. Its later checks are set as each one ends (nextWatchCheck).
  if (schedule.kind === "watch") {
    if (schedule.runAt && schedule.runAt > afterMs) return schedule.runAt;
    return schedule.untilAt !== undefined && schedule.untilAt > afterMs ? afterMs : null;
  }
  return schedule.cronExpr ? nextCronTime(schedule.cronExpr, schedule.timezone, afterMs) : null;
}

/** It will not run again by itself: a one-time routine whose time has passed, a follow-up that told its person or reached its last day. */
export function hasEnded(schedule: ScheduleInfo, now = Date.now()): boolean {
  if (schedule.enabled || schedule.lastStatus === "running") return false;
  if (schedule.kind === "once") return !schedule.runAt || schedule.runAt <= now;
  return schedule.kind === "watch" && (schedule.lastStatus === "notified" || (schedule.untilAt !== undefined && schedule.untilAt <= now));
}

/** The next few run times: for a paused routine, when it would run once turned on. Manual routines have none. */
export function upcomingRuns(schedule: ScheduleInfo, count = 3, now = Date.now()): number[] {
  if (schedule.kind === "manual") return [];
  if (schedule.kind === "once") return schedule.runAt && schedule.runAt > now ? [schedule.runAt] : [];
  if (schedule.kind === "watch") return schedule.nextRunAt !== null && schedule.nextRunAt > now ? [schedule.nextRunAt] : [];
  if (!schedule.cronExpr || count <= 0) return [];
  return createCronJob(schedule.cronExpr, schedule.timezone)
    .nextRuns(count, new Date(now))
    .map((date) => date.getTime());
}
