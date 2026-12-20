// Pure 24-hour geometry helpers for QuietHoursBar so unit tests run directly in Node without a window.

const MINUTES_PER_DAY = 24 * 60;
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export interface QuietSegment {
  /** Left edge in percentage of the 24-hour bar (0–100). */
  readonly leftPct: number;
  /** Width in percentage of the 24-hour bar (0–100). */
  readonly widthPct: number;
}

export function parseClockMinutes(hhmm: string): number | undefined {
  const match = HHMM_RE.exec(hhmm.trim());
  if (!match) return undefined;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Splits a quiet-hours window into 1 segment (daytime, or overnight ending cleanly at 00:00) or 2 segments
 * (overnight wrapping past midnight). Returns an empty list when start/end are invalid or equal.
 */
export function quietHoursSegments(start: string, end: string): QuietSegment[] {
  const s = parseClockMinutes(start);
  const e = parseClockMinutes(end);
  if (s === undefined || e === undefined || s === e) return [];
  if (s < e) {
    return [{ leftPct: (s / MINUTES_PER_DAY) * 100, widthPct: ((e - s) / MINUTES_PER_DAY) * 100 }];
  }
  const segments: QuietSegment[] = [];
  if (e > 0) segments.push({ leftPct: 0, widthPct: (e / MINUTES_PER_DAY) * 100 });
  segments.push({ leftPct: (s / MINUTES_PER_DAY) * 100, widthPct: ((MINUTES_PER_DAY - s) / MINUTES_PER_DAY) * 100 });
  return segments;
}

/** Position of `now` on the 24-hour bar (0–100%). */
export function quietHoursNowPct(now: Date = new Date()): number {
  const minutes = now.getHours() * 60 + now.getMinutes();
  return (minutes / MINUTES_PER_DAY) * 100;
}

/** True when `now` falls inside the quiet-hours window (matches src/settings.ts isInQuietHours). */
export function isQuietHoursActive(start: string, end: string, now: Date = new Date()): boolean {
  const s = parseClockMinutes(start);
  const e = parseClockMinutes(end);
  if (s === undefined || e === undefined || s === e) return false;
  const cur = now.getHours() * 60 + now.getMinutes();
  return s < e ? cur >= s && cur < e : cur >= s || cur < e;
}
