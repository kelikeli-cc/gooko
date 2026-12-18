// Phone pushes held back while the person may see the event elsewhere (src/push/routing.ts decides which): each waits out
// the delay, then goes or, while a desktop is in use, stays held until presence changes (`release`); a read one is
// cancelled. Persisted in SQLite (`deferred_pushes`) so long desktop-held reminders survive server restarts.
import type { PushNotifyEvent } from "./routing.ts";
import type { DeferredPushRow } from "./store.ts";

interface Entry {
  readonly event: PushNotifyEvent;
  /** Whether it may stay held past the delay; otherwise it goes then, and only then (an iPhone was looking at it). */
  readonly mayHold: boolean;
  /** Absent once held. */
  readonly timer?: ReturnType<typeof setTimeout>;
  /** Restored after a restart: presence changes before this leave it to its timer, desktops may still be reconnecting. */
  readonly graceUntil?: number;
}

export interface DeferredPushPersistence {
  upsertDeferred(row: DeferredPushRow): void;
  deleteDeferred(userId: string, conversationId: string): void;
  deleteDeferredForUser(userId: string): void;
  listDeferred(): DeferredPushRow[];
}

export interface DeferredPushesOptions {
  readonly persistence?: DeferredPushPersistence;
  readonly now?: () => number;
  /** Grace window after a server restart before evaluating overdue deferred pushes, giving online desktops time to reconnect. */
  readonly restartGraceMs?: number;
}

const DEFAULT_RESTART_GRACE_MS = 20_000;

export class DeferredPushes {
  readonly #entries = new Map<string, Entry>();
  readonly #delayMs: number;
  /** At the end of the delay: whether it goes now (`send`) or stays held (`hold`). */
  readonly #due: (event: PushNotifyEvent) => "send" | "hold";
  readonly #send: (event: PushNotifyEvent, why: string) => void;
  readonly #persistence?: DeferredPushPersistence;
  readonly #now: () => number;
  readonly #restartGraceMs: number;

  constructor(
    delayMs: number,
    due: (event: PushNotifyEvent) => "send" | "hold",
    send: (event: PushNotifyEvent, why: string) => void,
    options?: DeferredPushesOptions,
  ) {
    this.#delayMs = delayMs;
    this.#due = due;
    this.#send = send;
    this.#persistence = options?.persistence;
    this.#now = options?.now ?? Date.now;
    this.#restartGraceMs = Math.max(0, options?.restartGraceMs ?? DEFAULT_RESTART_GRACE_MS);
  }

  get delayMs(): number {
    return this.#delayMs;
  }

  /** Restores persisted deferred pushes after a server restart, applying a reconnect grace window for overdue items. */
  restore(): number {
    if (!this.#persistence) return 0;
    const now = this.#now();
    let restored = 0;
    for (const row of this.#persistence.listDeferred()) {
      let event: PushNotifyEvent;
      try {
        event = JSON.parse(row.eventJson) as PushNotifyEvent;
      } catch {
        this.#persistence.deleteDeferred(row.userId, row.conversationId);
        continue;
      }
      const waitMs = Math.max(this.#restartGraceMs, row.dueAt - now);
      this.#schedule(event, row.mayHold, waitMs, now + this.#restartGraceMs);
      restored += 1;
    }
    return restored;
  }

  /** Starts (or restarts) the wait for the event's conversation; a newer event replaces an older one. */
  add(event: PushNotifyEvent, mayHold: boolean): void {
    const now = this.#now();
    this.#persistence?.upsertDeferred({
      userId: event.userId,
      conversationId: event.conversationId,
      eventJson: JSON.stringify(event),
      mayHold,
      dueAt: now + this.#delayMs,
      createdAt: now,
    });
    this.#schedule(event, mayHold, this.#delayMs);
  }

  #schedule(event: PushNotifyEvent, mayHold: boolean, waitMs: number, graceUntil?: number): void {
    const key = `${event.userId}:${event.conversationId}`;
    this.#stop(this.#entries.get(key));
    const timer = setTimeout(() => {
      if (this.#entries.get(key)?.timer !== timer) return;
      if (mayHold && this.#due(event) === "hold") {
        this.#entries.set(key, { event, mayHold });
        return;
      }
      this.#entries.delete(key);
      this.#persistence?.deleteDeferred(event.userId, event.conversationId);
      this.#send(event, "after the wait");
    }, waitMs);
    timer.unref?.();
    this.#entries.set(key, { event, mayHold, timer, ...(graceUntil === undefined ? {} : { graceUntil }) });
  }

  /** The emergency still waiting for the conversation, if one is: a newer event of it is as loud (src/push/service.ts). */
  timeSensitive(userId: string, conversationId: string): PushNotifyEvent["timeSensitive"] {
    return this.#entries.get(`${userId}:${conversationId}`)?.event.timeSensitive;
  }

  cancel(userId: string, conversationId: string): void {
    const key = `${userId}:${conversationId}`;
    this.#stop(this.#entries.get(key));
    this.#entries.delete(key);
    this.#persistence?.deleteDeferred(userId, conversationId);
  }

  /** The people with any that a desktop's being left lets go. */
  users(): string[] {
    return [...new Set([...this.#entries.values()].filter((entry) => entry.mayHold).map((entry) => entry.event.userId))];
  }

  /** Sends now what the person's desktops were holding back, waiting or held (`why` for the log). */
  release(userId: string, why: string): void {
    const now = this.#now();
    for (const [key, entry] of [...this.#entries]) {
      if (entry.event.userId !== userId || !entry.mayHold) continue;
      if (entry.graceUntil !== undefined && now < entry.graceUntil) continue;
      this.#stop(entry);
      this.#entries.delete(key);
      this.#persistence?.deleteDeferred(entry.event.userId, entry.event.conversationId);
      this.#send(entry.event, why);
    }
  }

  /** Drops everything of the person's, unsent. */
  drop(userId: string): void {
    for (const [key, entry] of [...this.#entries]) {
      if (entry.event.userId !== userId) continue;
      this.#stop(entry);
      this.#entries.delete(key);
    }
    this.#persistence?.deleteDeferredForUser(userId);
  }

  /** Stops in-memory timers on shutdown without erasing persisted rows (which survive into the next boot). */
  close(): void {
    for (const entry of this.#entries.values()) this.#stop(entry);
    this.#entries.clear();
  }

  #stop(entry: Entry | undefined): void {
    if (entry?.timer) clearTimeout(entry.timer);
  }
}
