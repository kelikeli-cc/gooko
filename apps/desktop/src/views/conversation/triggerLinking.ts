// Pure linking of system wake-up triggers (`jobs`, `pr-follow`) into their immediately following assistant turn,
// so system triggers fold into the turn's collapsed `TurnProcess` header instead of taking a chat bubble.
// Kept DOM-free for fast Node unit tests.

import { type ParsedSystemTrigger, shouldAbsorbTrigger } from "../../../../../src/shared/timeline-events.ts";

export interface TriggerTimelineItem {
  readonly kind: "trigger";
  readonly id: string;
  readonly trigger: ParsedSystemTrigger;
  readonly absorb?: boolean;
  readonly timestamp?: number;
}

export type TriggerLinkableItem = TriggerTimelineItem | { readonly kind: "notice" | "compaction" | "user" | "assistant"; readonly id: string };

export interface SystemTriggerLinks {
  /** Triggers absorbed into a following assistant turn, in chronological order. */
  readonly triggersByTurnId: ReadonlyMap<string, readonly TriggerTimelineItem[]>;
  /** Trailing triggers absorbed into an active standalone live turn (before the first stored assistant entry arrives). */
  readonly liveTriggers: readonly TriggerTimelineItem[];
  /** Trigger item ids folded into an assistant turn (omitted from standalone rows). */
  readonly absorbedTriggerIds: ReadonlySet<string>;
  /** Maps absorbed trigger ids to their host assistant turn id (for search jump highlighting). */
  readonly absorbedTriggerToTurnId: ReadonlyMap<string, string>;
  /** Earliest absorbed trigger timestamp per turn id (for accurate elapsed duration). */
  readonly triggerTimestampByTurnId: ReadonlyMap<string, number>;
}

/**
 * Folds absorbable system triggers (`jobs`, `pr-follow`, `secret`) into the immediately following assistant turn.
 * Triggers marked `quiet-line` (like `task-handover`) stay standalone above the turn so the person sees what started it.
 * If absorbable triggers sit at the very end while a standalone live turn is already streaming, folds them into `liveTriggers`.
 * Any unabsorbed trigger (e.g. a turn that aborted before emitting anything) stays visible as a quiet `NotesLine`.
 */
export function linkSystemTriggers(items: readonly TriggerLinkableItem[], hasStandaloneLiveTurn: boolean): SystemTriggerLinks {
  const triggersByTurnId = new Map<string, readonly TriggerTimelineItem[]>();
  const absorbedTriggerIds = new Set<string>();
  const absorbedTriggerToTurnId = new Map<string, string>();
  const triggerTimestampByTurnId = new Map<string, number>();
  let liveTriggers: TriggerTimelineItem[] = [];

  let i = 0;
  while (i < items.length) {
    const item = items[i]!;
    if (item.kind !== "trigger" || !(item.absorb ?? shouldAbsorbTrigger(item.trigger))) {
      i += 1;
      continue;
    }
    const run: TriggerTimelineItem[] = [item];
    let j = i + 1;
    while (j < items.length) {
      const candidate = items[j]!;
      if (candidate.kind !== "trigger" || !(candidate.absorb ?? shouldAbsorbTrigger(candidate.trigger))) break;
      run.push(candidate);
      j += 1;
    }
    const next = items[j];
    if (next?.kind === "assistant") {
      triggersByTurnId.set(next.id, run);
      for (const trig of run) {
        absorbedTriggerIds.add(trig.id);
        absorbedTriggerToTurnId.set(trig.id, next.id);
      }
      const firstTs = run[0]?.timestamp;
      if (typeof firstTs === "number" && Number.isFinite(firstTs)) triggerTimestampByTurnId.set(next.id, firstTs);
    } else if (next === undefined && hasStandaloneLiveTurn) {
      liveTriggers = run;
      for (const trig of run) absorbedTriggerIds.add(trig.id);
    }
    i = j;
  }

  return {
    triggersByTurnId,
    liveTriggers,
    absorbedTriggerIds,
    absorbedTriggerToTurnId,
    triggerTimestampByTurnId,
  };
}
