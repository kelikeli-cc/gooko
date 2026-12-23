// The person's own time zone: the IANA name their devices report in `hello` (src/protocol.ts), kept per person so it is
// known when no device is connected, which is exactly when a push goes out. Quiet hours and the day that counts judged
// emergencies follow it; without one they follow the host's zone.
import type { Store } from "./store.ts";

const tzKey = (userId: string): string => `time-zone:${userId}`;

/** The zone's canonical name when `Intl` knows it; undefined for anything else (an empty string, a typo, a non-string). */
export function validTimeZone(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 100) return undefined;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: raw.trim() }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** Keeps the zone a device of this person reported; the latest device wins. Written only when it changes. */
export function notePersonTimeZone(store: Pick<Store, "kvGet" | "kvSet">, userId: string, raw: unknown): void {
  const zone = validTimeZone(raw);
  if (!zone) return;
  if (store.kvGet(tzKey(userId)) !== zone) store.kvSet(tzKey(userId), zone);
}

/** The zone this person's devices last reported, if any is known and still valid. */
export function personTimeZone(store: Pick<Store, "kvGet">, userId: string): string | undefined {
  return validTimeZone(store.kvGet(tzKey(userId)));
}

/** Minutes since midnight on the wall clock of `timeZone` (the host's zone when it is missing or invalid). */
export function wallClockMinutes(now: number, timeZone?: string): number {
  const zone = validTimeZone(timeZone);
  if (!zone) {
    const d = new Date(now);
    return d.getHours() * 60 + d.getMinutes();
  }
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(now);
  const part = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return part("hour") * 60 + part("minute");
}

/** The calendar day (`YYYY-MM-DD`) in `timeZone` (the host's zone when it is missing or invalid). */
export function calendarDay(now: number, timeZone?: string): string {
  const zone = validTimeZone(timeZone);
  return new Date(now).toLocaleDateString("en-CA", zone ? { timeZone: zone } : undefined);
}

/** How far the clock of `zone` is ahead of UTC at `ms`. */
function zoneOffset(ms: number, zone: string): number {
  const minutes = wallClockMinutes(ms, zone);
  const clock = Date.parse(`${calendarDay(ms, zone)}T00:00:00Z`) + minutes * 60_000;
  return clock - Math.floor(ms / 60_000) * 60_000;
}

/**
 * When the clock of `zone` shows `local` (`YYYY-MM-DDTHH:mm`); undefined when there is no such time (`2026-02-30`).
 * Of a time the clock shows twice, the first; one it skips (02:30 in spring) is that long after midnight all the same.
 */
export function wallClockTime(local: string, zone: string): number | undefined {
  const asUtc = Date.parse(`${local}Z`);
  // Date.parse takes some days a month does not have into the next one.
  if (Number.isNaN(asUtc) || !new Date(asUtc).toISOString().startsWith(local)) return undefined;
  const before = asUtc - zoneOffset(asUtc - 86_400_000, zone);
  const after = asUtc - zoneOffset(before, zone);
  return zoneOffset(after, zone) === asUtc - after ? after : before;
}

/** `ms` as the clock of `zone` shows it, with its offset: `2026-12-24T09:30+08:00`. */
export function localIso(ms: number, zone: string): string {
  const offset = Math.round(zoneOffset(ms, zone) / 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const away = Math.abs(offset);
  return `${new Date(ms + offset * 60_000).toISOString().slice(0, 16)}${offset < 0 ? "-" : "+"}${pad(Math.floor(away / 60))}:${pad(away % 60)}`;
}
