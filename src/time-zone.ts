// The person's own time zone: the IANA name their devices report in `hello` (src/protocol.ts), kept per person so it is
// known when no device is connected, which is exactly when a push goes out. Quiet hours and the day that counts judged
// emergencies follow it; without one they follow the host's zone.
import type { Store } from "./store.ts";

const zoneKey = (userId: string): string => `time-zone:${userId}`;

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
  if (store.kvGet(zoneKey(userId)) !== zone) store.kvSet(zoneKey(userId), zone);
}

/** The zone this person's devices last reported, if any is known and still valid. */
export function personTimeZone(store: Pick<Store, "kvGet">, userId: string): string | undefined {
  return validTimeZone(store.kvGet(zoneKey(userId)));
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
