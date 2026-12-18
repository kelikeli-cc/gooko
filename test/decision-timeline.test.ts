// Where the desktop draws what the person chose on an `ask_user` card (apps/desktop/src/views/conversation/decisionTimeline.ts):
// answered while the turn waited (protocol 14), the answers come with the call's result and no message of theirs
// carries them; answered after the turn ended, their message is folded into the turn that asked. A turn may have both.
import assert from "node:assert/strict";
import { test } from "node:test";
import { linkTurnDecisions, type TimelineItem } from "../apps/desktop/src/views/conversation/decisionTimeline.ts";
import type { AnswerItem, PendingDecisionQuestion, ProjectedEntry } from "../src/protocol.ts";
import { toolStepOf } from "../src/shared/tool-step.ts";

type AssistantEntry = Extract<ProjectedEntry, { kind: "assistant" }>;
type ToolResult = Extract<ProjectedEntry, { kind: "tool_result" }>;

const question = (callId: string): PendingDecisionQuestion => ({
  id: `${callId}:0`,
  callId,
  index: 0,
  question: "Deploy now?",
  kind: "decision",
  multiSelect: false,
  options: [],
});
const asking = (seq: number, callId: string): AssistantEntry => ({
  seq,
  id: `a${seq}`,
  kind: "assistant",
  parts: [{ type: "tool_call", callId, name: "ask_user", args: {}, step: toolStepOf("ask_user", {}), questions: [question(callId)] }],
});
const inTurn: AnswerItem[] = [{ question: "Deploy now?", answer: "Yes" }];
const later: AnswerItem[] = [{ question: "Deploy now?", answer: "Wait" }];

test("answers a turn's own cards got while it waited are its receipt, and come before a later card's answer", () => {
  const results = new Map<string, Pick<ToolResult, "isError" | "answers">>([
    ["ask-1", { isError: false, answers: inTurn }],
    ["ask-2", { isError: false }],
  ]);
  const alone: TimelineItem[] = [{ kind: "assistant", id: "t1", entries: [asking(1, "ask-1")] }];
  const linked = linkTurnDecisions(alone, results, undefined, false);
  assert.deepEqual(linked.absorbedAnswersByTurnId.get("t1"), inTurn);
  assert.equal(linked.absorbedAnswerIds.size, 0, "no message of the person's carries them");

  // The same turn then asked again, was parked, and the person's answer came as a message.
  const user: ProjectedEntry = { seq: 4, id: "u4", kind: "user", text: "Deploy now?: Wait", answers: later };
  const both: TimelineItem[] = [
    { kind: "assistant", id: "t1", entries: [asking(1, "ask-1"), asking(3, "ask-2")] },
    { kind: "user", id: "u4", entry: user },
  ];
  const joined = linkTurnDecisions(both, results, undefined, false);
  assert.deepEqual(joined.absorbedAnswersByTurnId.get("t1"), [...inTurn, ...later]);
  assert.deepEqual([...joined.absorbedAnswerIds], ["u4"]);
});
