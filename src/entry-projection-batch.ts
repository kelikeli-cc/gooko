// Projects the entries of a conversation as they go to the apps: each one by `projectEntry` (src/entry-projection.ts),
// with what it takes from the entries stored before it (the time before a message, the call a result answers, what its
// turn has come to), looked up in the batch or read back from the store. The same entry says the same however it is sent.

import { asRecord, parseTimestampMs, projectEntry, strField, type ToolCallContext } from "./entry-projection.ts";
import type { FileRefRow } from "./files/types.ts";
import type { GookoHome } from "./home.ts";
import type { ProjectedEntry } from "./protocol.ts";
import { resolveAssistantSender } from "./sender-tag.ts";
import { isLongTermId, isMainId } from "./shared/conversation-ids.ts";
import { leavesReceipt } from "./shared/receipts.ts";
import { toolDurationMs } from "./shared/step-time.ts";
import { lastTurnStart, type TurnTally, tallyEntries } from "./shared/turn-tally.ts";
import { carriedWrapUps } from "./shared/wrap-up.ts";
import type { EntryRow, Store } from "./store.ts";

/** The tool calls an assistant message makes, by call id. */
function toolCallsOf(row: EntryRow): [string, ToolCallContext][] {
  const raw = asRecord(row.entry);
  const message = asRecord(raw?.message);
  if (strField(raw, "type") !== "message" || strField(message, "role") !== "assistant" || !Array.isArray(message?.content)) return [];
  const at = parseTimestampMs(raw?.timestamp);
  const out: [string, ToolCallContext][] = [];
  for (const rawBlock of message.content) {
    const block = asRecord(rawBlock);
    const callId = strField(block, "id");
    const name = strField(block, "name");
    if (strField(block, "type") === "toolCall" && callId && name) out.push([callId, { name, args: block?.arguments, ...(at !== undefined ? { at } : {}) }]);
  }
  return out;
}

/** What a tool result row answers and whether its call has to be looked up: only for a time nobody measured or a receipt. */
function resultCallNeed(row: EntryRow, receipts: boolean): { readonly callId: string } | undefined {
  const raw = asRecord(row.entry);
  const message = asRecord(raw?.message);
  if (strField(raw, "type") !== "message" || strField(message, "role") !== "toolResult") return undefined;
  const callId = strField(message, "toolCallId");
  if (!callId) return undefined;
  const toolName = strField(message, "toolName");
  const untimed = toolDurationMs(row.toolDurationMs, undefined, undefined) === undefined;
  return untimed || (receipts && (!toolName || leavesReceipt(toolName))) ? { callId } : undefined;
}

/** How many assistant messages before a batch are read for the call of a result at its start: its caller, and one more to be safe. */
const CALLER_LOOKBACK = 2;

/**
 * Projects a batch of `EntryRow`s, contiguous and oldest first, each with what its turn has come to at it
 * (`src/shared/turn-tally.ts`); a batch that starts inside a turn goes on from that turn's entries before it.
 */
export function projectEntries(
  home: GookoHome,
  store: Store,
  conversationId: string,
  rows: readonly EntryRow[],
  fileRefsByEntryId?: ReadonlyMap<string, readonly FileRefRow[]>,
): ProjectedEntry[] {
  const first = rows[0];
  const last = rows.at(-1);
  if (!first || !last) return [];
  const scope: ProjectionScope = { home, store, conversationId };
  const projected = projectRows(scope, rows, fileRefsByEntryId);
  const { entries, tally } = tallyEntries(
    projected,
    tallyBefore(
      scope,
      first.seq,
      projected.find((entry) => entry.kind !== "hidden"),
    ),
  );
  rememberTally(store, conversationId, { seq: last.seq, entryId: last.entryId, tally });
  return entries;
}

interface TallyAt {
  readonly seq: number;
  readonly entryId: string;
  readonly tally: TurnTally;
}

/** The tally at the newest entry projected of each conversation, so a long turn is not read again for each entry it adds. */
const tallies = new WeakMap<Store, Map<string, TallyAt>>();
const MAX_TALLIES = 64;

function rememberTally(store: Store, conversationId: string, at: TallyAt): void {
  const kept = tallies.get(store) ?? new Map<string, TallyAt>();
  tallies.set(store, kept);
  const newest = kept.get(conversationId);
  if (newest && newest.seq > at.seq && store.entryIdAt(conversationId, newest.seq) === newest.entryId) return;
  kept.delete(conversationId);
  kept.set(conversationId, at);
  const [oldest] = kept.keys();
  if (kept.size > MAX_TALLIES && oldest !== undefined) kept.delete(oldest);
}

