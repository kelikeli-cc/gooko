// What each person has not seen yet, one notice per conversation (docs/plans/2026-12-20-push-notices.md, D1), kept in
// SQLite (`push_notices`) so a restart forgets neither what is waiting for a phone nor which phone has to be cleared
// once it is read. It holds no policy: src/push/routing.ts decides, src/push/service.ts carries the decision out. Its
// one timer wakes the service at the earliest moment any notice asked to be looked at again.
import type { DevicePlatform } from "../protocol.ts";
import type { PushNotificationKind } from "./crypto.ts";
import type { PushNoticeRow } from "./store.ts";

/** What a notice says: the words of its latest revision. */
export interface NoticeText {
  readonly title: string;
  readonly body: string;
  readonly kind: PushNotificationKind;
  readonly senderId: string;
  readonly conversationKind: "main" | "assistant" | "session";
}

export interface Notice {
  readonly userId: string;
  readonly conversationId: string;
  /** One more for each new thing to tell. */
  readonly rev: number;
  /** Subject (`ask:<callId>`, `turn:<fromSeq>`, `run:<runId>`) -> the revision it last came in; the newest 32. */
  readonly subjects: Readonly<Record<string, number>>;
  readonly words: NoticeText;
  /** The revision that was an emergency, and whose emergency it was. */
  readonly urgentRev?: number;
  readonly urgentSource?: "agreed" | "judged";
  /** The device that started the turn the latest revision comes from, when its person drove it. */
  readonly origin?: { readonly deviceId: string; readonly platform: DevicePlatform };
  /** When `rev` became current. */
  readonly raisedAt: number;
  /** The revision the desktops have had their turn for. */
  readonly deskRev: number;
  /** Set on start: the phone waits until then, so desktops can reconnect first (I5). */
  readonly notBefore?: number;
  /** Device -> the revision it has: a desktop that showed it or had Gooko in front, a phone APNs took it for. */
  readonly told: Readonly<Record<string, number>>;
}

export interface NoticePersistence {
  upsertNotice(row: PushNoticeRow, now?: number): void;
  getNotice(userId: string, conversationId: string): PushNoticeRow | undefined;
  listNotices(userId?: string): PushNoticeRow[];
  deleteNotice(userId: string, conversationId: string): void;
  deleteNoticesForUser(userId: string): void;
}

const keyOf = (userId: string, conversationId: string): string => `${userId}\u0000${conversationId}`;

function parse(row: PushNoticeRow): Notice | undefined {
  try {
    const notice = JSON.parse(row.json) as Notice;
    return typeof notice.rev === "number" && notice.words && notice.told ? { ...notice, userId: row.userId, conversationId: row.conversationId } : undefined;
  } catch {
    return undefined;
  }
}

export class PushLedger {
  readonly #persistence: NoticePersistence;
  readonly #now: () => number;
  readonly #wake: (userIds: readonly string[]) => void;
  readonly #wakes = new Map<string, { readonly userId: string; readonly at: number }>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #timerAt: number | undefined;

  /** `wake`: the people whose notices asked to be looked at again by now. */
  constructor(options: { readonly persistence: NoticePersistence; readonly now: () => number; readonly wake: (userIds: readonly string[]) => void }) {
    this.#persistence = options.persistence;
    this.#now = options.now;
    this.#wake = options.wake;
  }

  /** After a restart: every notice waits out the grace before a phone is told, and the timer looks at it then. */
  start(restartGraceMs: number): void {
    const notBefore = this.#now() + Math.max(0, restartGraceMs);
    for (const row of this.#persistence.listNotices()) {
      const notice = parse(row);
      if (!notice) {
        this.#persistence.deleteNotice(row.userId, row.conversationId);
        continue;
      }
      this.put({ ...notice, notBefore });
      this.wakeAt(notice.userId, notice.conversationId, notBefore);
    }
  }

  get(userId: string, conversationId: string): Notice | undefined {
    const row = this.#persistence.getNotice(userId, conversationId);
    return row ? parse(row) : undefined;
  }

  forUser(userId: string): Notice[] {
    return this.#persistence
      .listNotices(userId)
      .map(parse)
      .filter((notice): notice is Notice => notice !== undefined);
  }

  /** The people with any notice. */
  users(): string[] {
    return [...new Set(this.#persistence.listNotices().map((row) => row.userId))];
  }

  put(notice: Notice): void {
    const { userId, conversationId, ...rest } = notice;
    this.#persistence.upsertNotice({ userId, conversationId, json: JSON.stringify(rest) }, this.#now());
  }

  /** These devices have revision `rev` (never lowers what one had); `desktops`: the desktops' turn for it is over. */
  recordTold(userId: string, conversationId: string, deviceIds: readonly string[], rev: number, desktops = false): Notice | undefined {
    const notice = this.get(userId, conversationId);
    if (!notice) return undefined;
    const told = { ...notice.told };
    for (const id of deviceIds) told[id] = Math.max(told[id] ?? 0, rev);
    const next = { ...notice, told, ...(desktops ? { deskRev: Math.max(notice.deskRev, rev) } : {}) };
    this.put(next);
    return next;
  }

  delete(userId: string, conversationId: string): void {
    this.#persistence.deleteNotice(userId, conversationId);
    this.wakeAt(userId, conversationId, undefined);
  }

  deleteForUser(userId: string): void {
    this.#persistence.deleteNoticesForUser(userId);
    for (const [key, wake] of [...this.#wakes]) if (wake.userId === userId) this.#wakes.delete(key);
    this.#arm();
  }

  /** When to look at this notice again; undefined: only when something else changes. */
  wakeAt(userId: string, conversationId: string, at: number | undefined): void {
    const key = keyOf(userId, conversationId);
    if (at === undefined) {
      if (!this.#wakes.delete(key)) return;
    } else {
      if (this.#wakes.get(key)?.at === at) return;
      this.#wakes.set(key, { userId, at });
    }
    this.#arm();
  }

  /** Stops the timer on shutdown; the rows stay for the next start. */
  close(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#timerAt = undefined;
    this.#wakes.clear();
  }

  #arm(): void {
    let earliest: number | undefined;
    for (const wake of this.#wakes.values()) if (earliest === undefined || wake.at < earliest) earliest = wake.at;
    if (earliest === this.#timerAt) return;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#timerAt = earliest;
    if (earliest === undefined) return;
    this.#timer = setTimeout(() => this.#fire(), Math.max(0, earliest - this.#now()));
    this.#timer.unref?.();
  }

  #fire(): void {
    this.#timer = undefined;
    this.#timerAt = undefined;
    const now = this.#now();
    const due = new Set<string>();
    for (const [key, wake] of [...this.#wakes]) {
      if (wake.at > now) continue;
      this.#wakes.delete(key);
      due.add(wake.userId);
    }
    this.#arm();
    if (due.size > 0) this.#wake([...due]);
  }
}
