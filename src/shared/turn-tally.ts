// What a turn has come to, counted once on the server from its projected entries and hung on the entry it is true at,
// so an app reads it off the turn's last entry instead of working it out: how long the turn has taken (`turnMs`), what
// its calls changed for good (`tool_result.receipt`, joined with what the turn changed of the same thing before),
// which calls a stop broke off (`EntryStop.brokenOff`) and what the wake-ups that began it say together (`trigger.lines`). A turn here is what the apps show as one: the messages and
// results after the last thing shown that is neither (a message, a wake-up, a notice, a compaction).

import type { ProjectedEntry } from "../protocol.ts";
import { joinReceipts, type ToolReceipt } from "./receipts.ts";
import { joinTriggerLines, type TriggerLine } from "./system-trigger.ts";

/** The message a turn answers counts as its start only this close to its first reply; an older one is of another time. */
const MAX_ASKED_GAP_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface TurnTally {
  /** When what the turn answers was stored: the message or notice before it, or the first of the wake-ups folded into it. */
  readonly askedAt?: number;
  /** The last thing shown is a wake-up the turn folds in: another one right after it joins the same turn. */
  readonly woken?: true;
  /** What the wake-ups folded in say together. A compaction shown between two parts them on screen: the count starts over after it. */
  readonly said?: readonly TriggerLine[];
  /** When its first message was stored, and its last message or result. */
  readonly firstAt?: number;
  readonly lastAt?: number;
  /** How long it waited on its person (`ask_user` cards answered in it). */
  readonly waitedMs: number;
  /** What it changed for good so far, by `ToolReceipt.key`. */
  readonly receipts: ReadonlyMap<string, ToolReceipt>;
  /** The calls of its last message that made any, in order; `card`: an `ask_user` shown as a card, not as a step. */
  readonly calls: readonly { readonly callId: string; readonly card: boolean }[];
  /** Those of them that failed, and whether they said anything. */
  readonly failed: ReadonlyMap<string, boolean>;
}

export const NEW_TURN: TurnTally = { waitedMs: 0, receipts: new Map(), calls: [], failed: new Map() };

const isTime = (at: number | undefined): at is number => at !== undefined && Number.isFinite(at) && at > 0;

/** The tally with something stored at `at` counted as the turn's work. */
function workedUntil({ woken: _woken, said: _said, ...tally }: TurnTally, at: number | undefined): TurnTally {
  if (!isTime(at)) return tally;
  return { ...tally, firstAt: Math.min(tally.firstAt ?? at, at), lastAt: Math.max(tally.lastAt ?? at, at) };
}

/**
 * How long the turn has taken: from what it answers (or its first message, when that came long before) to its last
 * message or result, less the time it waited on its person. None under a second or from a day on.
 */
function elapsedMs({ askedAt, firstAt, lastAt, waitedMs }: TurnTally): number | undefined {
  if (firstAt === undefined || lastAt === undefined) return undefined;
  const from = askedAt !== undefined && askedAt <= firstAt && firstAt - askedAt <= MAX_ASKED_GAP_MS ? askedAt : firstAt;
  const ms = lastAt - from - waitedMs;
  return ms >= 1000 && ms < DAY_MS ? ms : undefined;
}

/**
 * The calls a stop broke off, among those that have a result: the last step of the last message that made any (it ran
 * when the stop came), and one of that message's that failed without a word. An earlier step that failed and said why
 * did fail; a call without a result needs no telling.
 */
function brokenOff({ calls, failed }: TurnTally): string[] {
  const steps = calls.filter(({ callId, card }) => !card || failed.has(callId));
  return steps.filter(({ callId }, index) => failed.get(callId) === false || (failed.has(callId) && index === steps.length - 1)).map(({ callId }) => callId);
}

/** One entry counted into its turn's tally, and the entry with what the turn has come to at it. */
export function tallyEntry(tally: TurnTally, entry: ProjectedEntry): { readonly tally: TurnTally; readonly entry: ProjectedEntry } {
  switch (entry.kind) {
    case "hidden":
      return { tally, entry };
    case "trigger":
    case "user":
    case "notice": {
      const asked: TurnTally = { ...NEW_TURN, ...(isTime(entry.timestamp) ? { askedAt: entry.timestamp } : {}) };
      if (entry.kind !== "trigger" || !entry.absorb) return { tally: asked, entry };
      const said = joinTriggerLines(tally.said ?? [], entry.line);
      return { tally: { ...(tally.woken ? tally : asked), woken: true, said }, entry: tally.said ? { ...entry, lines: said } : entry };
    }
    case "compaction":
      // Before the first reply it is part of what the person waits for; after one, what follows is a turn of its own.
      return { tally: tally.firstAt === undefined ? { ...tally, said: undefined } : NEW_TURN, entry };
    case "assistant": {
      const calls = entry.parts.flatMap((part) => (part.type === "tool_call" ? [{ callId: part.callId, card: Boolean(part.questions?.length) }] : []));
      const next: TurnTally = { ...workedUntil(tally, entry.timestamp), ...(calls.length > 0 ? { calls, failed: new Map() } : {}) };
      const turnMs = elapsedMs(next);
      const broken = entry.stop?.kind === "aborted" ? brokenOff(next) : [];
      return {
        tally: next,
        entry: {
          ...entry,
          ...(turnMs !== undefined ? { turnMs } : {}),
          ...(entry.stop?.kind === "aborted" && broken.length > 0 ? { stop: { ...entry.stop, brokenOff: broken } } : {}),
        },
      };
    }
    case "tool_result": {
      const receipt = entry.receipt && joinReceipts(tally.receipts.get(entry.receipt.key), entry.receipt);
      // A card's result comes when its person answers (or the wait runs out): their time, not the turn's.
      const card = !entry.isError && tally.calls.some((call) => call.card && call.callId === entry.callId);
      const worked: TurnTally = card ? tally : workedUntil(tally, entry.timestamp);
      const turnMs = elapsedMs(worked);
      return {
        tally: {
          ...worked,
          ...(card && entry.answers?.length ? { waitedMs: tally.waitedMs + (entry.durationMs ?? 0) } : {}),
          ...(receipt ? { receipts: new Map([...tally.receipts, [receipt.key, receipt]]) } : {}),
          ...(entry.isError ? { failed: new Map([...tally.failed, [entry.callId, Boolean(entry.output)]]) } : {}),
        },
        entry: { ...entry, ...(receipt ? { receipt } : {}), ...(turnMs !== undefined ? { turnMs } : {}) },
      };
    }
  }
}

/** A run of entries, oldest first, each with what its turn has come to at it. `before`: the tally the run goes on from. */
export function tallyEntries(
  entries: readonly ProjectedEntry[],
  before: TurnTally = NEW_TURN,
): { readonly entries: ProjectedEntry[]; readonly tally: TurnTally } {
  let tally = before;
  const out = entries.map((entry) => {
    const counted = tallyEntry(tally, entry);
    tally = counted.tally;
    return counted.entry;
  });
  return { entries: out, tally };
}

/**
 * Where the last turn of a run of entries begins, when that is certain without the entries before the run: at a message
 * or a notice, or at the first of the wake-ups and compactions right after a turn's work.
 */
export function lastTurnStart(entries: readonly ProjectedEntry[]): number | undefined {
  let opening: number | undefined;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]!;
    if (entry.kind === "user" || entry.kind === "notice" || (entry.kind === "trigger" && !entry.absorb)) return i;
    if (entry.kind === "trigger" || entry.kind === "compaction") opening = i;
    else if (entry.kind !== "hidden" && opening !== undefined) return opening;
  }
  return undefined;
}
