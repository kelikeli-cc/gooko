// Emergencies an agent marks. A routine its person asked to
// hear from at once sends them as agreed (ScheduleInfo.timeSensitive); an agent's own judgment is capped per person per
// day and can be turned off (PersonSettings.aiTimeSensitive). How one is delivered is src/push/routing.ts and service.ts.
import { clip } from "../gooko/helpers.ts";
import type { GookoHome } from "../home.ts";
import { loadPersonSettings } from "../settings.ts";
import type { Store } from "../store.ts";
import { calendarDay, personTimeZone } from "../time-zone.ts";

/** Emergencies an agent may mark on its own judgment, per person per day (the person's calendar day, src/time-zone.ts). */
export const JUDGED_DAILY_LIMIT = 3;

export type JudgedGrant = { readonly granted: true; readonly left: number } | { readonly granted: false; readonly why: "off" | "limit" };

/** The one sentence an agent gives on what happens if this waits; required for a judged emergency. */
export function timeSensitiveReason(input: Readonly<Record<string, unknown>>): string {
  const reason = typeof input.reason === "string" ? input.reason.replace(/\s+/g, " ").trim() : "";
  if (!reason) throw new Error("reason is required: one sentence on what happens if this waits until your person next looks");
  return clip(reason, 300);
}

/** Takes one of today's judged emergencies for the person (kept in the database, so a restart does not reset it), or says why not. */
export function takeJudgedTimeSensitive(home: Pick<GookoHome, "root">, store: Pick<Store, "kvGet" | "kvSet">, userId: string, now = Date.now()): JudgedGrant {
  if (!loadPersonSettings(home, userId).aiTimeSensitive) return { granted: false, why: "off" };
  const key = `time-sensitive:${userId}`;
  const day = calendarDay(now, personTimeZone(store, userId));
  let used = 0;
  try {
    const saved = JSON.parse(store.kvGet(key) ?? "{}") as { day?: unknown; used?: unknown };
    if (saved.day === day && typeof saved.used === "number") used = saved.used;
  } catch {}
  if (used >= JUDGED_DAILY_LIMIT) return { granted: false, why: "limit" };
  store.kvSet(key, JSON.stringify({ day, used: used + 1 }));
  return { granted: true, left: JUDGED_DAILY_LIMIT - used - 1 };
}

/** What the agent is told when it was not granted: what goes out instead. */
export function judgedRefusal(why: "off" | "limit"): string {
  return why === "off"
    ? "Your person has turned off time-sensitive notifications on an assistant's own judgment: this goes out as a normal notification."
    : `You have used today's ${JUDGED_DAILY_LIMIT} time-sensitive notifications: this goes out as a normal notification.`;
}

/** How long a mark waits for its turn to settle: one left by a turn that never did (waiting on a sign-in, a Pi that
 * exited) does not make a later, unrelated reply loud. */
const MARK_TTL_MS = 30 * 60_000;

/** Conversations whose reply this turn an agent marked time-sensitive (`mark_time_sensitive`), taken when the turn settles. */
export class TimeSensitiveReplies {
  readonly #marked = new Map<string, number>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  mark(conversationId: string): void {
    this.#marked.set(conversationId, this.#now());
  }

  has(conversationId: string): boolean {
    const at = this.#marked.get(conversationId);
    return at !== undefined && this.#now() - at <= MARK_TTL_MS;
  }

  /** Whether the reply that settled was marked (not too long ago); the mark goes with it. */
  take(conversationId: string): boolean {
    const marked = this.has(conversationId);
    this.#marked.delete(conversationId);
    return marked;
  }
}
