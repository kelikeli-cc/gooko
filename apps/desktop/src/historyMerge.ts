// Pure snapshot/history merge helpers shared by the desktop renderer and Node unit tests.
import type { ProjectedEntry } from "../../../src/protocol.ts";

/**
 * Preserves already-paged older entries across a fresh snapshot when the epoch matches and the older window overlaps
 * the snapshot's first seq (mirroring iOS `ConversationReducer.applySnapshot(_:preserving:)`).
 */
export function mergeSnapshotEntries(
  previous: { readonly loaded: boolean; readonly epoch?: number; readonly mediaRev?: number; readonly entries: readonly ProjectedEntry[] },
  incoming: { readonly epoch: number; readonly mediaRev?: number; readonly entries: readonly ProjectedEntry[] },
): ProjectedEntry[] {
  const next = [...incoming.entries];
  if (!previous.loaded) return next;
  if (previous.epoch !== undefined && previous.epoch !== incoming.epoch) return next;
  if (previous.mediaRev !== undefined && incoming.mediaRev !== undefined && previous.mediaRev !== incoming.mediaRev) return next;
  const firstSeq = next[0]?.seq;
  if (firstSeq === undefined || !previous.entries.some((e) => e.seq === firstSeq)) return next;
  const older: ProjectedEntry[] = [];
  for (const entry of previous.entries) {
    if (entry.seq >= firstSeq) break;
    older.push(entry);
  }
  return older.length > 0 ? [...older, ...next] : next;
}

/** Whether these entries, in order, reach over `seq`: a jump to it finds its row without asking for more. */
export function coversSeq(entries: readonly ProjectedEntry[], seq: number): boolean {
  const [first, last] = [entries[0], entries.at(-1)];
  return first !== undefined && last !== undefined && first.seq <= seq && seq <= last.seq;
}

/** Strict in-place replacement for `entry_updated`: never appends, bumps `total`, or clears the draft. */
export function applyEntryUpdateToView<T extends { readonly mediaRev?: number; readonly entries: readonly ProjectedEntry[] }>(
  view: T,
  entry: ProjectedEntry,
  incomingMediaRev: number,
): T {
  const mediaRev = Math.max(view.mediaRev ?? 0, incomingMediaRev);
  const idx = view.entries.findIndex((e) => e.seq === entry.seq);
  if (idx === -1) return mediaRev !== view.mediaRev ? { ...view, mediaRev } : view;
  const entries = [...view.entries];
  entries[idx] = entry;
  return { ...view, mediaRev, entries };
}
