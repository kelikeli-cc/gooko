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
  /** Whether a background command of this conversation will start its next turn when it ends. */
  readonly awaitsJob: (row: ConversationRow) => boolean;
  readonly wakeOwnerIfUnblocked: (ownerConversation: string, excludeId: string) => void;
  readonly noteTo: (
    targetConversationId: string,
    subject: string,
    text: string,
    options: { readonly wake?: boolean; readonly urgent?: boolean; readonly priority?: NotePriority; readonly details?: NoteDetails },
  ) => void;
}

/** Whether other work handed out in the same turn (`siblings`) still has a result to come. */
export function hasOtherActiveFollowUp(
  store: Store,
  siblings: readonly string[],
  working: (row: ConversationRow) => boolean,
  excludeId: string,
  ownerConversation: string,
): boolean {
  if (store.hasPendingFollowUpSession(ownerConversation, excludeId, siblings)) return true;
  return siblings.some((id) => {
    const row = store.conversation(id);
    if (!row || row.status === "archived" || !row.followUp || row.ownerConversation !== ownerConversation) return false;
    return row.status === "preparing" || working(row);
  });
}

const WAITING = "is not done: it waits for a background command, goes on when that ends, and reports back then.";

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
    awaitsJob: deps.awaitsJob(row),
  });
  deps.store.setFollowUp(row.id, decision.nextFollowUp);
  if (decision.waitForBatch) deps.waitForBatch(targetOwner);
  if (decision.sendNote) {
    const msg = `Assistant "${row.title}" (${labelId}) ${decision.waiting ? WAITING : `${rpt.outcome}.`} ${rpt.questionNote}${rpt.reply}`;
    // No card for the words it waits with: the one of its result comes later.
    const details = decision.waiting ? undefined : rpt.details;
    deps.noteTo(targetOwner, row.id, msg, { wake: decision.wake, urgent: decision.urgent, priority: decision.priority, details });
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
    awaitsJob: deps.awaitsJob(row),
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
    const waiting = decision.reason === "delegated_waiting";
    deps.noteTo(ownerId, row.id, `Session "${row.title}" (${row.id}) ${waiting ? WAITING : `${outcome}.`} ${questionNote}${reply}`, {
      wake: decision.wake,
      urgent: decision.urgent,
      priority: decision.notePriority,
      details: waiting ? undefined : details,
    });
  }
  if (decision.reason === "delegated_batched") deps.waitForBatch(ownerId);
  if (decision.unblockSiblings) {
    deps.wakeOwnerIfUnblocked(ownerId, row.id);
  }
}

/** The person stops a background command in the app. When delegated work waited for it, no turn comes any more to report it. */
export function stopJobFor(deps: SettlementReportDeps, row: ConversationRow, running: boolean, halt: () => { readonly description: string }): void {
  const waited = row.followUp && row.ownerConversation !== row.id && deps.awaitsJob(row);
  const job = halt();
  if (!waited || running || deps.awaitsJob(row) || deps.store.attention.hasOpen(row.id)) return;
  deps.store.setFollowUp(row.id, false);
  const wake = !deps.hasOtherActiveFollowUp(row.id, row.ownerConversation);
  const who = row.kind === "session" ? "Session" : "Assistant";
  const text = `${who} "${row.title}" (${row.id}) is not done and stands still: your person stopped the background command it waited for ("${job.description}").`;
  deps.noteTo(row.ownerConversation, row.id, text, { wake, priority: "action" });
  if (!wake) deps.waitForBatch(row.ownerConversation);
}
