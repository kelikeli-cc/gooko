// Notes `BackgroundSource` adapter for `BackgroundPump`.
// Wraps existing two-phase `notes` (`claimed_at` / `delivered_at`) + `takeNotes` + wake debounce & batch waiting.

import { takeNotes } from "../sessions/news.ts";
import type { Store } from "../store.ts";
import type { BackgroundClaim, BackgroundSource } from "./source.ts";

export interface NotesBackgroundSourceDeps {
  readonly store: Store;
  readonly isRunning: (conversationId: string) => boolean;
  /** True while sibling follow-up delegations are still active so non-urgent results wait for the batch. */
  readonly waitingForBatch: (conversationId: string) => boolean;
  /** Called right when notes are claimed for a wake turn (clears batch tracking). */
  readonly onBeforeClaim: (conversationId: string) => void;
  /** Called once delivered notes are marked delivered in SQLite so dock pending notes refresh. */
  readonly onNotesDelivered: (conversationId: string) => void;
  readonly debounceMs: number;
  readonly now?: () => number;
}

const CARDS_SHOWN =
  "Your person sees each session or assistant result above as one line, the start of its reply, with the pictures the reply shows; a click opens all of it. Do not repeat it or show its pictures again. " +
  "Write what they need without opening it: whether it did what was asked, what is not done or not pushed, problems you notice, what several results mean together, the next step. " +
  "With nothing to add, one short line is enough.";

function formatLocalNow(ms: number): string {
  const d = new Date(ms);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} ${tz}`;
}

function formatWakeNotesContent(text: string, hasCards: boolean, nowMs: number): string {
  return `[Gooko notes] Background updates requiring your attention (current time: ${formatLocalNow(nowMs)}):\n\n${text}${hasCards ? `\n\n${CARDS_SHOWN}` : ""}`;
}

export class NotesBackgroundSource implements BackgroundSource {
  readonly intent = "notes_wake" as const;
  readonly #deps: NotesBackgroundSourceDeps;
  readonly #now: () => number;
  /** Per-conversation debounce target time and urgency flag (`urgent` bypasses debounce & batch wait). */
  readonly #schedule = new Map<string, { readyAt: number; urgent: boolean }>();

  constructor(deps: NotesBackgroundSourceDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
  }

  /** Records a new wake-worthy note arrival (or explicit delay/urgent bump) before poking the pump. */
  noteArrived(conversationId: string, options?: { readonly urgent?: boolean; readonly delayMs?: number }): void {
    const now = this.#now();
    const prev = this.#schedule.get(conversationId);
    const urgent = Boolean(options?.urgent) || Boolean(prev?.urgent);
    const delay = options?.delayMs !== undefined ? Math.max(0, options.delayMs) : urgent ? 0 : Math.max(0, this.#deps.debounceMs);
    const readyAt = urgent ? now : now + delay;
    this.#schedule.set(conversationId, { readyAt: prev && !urgent && options?.delayMs === undefined ? Math.min(prev.readyAt, readyAt) : readyAt, urgent });
  }

  /** Clears debounce/batch scheduling state for a conversation (e.g. on teardown). */
  forget(conversationId: string): void {
    this.#schedule.delete(conversationId);
  }

  #hasActionableNotes(conversationId: string): boolean {
    const row = this.#deps.store.conversation(conversationId);
    if (!row || row.status === "archived" || (row.kind !== "main" && row.kind !== "assistant")) return false;
    return this.#deps.store.hasUnclaimedActionNotes(conversationId);
  }

  pending(conversationId: string): boolean {
    if (!this.#hasActionableNotes(conversationId)) {
      this.#schedule.delete(conversationId);
      return false;
    }
    const sched = this.#schedule.get(conversationId);
    const urgent = sched?.urgent === true;
    if (!urgent && this.#deps.waitingForBatch(conversationId)) return false;
    if (sched && this.#now() < sched.readyAt) return false;
    return true;
  }

  readyInMs(conversationId: string): number | undefined {
    if (!this.#hasActionableNotes(conversationId)) return undefined;
    const sched = this.#schedule.get(conversationId);
    const urgent = sched?.urgent === true;
    if (!urgent && this.#deps.waitingForBatch(conversationId)) return undefined;
    if (!sched) return 0;
    const remaining = sched.readyAt - this.#now();
    return Math.max(remaining, 0);
  }

  claim(conversationId: string): BackgroundClaim | undefined {
    const row = this.#deps.store.conversation(conversationId);
    if (!row || row.status === "archived" || (row.kind !== "main" && row.kind !== "assistant")) return undefined;
    if (!this.pending(conversationId)) return undefined;
    this.#schedule.delete(conversationId);
    const handed = takeNotes(this.#deps.store, this.#deps.isRunning, row, true);
    if (!handed.text || handed.ids.length === 0) return undefined;
    this.#deps.onBeforeClaim(conversationId);
    const hasCards = Boolean(handed.cards?.length);
    return {
      intent: "notes_wake",
      customType: "gooko-notes",
      content: formatWakeNotesContent(handed.text, hasCards, this.#now()),
      display: true,
      messageDetails: {
        mode: "wake",
        noteIds: handed.ids,
        ...(hasCards ? { cards: handed.cards } : {}),
        ...(handed.rest ? { rest: handed.rest } : {}),
        ...(handed.suggestionIds ? { suggestionIds: handed.suggestionIds } : {}),
        ...(handed.finding ? { finding: handed.finding } : {}),
        ...(handed.member ? { member: handed.member } : {}),
      },
      ids: handed.ids.map(String),
    };
  }

  delivered(conversationId: string, ids: readonly string[]): void {
    const numeric = ids.map((id) => Number(id)).filter((n) => Number.isInteger(n) && n > 0);
    if (numeric.length === 0) return;
    this.#deps.store.markNotesDelivered(numeric);
    // Read on the person's turn before their wake came: how soon they were due says nothing about the next ones.
    if (!this.#hasActionableNotes(conversationId)) this.forget(conversationId);
    this.#deps.onNotesDelivered(conversationId);
  }

  release(conversationId: string, ids: readonly string[]): void {
    const numeric = ids.map((id) => Number(id)).filter((n) => Number.isInteger(n) && n > 0);
    if (numeric.length === 0) return;
    this.#deps.store.releaseNoteIds(numeric);
    // They were due when claimed, and still are: the claim dropped their urgency and the batch's longest wait.
    this.noteArrived(conversationId, { urgent: true });
  }

  pendingConversations(): readonly string[] {
    const out: string[] = [];
    for (const row of this.#deps.store.listActiveConversations()) {
      if ((row.kind === "main" || row.kind === "assistant") && this.#deps.store.hasUnclaimedActionNotes(row.id)) {
        out.push(row.id);
      }
    }
    return out;
  }
}
