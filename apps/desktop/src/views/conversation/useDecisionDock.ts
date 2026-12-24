// State hook for the docked ask_user DecisionCard inside a conversation.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AnswerItem, PendingDecision } from "../../../../../src/protocol.ts";
import {
  type AskQuestion,
  buildAnswerItems,
  type AskDecisionAnswer as DecisionAnswer,
  formatUpdateDecisionCard,
  type PendingDecisionBatch,
} from "../../decisions.ts";
import { useT } from "../../i18n.ts";

const EMPTY_ANSWERS: Record<string, DecisionAnswer> = {};

export function useDecisionDock({
  id,
  pendingDecision,
  running,
  canAttach,
  sendAnswer,
  confirmUpdate,
}: {
  id: string;
  pendingDecision: PendingDecision | undefined;
  running: boolean;
  canAttach: boolean;
  sendAnswer: (request: string, answers: readonly AnswerItem[]) => Promise<boolean>;
  /** The owner's confirmation of a `request_update` card: starts the server update, or says why not and throws. */
  confirmUpdate: (request: string) => Promise<void>;
}) {
  const t = useT();
  const [batchState, setBatchState] = useState<{ callId: string; answers: Record<string, DecisionAnswer> } | null>(null);
  const [submittingCallId, setSubmittingCallId] = useState<string | null>(null);
  const [revealTick, setRevealTick] = useState(0);
  const [decisionResetTick, setDecisionResetTick] = useState(0);
  const activeIdRef = useRef(id);
  useLayoutEffect(() => {
    activeIdRef.current = id;
  }, [id]);
  const batchRef = useRef<{ callId: string; answers: Record<string, DecisionAnswer> } | null>(null);
  const submittingCallIdRef = useRef<string | null>(null);

  const pendingBatch = useMemo<PendingDecisionBatch | undefined>(() => {
    // A card its running turn waits on, or goes on without, shows now; any other waits for the turn to end.
    if (!canAttach || !pendingDecision || (running && !pendingDecision.inTurn)) return undefined;
    if (pendingDecision.update) {
      return formatUpdateDecisionCard(pendingDecision.callId, pendingDecision.update, {
        header: t("serverUpdate.cardHeader"),
        question: t("serverUpdate.cardQuestion"),
        current: t("serverUpdate.current"),
        target: t("serverUpdate.target"),
        commitsLabel: t("serverUpdate.changes"),
        commits: (count) => t("serverUpdate.commitCount", { count }),
      });
    }
    return pendingDecision.questions.length > 0 ? { callId: pendingDecision.callId, questions: pendingDecision.questions } : undefined;
  }, [pendingDecision, running, canAttach, t]);

  const shownCallIdRef = useRef(pendingBatch?.callId);
  useLayoutEffect(() => {
    shownCallIdRef.current = pendingBatch?.callId;
  }, [pendingBatch?.callId]);

  // Keep the dock hidden after an accepted send until `pendingBatch` actually clears or rotates,
  // avoiding a flash-back-open window between `command_result` and the next streaming/entry event.
  useEffect(() => {
    if (submittingCallId && pendingBatch?.callId !== submittingCallId) {
      if (submittingCallIdRef.current === submittingCallId) submittingCallIdRef.current = null;
      setSubmittingCallId(null);
    }
    if (batchRef.current && batchRef.current.callId !== pendingBatch?.callId) {
      batchRef.current = null;
      setBatchState(null);
    }
  }, [pendingBatch?.callId, submittingCallId]);

  const activeBatchAnswers = pendingBatch && batchState?.callId === pendingBatch.callId ? batchState.answers : EMPTY_ANSWERS;

  const dockedDecisions = useMemo<readonly AskQuestion[]>(
    () => (!pendingBatch || pendingDecision?.submitting || submittingCallId === pendingBatch.callId ? [] : pendingBatch.questions),
    [pendingBatch, pendingDecision?.submitting, submittingCallId],
  );

  const onRevealDecision = useCallback(() => {
    setRevealTick((n) => n + 1);
  }, []);

  const onDecide = useCallback(
    async (questionId: string, answer: DecisionAnswer) => {
      if (!pendingBatch) return;
      const callId = pendingBatch.callId;
      if (submittingCallIdRef.current === callId) return;
      const targetId = id;
      const prevAnswers = batchRef.current?.callId === callId ? batchRef.current.answers : EMPTY_ANSWERS;
      const nextAnswers: Record<string, DecisionAnswer> = { ...prevAnswers, [questionId]: answer };
      const nextBatch = { callId, answers: nextAnswers };
      batchRef.current = nextBatch;
      setBatchState(nextBatch);
      const allAnswered = pendingBatch.questions.every((q) => q.id in nextAnswers);
      if (!allAnswered) return;
      const answers = buildAnswerItems(
        pendingBatch.questions.map((q) => ({ question: q, answer: nextAnswers[q.id]! })),
        { approve: t("decision.approve"), decline: t("decision.decline"), skip: t("decision.skipped"), join: t("common.listJoin") },
      );
      if (answers.length === 0) {
        batchRef.current = null;
        setBatchState(null);
        setDecisionResetTick((n) => n + 1);
        return;
      }
      submittingCallIdRef.current = callId;
      setSubmittingCallId(callId);
      const resetFailedSubmit = () => {
        if (submittingCallIdRef.current === callId) submittingCallIdRef.current = null;
        if (batchRef.current?.callId === callId) {
          batchRef.current = null;
          setBatchState(null);
        }
        if (activeIdRef.current === targetId) {
          setSubmittingCallId((cur) => (cur === callId ? null : cur));
          // The next card may be there by now, with an answer begun.
          if (shownCallIdRef.current === callId) setDecisionResetTick((n) => n + 1);
        }
      };
      try {
        // Approving an update card starts the server update directly (which also resolves the update attention item).
        if (pendingBatch.updateRequest && answer === "approve") {
          await confirmUpdate(pendingBatch.updateRequest);
          return;
        }
        const ok = await sendAnswer(callId, answers);
        if (!ok) resetFailedSubmit();
      } catch {
        resetFailedSubmit();
      }
    },
    [id, pendingBatch, sendAnswer, confirmUpdate, t],
  );

  return {
    pendingBatch,
    dockedDecisions,
    activeBatchAnswers,
    revealTick,
    decisionResetTick,
    onRevealDecision,
    onDecide,
  };
}
