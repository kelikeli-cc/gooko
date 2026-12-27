// How the entries table is cut into windows for the apps: a page around an anchor (`conversations.history.getAround`) and where a turn
// begins, so a snapshot or a history page never starts inside one (src/shared/turn-start.ts).
import type { StatementSync } from "node:sqlite";
import type { InputIntent } from "./protocol.ts";
import { INTENT_POLICIES, isTriggerIntent } from "./shared/timeline-events.ts";
import { NOT_TURN_START_INTENTS } from "./shared/turn-start.ts";
import type { EntryRow } from "./store.ts";
import { asRows, ENTRY_SELECT, type EntrySql, toEntryRow } from "./store-format.ts";

type Prepare = (sql: string) => StatementSync;

const quoted = (values: readonly string[]) => values.map((value) => `'${value}'`).join(", ");
const TRIGGER_INTENTS = Object.keys(INTENT_POLICIES).filter((intent) => isTriggerIntent(intent as InputIntent));
// The host's side of `opensTurn`: an owner's message (not a reply to questions, not a greeting), or a trigger, stored
// as a user message (a prompt with a trigger intent) or as a shown custom message (a job or a PR follow-up waking it).
const TURN_START_SQL = `SELECT seq, timestamp_ms FROM entries WHERE conversation_id = ? AND seq BETWEEN ? AND ? AND (
  (entry_type = 'message' AND role = 'user' AND COALESCE(intent, 'chat') NOT IN (${quoted(NOT_TURN_START_INTENTS)}))
  OR (entry_type = 'custom_message' AND intent IN (${quoted(TRIGGER_INTENTS)}) AND json_extract(entry, '$.display') = 1)
) ORDER BY seq DESC LIMIT 1`;

/** The newest seq from `fromSeq` to `toSeq` (both included) whose message begins a turn. */
export function turnStartBetween(prepare: Prepare, conversationId: string, fromSeq: number, toSeq: number): number | undefined {
  return (prepare(TURN_START_SQL).get(conversationId, fromSeq, toSeq) as { seq: number } | undefined)?.seq;
}

/** When the newest message that begins a turn was stored (ms). */
export function turnOpenedAt(prepare: Prepare, conversationId: string): number | undefined {
  const row = prepare(TURN_START_SQL).get(conversationId, 1, Number.MAX_SAFE_INTEGER) as { timestamp_ms: number | null } | undefined;
  return row?.timestamp_ms ?? undefined;
}

/** Context window centered around `anchorSeq` (`0` = latest tail), oldest first, with flags for whether older/newer entries exist. */
export function entriesAround(
  prepare: Prepare,
  conversationId: string,
  anchorSeq: number,
  before: number,
  after: number,
): { readonly entries: EntryRow[]; readonly hasOlder: boolean; readonly hasNewer: boolean } {
  const safeBefore = Number.isFinite(before) ? Math.max(0, Math.min(80, Math.floor(before))) : 25;
  const safeAfter = Number.isFinite(after) ? Math.max(0, Math.min(80, Math.floor(after))) : 25;
  const effectiveAnchor = anchorSeq > 0 ? anchorSeq : Number.MAX_SAFE_INTEGER;
  const olderRows = asRows<EntrySql>(
    prepare(`${ENTRY_SELECT} WHERE conversation_id = ? AND seq <= ? ORDER BY seq DESC LIMIT ?`).all(conversationId, effectiveAnchor, safeBefore + 2),
  );
  const hasOlder = olderRows.length > safeBefore + 1;
  const keptOlder = (hasOlder ? olderRows.slice(0, safeBefore + 1) : olderRows).reverse();

  const newerRows =
    anchorSeq > 0
      ? asRows<EntrySql>(
          prepare(`${ENTRY_SELECT} WHERE conversation_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?`).all(conversationId, anchorSeq, safeAfter + 1),
        )
      : [];
  const hasNewer = newerRows.length > safeAfter;
  const keptNewer = hasNewer ? newerRows.slice(0, safeAfter) : newerRows;
  return { entries: [...keptOlder, ...keptNewer].map(toEntryRow), hasOlder, hasNewer };
}
