// Pure referential-stability helpers for Conversation's memoized message list:
// preserves unchanged assistant turn `entries` arrays and per-turn `results` maps across history prepends
// and live appends so scrolling up to load earlier pages never re-renders already-mounted turns.

import type { AssistantPart } from "../../../../../src/protocol.ts";
import { isTallImage, TALL_IMAGE_BOX } from "../../../../../src/shared/file-preview.ts";

export interface TurnMemoEntry {
  readonly id: string;
  readonly parts: readonly AssistantPart[];
}

export interface StableTurnSlice<TEntry extends TurnMemoEntry, TResult> {
  readonly entries: readonly TEntry[];
  readonly results: ReadonlyMap<string, TResult>;
}

export interface TurnStabilizerCache<TEntry extends TurnMemoEntry, TResult> {
  readonly turns: Map<string, StableTurnSlice<TEntry, TResult>>;
}

export function createTurnStabilizerCache<TEntry extends TurnMemoEntry, TResult>(): TurnStabilizerCache<TEntry, TResult> {
  return { turns: new Map() };
}

function sameEntryList<TEntry>(a: readonly TEntry[], b: readonly TEntry[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function collectTurnToolCallIds<TEntry extends TurnMemoEntry>(entries: readonly TEntry[]): string[] {
  const ids: string[] = [];
  for (const entry of entries) {
    for (const part of entry.parts) {
      if (part.type === "tool_call" && part.callId) {
        ids.push(part.callId);
      }
    }
  }
  return ids;
}

const EMPTY_RESULTS_MAP: ReadonlyMap<string, never> = new Map<string, never>();

/**
 * Returns a referentially stable `{ entries, results }` pair for one assistant turn.
 * If neither the turn's entries nor any of its own tool results changed since the previous render,
 * the exact previous `entries` and `results` references are reused so `React.memo(AssistantTurnItem)` bails out.
 */
export function stabilizeTurnSlice<TEntry extends TurnMemoEntry, TResult>(
  turnId: string,
  rawEntries: readonly TEntry[],
  allResults: ReadonlyMap<string, TResult>,
  cache: TurnStabilizerCache<TEntry, TResult>,
): StableTurnSlice<TEntry, TResult> {
  const prev = cache.turns.get(turnId);
  const stableEntries = prev && sameEntryList(prev.entries, rawEntries) ? prev.entries : rawEntries;
  const callIds = collectTurnToolCallIds(stableEntries);

  let nextResults: ReadonlyMap<string, TResult>;
  if (callIds.length === 0) {
    nextResults = EMPTY_RESULTS_MAP;
  } else {
    let matchedCount = 0;
    let unchanged = Boolean(prev);
    for (const callId of callIds) {
      const value = allResults.get(callId);
      if (value !== undefined) {
        matchedCount += 1;
        if (unchanged && prev!.results.get(callId) !== value) unchanged = false;
      } else if (unchanged && prev!.results.has(callId)) {
        unchanged = false;
      }
    }
    if (unchanged && prev && prev.results.size === matchedCount) {
      nextResults = prev.results;
    } else if (matchedCount === 0) {
      nextResults = EMPTY_RESULTS_MAP;
    } else {
      const map = new Map<string, TResult>();
      for (const callId of callIds) {
        const value = allResults.get(callId);
        if (value !== undefined) map.set(callId, value);
      }
      nextResults = map;
    }
  }

  if (prev && prev.entries === stableEntries && prev.results === nextResults) {
    return prev;
  }
  const slice: StableTurnSlice<TEntry, TResult> = { entries: stableEntries, results: nextResults };
  cache.turns.set(turnId, slice);
  return slice;
}

/** Drops cached turn entries that are no longer present in the current conversation view. */
export function pruneTurnStabilizerCache<TEntry extends TurnMemoEntry, TResult>(
  cache: TurnStabilizerCache<TEntry, TResult>,
  liveTurnIds: ReadonlySet<string>,
): void {
  for (const key of cache.turns.keys()) {
    if (!liveTurnIds.has(key)) cache.turns.delete(key);
  }
}

/** Computes a reserved display box from natural image dimensions so loading images never cause scroll jumps. */
export function computeReservedImageBox(naturalWidth?: number, naturalHeight?: number, compact?: boolean): { readonly width: number; readonly height: number } {
  if (!naturalWidth || !naturalHeight || naturalWidth <= 0 || naturalHeight <= 0) {
    return compact ? { width: 140, height: 156 } : { width: 280, height: 168 };
  }
  const isTall = isTallImage(naturalWidth, naturalHeight);
  if (compact) {
    if (isTall) return { width: 112, height: 156 };
    const scaledWidth = Math.round((naturalWidth * 156) / naturalHeight);
    return { width: Math.min(340, Math.max(48, scaledWidth)), height: 156 };
  }
  if (isTall) return { width: TALL_IMAGE_BOX, height: TALL_IMAGE_BOX };
  const scale = Math.min(1, 480 / naturalWidth, 360 / naturalHeight);
  return {
    width: Math.max(48, Math.round(naturalWidth * scale)),
    height: Math.max(48, Math.round(naturalHeight * scale)),
  };
}

const MAX_TURN_ID_MEMORY = 40;
const turnIdMemory = new Map<string, ReadonlySet<string>>();

/**
 * The ids a conversation's assistant turns went by when it was last shown. A turn is named by its first entry, but an
 * older page can add entries before it; the turn keeps its name, and the conversation remembers it for the next visit
 * (what was opened in each turn is kept by it).
 */
export function rememberedTurnIds(id: string): ReadonlySet<string> {
  return turnIdMemory.get(id) ?? new Set();
}

export function rememberTurnIds(id: string, ids: ReadonlySet<string>): void {
  if (!id) return;
  turnIdMemory.delete(id);
  turnIdMemory.set(id, ids);
  if (turnIdMemory.size > MAX_TURN_ID_MEMORY) {
    const oldest = turnIdMemory.keys().next().value;
    if (oldest !== undefined) turnIdMemory.delete(oldest);
  }
}

/** Forgets remembered turn ids (on unpair and in unit tests). */
export function clearTurnIdMemory(): void {
  turnIdMemory.clear();
}
