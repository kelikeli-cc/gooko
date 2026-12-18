// Pure linking of structured `ask_user` decisions to their immediately following user card submissions,
// absorbing pure card-answer messages into the asking assistant turn so the timeline stays continuous.
import type { ProjectedEntry } from "../../../../../src/protocol.ts";
import type { AnsweredItem, AskQuestion } from "../../decisions.ts";
import type { SendingMessage } from "./sendingEcho.ts";

export type ProjectedAssistantEntry = Extract<ProjectedEntry, { readonly kind: "assistant" }>;
export type ProjectedUserEntry = Extract<ProjectedEntry, { readonly kind: "user" }>;
export type ProjectedToolResultEntry = Extract<ProjectedEntry, { readonly kind: "tool_result" }>;

export type TimelineItem =
  | { readonly kind: "notice"; readonly id: string; readonly entry: Extract<ProjectedEntry, { readonly kind: "notice" }> }
  | { readonly kind: "compaction"; readonly id: string; readonly entry: Extract<ProjectedEntry, { readonly kind: "compaction" }> }
  | { readonly kind: "trigger"; readonly id: string; readonly entry: Extract<ProjectedEntry, { readonly kind: "trigger" }> }
  | { readonly kind: "user"; readonly id: string; readonly entry: ProjectedUserEntry }
  | { readonly kind: "assistant"; readonly id: string; readonly entries: readonly ProjectedAssistantEntry[] };

export interface TurnDecisionLinks {
  /** Answers paired with an asking turn (used for hover preview matching even when the user message stays standalone). */
  readonly answersByTurnId: ReadonlyMap<string, readonly AnsweredItem[]>;
  /** Answers actually absorbed into an assistant turn (renders the inline `DecisionReceiptCard` instead of a user bubble). */
  readonly absorbedAnswersByTurnId: ReadonlyMap<string, readonly AnsweredItem[]>;
  readonly askedQuestionsByUserId: ReadonlyMap<string, readonly AskQuestion[]>;
  readonly absorbedAnswerIds: ReadonlySet<string>;
  readonly absorbedToTurnId: ReadonlyMap<string, string>;
  readonly absorbedSendingKeys: ReadonlySet<string>;
  readonly triggerTimestampByTurnId: ReadonlyMap<string, number>;
}

function isAbsorbableAnswerEntry(entry: ProjectedUserEntry): boolean {
  if (entry.peer) return false;
  if (entry.files && entry.files.length > 0) return false;
  return true;
}

export function linkTurnDecisions(
  items: readonly TimelineItem[],
  results: ReadonlyMap<string, Pick<ProjectedToolResultEntry, "isError" | "answers">>,
  sending: readonly SendingMessage[] | undefined,
  anchorHasNewer: boolean,
  isCompacting = false,
): TurnDecisionLinks {
  const answersMap = new Map<string, readonly AnsweredItem[]>();
  const absorbedAnswersMap = new Map<string, readonly AnsweredItem[]>();
  const questionsByUser = new Map<string, readonly AskQuestion[]>();
  const absorbedIds = new Set<string>();
  const absorbedMap = new Map<string, string>();
  const absorbedSending = new Set<string>();
  const triggerMap = new Map<string, number>();
  /** Turns a message of the person's answered (not only the turn's own cards, answered while it waited). */
  const pairedTurns = new Set<string>();

  const collectAsked = (turnEntries: readonly ProjectedAssistantEntry[]): AskQuestion[] => {
    const collected: AskQuestion[] = [];
    for (const entry of turnEntries) {
      for (const part of entry.parts) {
        if (part.type !== "tool_call" || !part.questions?.length) continue;
        const askResult = results.get(part.callId);
        if (!askResult?.isError) collected.push(...part.questions);
      }
    }
    return collected;
  };

  /** What the turn's cards got while it waited on them: no message of the person's carries it (protocol 14). */
  const answeredInTurn = (turnEntries: readonly ProjectedAssistantEntry[]): AnsweredItem[] =>
    turnEntries.flatMap((entry) =>
      entry.parts.flatMap((part) => (part.type === "tool_call" && part.questions?.length ? (results.get(part.callId)?.answers ?? []) : [])),
    );

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (item.kind !== "assistant") continue;
    const inTurn = answeredInTurn(item.entries);
    if (inTurn.length > 0) {
      answersMap.set(item.id, inTurn);
      absorbedAnswersMap.set(item.id, inTurn);
    }
    const prev = items[i - 1];
    if (prev && (prev.kind === "user" || prev.kind === "notice" || prev.kind === "trigger") && typeof prev.entry.timestamp === "number") {
      triggerMap.set(item.id, prev.entry.timestamp);
    }
    // Only pair with the immediately adjacent user reply; never absorb across intervening notices or compaction dividers.
    const next = items[i + 1];
    if (next && next.kind === "user") {
      const answers = next.entry.answers ?? [];
      if (answers.length > 0) {
        const asked = collectAsked(item.entries);
        if (asked.length > 0) {
          pairedTurns.add(item.id);
          answersMap.set(item.id, [...inTurn, ...answers]);
          questionsByUser.set(next.id, asked);
          if (isAbsorbableAnswerEntry(next.entry)) {
            absorbedAnswersMap.set(item.id, [...inTurn, ...answers]);
            absorbedIds.add(next.id);
            absorbedMap.set(next.id, item.id);
          }
        }
      }
    }
  }

  // Absorb optimistic in-flight decision answers onto the trailing assistant turn so submitting never flashes a bubble,
  // unless compaction is holding the message (in which case keep the faded bubble with its "waiting for compaction" note).
  if (!anchorHasNewer && !isCompacting && sending && sending.length > 0) {
    const lastItem = items.at(-1);
    if (lastItem && lastItem.kind === "assistant" && !pairedTurns.has(lastItem.id)) {
      const asked = collectAsked(lastItem.entries);
      if (asked.length > 0) {
        const firstSending = sending[0]!;
        if (!firstSending.files?.length && !firstSending.sender && firstSending.answers && firstSending.answers.length > 0) {
          const all = [...(absorbedAnswersMap.get(lastItem.id) ?? []), ...firstSending.answers];
          answersMap.set(lastItem.id, all);
          absorbedAnswersMap.set(lastItem.id, all);
          absorbedSending.add(firstSending.key);
        }
      }
    }
  }

  return {
    answersByTurnId: answersMap,
    absorbedAnswersByTurnId: absorbedAnswersMap,
    askedQuestionsByUserId: questionsByUser,
    absorbedAnswerIds: absorbedIds,
    absorbedToTurnId: absorbedMap,
    absorbedSendingKeys: absorbedSending,
    triggerTimestampByTurnId: triggerMap,
  };
}
