// Delegated settlement reporting extracted from `Gooko.#settled`.
// Preserves the exact assistant and session settlement order while keeping `Gooko` focused on orchestration.
import { assistantSlugFromId } from "../assistant.ts";
import type { SettledRun } from "../conversations.ts";
import type { GookoHome } from "../home.ts";
import type { PendingSecretRequest } from "../protocol.ts";
import { resolveAssistantSender } from "../sender-tag.ts";
import { addressedReply } from "../sessions/news.ts";
import { settledReport } from "../sessions/result-cards.ts";
import type { ConversationRow, NoteDetails, NotePriority, Store } from "../store.ts";
import { evaluateAssistantSettlement, evaluateSessionSettlement, formatActorLabel } from "./helpers.ts";

export interface SettlementReportDeps {
  readonly home: GookoHome;
  readonly store: Store;
  readonly consecutiveErrorWakes: Map<string, number>;
  readonly hasOtherActiveFollowUp: (excludeId: string, ownerConversation: string) => boolean;
  readonly waitForBatch: (ownerConversation: string) => void;
  readonly wakeOwnerIfUnblocked: (ownerConversation: string, excludeId: string) => void;
  readonly noteTo: (
    targetConversationId: string,
    subject: string,
    text: string,
    options: { readonly wake?: boolean; readonly urgent?: boolean; readonly priority?: NotePriority; readonly details?: NoteDetails },
  ) => void;
}

/** Reports a delegated assistant conversation's settled turn back to its owning conversation when `followUp` is armed. */
export function reportAssistantSettlement(
  deps: SettlementReportDeps,
  row: ConversationRow,
  run: SettledRun,
  input: { readonly manualAbort: boolean; readonly pendingSecret?: PendingSecretRequest; readonly repliedToOwner: boolean },
): void {
  if (!row.followUp) return;
  const targetOwner = row.ownerConversation;
  if (targetOwner === row.id) {
    deps.store.setFollowUp(row.id, false);
    return;
  }
  const labelId = assistantSlugFromId(row.id) ?? row.id;
  const rpt = settledReport(deps.store, row, run, input.manualAbort, "assistant", input.pendingSecret);
  const decision = evaluateAssistantSettlement({
    manualAbort: input.manualAbort,
    aborted: run.aborted,
    exited: run.exited,
    hasError: Boolean(rpt.last?.error),
    hasPendingQuestions: rpt.pendingQuestions.length > 0,
    hasPendingSecret: Boolean(input.pendingSecret),
    urgent: rpt.urgent,
    hasOtherActiveFollowUp: deps.hasOtherActiveFollowUp(row.id, targetOwner),
    repliedToOwner: input.repliedToOwner,
  });
  deps.store.setFollowUp(row.id, decision.nextFollowUp);
  if (decision.waitForBatch) deps.waitForBatch(targetOwner);
  if (decision.sendNote) {
    const msg = `Assistant "${row.title}" (${labelId}) ${rpt.outcome}. ${rpt.questionNote}${rpt.reply}`;
    deps.noteTo(targetOwner, row.id, msg, { wake: decision.wake, urgent: decision.urgent, priority: decision.priority, details: rpt.details });
  }
  if (decision.unblockSiblings) deps.wakeOwnerIfUnblocked(targetOwner, row.id);
}

/** Reports a coding/task session's settled turn back to its owning assistant (or `@`-addressed reply) and updates error breaker state. */
export function reportSessionSettlement(
  deps: SettlementReportDeps,
  row: ConversationRow,
  run: SettledRun,
  input: { readonly intentionalAbort: boolean; readonly pendingSecret?: PendingSecretRequest },
): void {
  const { outcome, questionNote, reply, last, pendingQuestions, details } = settledReport(
    deps.store,
    row,
    run,
    input.intentionalAbort,
    "session",
    input.pendingSecret,
  );
  const ownerId = row.ownerConversation;
  const decision = evaluateSessionSettlement({
    ownerConversation: ownerId,
    followUp: row.followUp,
    actors: run.actors,
    aborted: run.aborted || Boolean(last?.aborted || last?.leakedToolCall),
    exited: run.exited,
    abortedBy: run.abortedBy,
    decisionAnswerContinuation: run.decisionAnswerContinuation,
    hasError: Boolean(last?.error),
    hasPendingQuestions: pendingQuestions.length > 0,
    hasPendingSecret: Boolean(input.pendingSecret),
    hasOtherActiveFollowUp: deps.hasOtherActiveFollowUp(row.id, ownerId),
    consecutiveErrorWakes: deps.consecutiveErrorWakes.get(row.id) ?? 0,
  });
  if (decision.nextFollowUp !== row.followUp) {
    deps.store.setFollowUp(row.id, decision.nextFollowUp);
  }
  if (decision.resetErrorBreaker) {
    deps.consecutiveErrorWakes.delete(row.id);
  } else if (decision.incrementErrorBreaker) {
    deps.consecutiveErrorWakes.set(row.id, (deps.consecutiveErrorWakes.get(row.id) ?? 0) + 1);
  }
  const actorList = run.actors.map((a) => formatActorLabel(a) ?? "unknown").join(",") || "none";
  console.log(
    `${new Date().toISOString()} settle ${row.id} owner=${ownerId} wake=${decision.wake} urgent=${decision.urgent} priority=${decision.notePriority} followUp=${row.followUp}->${decision.nextFollowUp} reason=${decision.reason} actors=${actorList}`,
  );
  const addressed = addressedReply(row, decision.reason, run.actors, last?.text, () => resolveAssistantSender(deps.home, deps.store, ownerId).name);
  if (addressed) deps.noteTo(ownerId, row.id, addressed, { wake: true, priority: "action", details: { ...details, addressed: true } });
  // Only to an assistant waiting on the run; one that is not looks the session up when it needs to.
  else if (row.followUp || decision.wake) {
    deps.noteTo(ownerId, row.id, `Session "${row.title}" (${row.id}) ${outcome}. ${questionNote}${reply}`, {
      wake: decision.wake,
      urgent: decision.urgent,
      priority: decision.notePriority,
      details,
    });
  }
  if (decision.reason === "delegated_batched") deps.waitForBatch(ownerId);
  if (decision.unblockSiblings) {
    deps.wakeOwnerIfUnblocked(ownerId, row.id);
  }
}
