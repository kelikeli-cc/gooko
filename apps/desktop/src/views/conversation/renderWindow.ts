// How much of a conversation's loaded history is rendered. A long-term assistant's conversation keeps growing in
// memory (live entries, older pages read once); rendering all of it each time it is opened again costs more the longer
// it lives. Opened at the bottom, it renders its last pages, and shows the rest a page at a time as the reader goes up,
// before asking the host for older ones. Pure, for Node unit tests.

import { opensTurn } from "../../../../../src/shared/turn-start.ts";

interface Seq {
  readonly seq: number;
  readonly kind: string;
  /** A reply to the turn above's questions: shown inside that turn once it is there (decisionTimeline.ts), so it begins none. */
  readonly answers?: unknown;
}

/** Opened with more than this in memory, a conversation renders only its last `WINDOW_KEEP` entries. */
export const WINDOW_OPEN_OVER = 192;
export const WINDOW_KEEP = 128;
/** Entries shown per step going up, as many as a page from the host (clientEarlier.ts `PAGE_LIMIT`). */
export const WINDOW_STEP = 64;

/** Index of the first entry at or after `seq` (entries are in seq order). */
export function indexFromSeq(entries: readonly Seq[], seq: number): number {
  let lo = 0;
  let hi = entries.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (entries[mid]!.seq < seq) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Starts where the turn the window would cut into began (up to a step back), so it never opens mid-turn
 * (src/shared/turn-start.ts). Not at a reply to questions: showing the turn that asked them would fold it into that
 * turn, taking the window's first row away.
 */
function startAt(entries: readonly Seq[], index: number): number {
  for (let i = index; i >= Math.max(0, index - WINDOW_STEP); i--) if (opensTurn(entries[i]!)) return i;
  return index;
}

/** The first seq to render as the conversation opens: 0 renders everything. */
export function initialRenderFrom(entries: readonly Seq[], opensAtBottom: boolean): number {
  if (!opensAtBottom || entries.length <= WINDOW_OPEN_OVER) return 0;
  const index = startAt(entries, entries.length - WINDOW_KEEP);
  return index === 0 ? 0 : entries[index]!.seq;
}

/** The first seq to render once a step more is shown above `from`: 0 when that is everything in memory. */
export function revealOlder(entries: readonly Seq[], from: number): number {
  const index = indexFromSeq(entries, from) - WINDOW_STEP;
  if (index <= 0) return 0;
  const start = startAt(entries, index);
  return start === 0 ? 0 : entries[start]!.seq;
}

/** The entries to render from `from`: all of them when `from` is 0 or past every entry (history replaced since). */
export function windowEntries<T extends Seq>(entries: readonly T[], from: number): readonly T[] {
  if (from <= 0) return entries;
  const index = indexFromSeq(entries, from);
  return index === 0 || index >= entries.length ? entries : entries.slice(index);
}
