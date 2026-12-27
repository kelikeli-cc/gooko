// The buttons for what a session's work can go on with. Which steps there are, their order and the message each sends
// are the server's (`steps` and `next` of `sessions.get`, src/sessions/next-steps.ts); this words them.
import type { SessionStep, SessionStepKind } from "../../../../../src/protocol.ts";
import type { SessionInfo } from "../../../../../src/shared/rpc-results.ts";
import type { PlainMessageKey } from "../../i18n.ts";

export const STEP_LABEL = {
  resolve_conflicts: "session.resolveConflicts",
  fix_ci: "session.fixCi",
  address_reviews: "session.addressReviews",
  merge: "session.mergePr",
  open_pr: "session.commitAndPr",
  finish: "tasks.markDone",
} as const satisfies Record<SessionStepKind, PlainMessageKey>;

/** The steps still to take: `finish` goes as soon as the task is finished, before the server is asked again. */
export const stepsLeft = (data: SessionInfo | undefined, done: boolean): readonly SessionStep[] =>
  (data?.steps ?? []).filter((step) => !(step.kind === "finish" && done));

/** What a step's button does: its message goes out as the person's own, or the app does it. */
export function runStep(
  step: SessionStep,
  does: { readonly onSendPrompt: (text: string) => void; readonly onOpenMerge: () => void; readonly onDone: () => void },
): void {
  if (step.prompt) does.onSendPrompt(step.prompt);
  else if (step.kind === "merge") does.onOpenMerge();
  else if (step.kind === "finish") does.onDone();
}