const FIRST_LOOKBACK = 32;

/**
 * The tally of the turn that the entries from `seq` on go on with, read back only as far as that turn's start. `next`:
 * the first of them that is shown; when it begins a turn itself, what came before is not needed.
 */
function tallyBefore(scope: ProjectionScope, seq: number, next: ProjectedEntry | undefined): TurnTally {
  const { store, conversationId } = scope;
  const newest = tallies.get(store)?.get(conversationId);
  if (newest?.seq === seq - 1 && store.entryIdAt(conversationId, newest.seq) === newest.entryId) return newest.tally;
  let turn: ProjectedEntry[] = [];
  let from: number | undefined = seq;
  for (let size = FIRST_LOOKBACK; ; size *= 2) {
    const start = lastTurnStart(next ? [...turn, next] : turn);
    if (start !== undefined || from === undefined) return tallyEntries(turn.slice(start ?? 0)).tally;
    const older = store.entries(conversationId, size, from);
    turn = [...projectRows(scope, older, undefined, false), ...turn];
    from = older.length < size ? undefined : older[0]?.seq;
  }
}

interface ProjectionScope {
  readonly home: GookoHome;
  readonly store: Store;
  readonly conversationId: string;
}

/**
 * Projects rows one by one using batched command metadata lookup and pre-resolved `file_refs`. What an entry
 * takes from the entries before it (when the one before a message was stored, the call a result answers) comes from
 * the batch when it is there and from the store when the batch starts after it. `links` false leaves the text's file
 * targets as they are: enough to count a turn by.
 */
function projectRows(
  { home, store, conversationId }: ProjectionScope,
  rows: readonly EntryRow[],
  fileRefsByEntryId?: ReadonlyMap<string, readonly FileRefRow[]>,
  links = true,
): ProjectedEntry[] {
  const keys = rows.map((row) => row.commandKey).filter((k): k is string => Boolean(k));
  const metaByKey = keys.length > 0 ? store.commandMetaBatch(keys) : undefined;
  const resolvePeer = (convId: string) => resolveAssistantSender(home, store, convId);
  const longTerm = isLongTermId(conversationId);
  const refsMap =
    fileRefsByEntryId ??
    store.files.entryRefs(
      conversationId,
      rows.map((r) => r.entryId),
    );
  const receipts = isMainId(conversationId);
  const calls = new Map<string, ToolCallContext>();
  // The assistant messages just before the batch, read once and only when a result at its start needs its call.
  let callsBefore: Map<string, ToolCallContext> | undefined;
  const callOf = (row: EntryRow): ToolCallContext | undefined => {
    const need = resultCallNeed(row, receipts);
    if (!need) return undefined;
    const inBatch = calls.get(need.callId);
    if (inBatch || !rows[0]) return inBatch;
    callsBefore ??= new Map(store.assistantEntriesBefore(conversationId, rows[0].seq, CALLER_LOOKBACK).flatMap(toolCallsOf));
    return callsBefore.get(need.callId);
  };
  // The `wrap_up` each reply carries from the message before it; at the batch's start that one is read from the store.
  const wrapUps = carriedWrapUps(
    rows.map((row) => row.entry),
    () => (rows[0] ? store.entries(conversationId, 2, rows[0].seq).map((row) => row.entry) : []),
  );
  // When the entry stored before each row was stored: the row before it in the batch, else the store's.
  let lastSeq: number | undefined;
  let lastAt: number | undefined;
  return rows.map((row, index) => {
    const isAssistant = asRecord(asRecord(row.entry)?.message)?.role === "assistant";
    const wrapUp = wrapUps[index];
    const previousAt = !isAssistant ? undefined : lastSeq === row.seq - 1 && lastAt !== undefined ? lastAt : store.entryTimeBefore(conversationId, row.seq);
    const projected = projectEntry(row, {
      ...(links ? { home, store, conversationId } : {}),
      cmdMeta: row.commandKey ? metaByKey?.get(row.commandKey) : undefined,
      resolvePeer,
      fileRefs: refsMap.get(row.entryId),
      longTerm,
      ...(previousAt !== undefined ? { previousAt } : {}),
      call: callOf(row),
      receipts,
      ...(wrapUp ? { wrapUp } : {}),
    });
    for (const [callId, call] of toolCallsOf(row)) calls.set(callId, call);
    const at = parseTimestampMs(asRecord(row.entry)?.timestamp);
    // A row without a time keeps the time before it, as long as no row is missing in between.
    if (at !== undefined) lastAt = at;
    else if (lastSeq !== row.seq - 1) lastAt = undefined;
    lastSeq = row.seq;
    return projected;
  });
}
