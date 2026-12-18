// When a live turn began, as the apps count it (src/shared/turn-start.ts `liveTurnStartedAt`; iOS `LiveTurnStart`).
// The bug: after a long pause a message took seconds to be stored (Pi starting again, memory recall), and meanwhile the
// apps counted the live turn from the newest stored message, the one hours before: "Working 7h 28m" for a message just
// sent, then back to 0s. The run's own time comes with `running` and holds until the turn's message is stored.
import assert from "node:assert/strict";
import { test } from "node:test";
import { assembleTurnBase, mergeTurnDraft } from "../apps/desktop/src/turnAssembly.ts";
import { toolStepOf } from "../src/shared/tool-step.ts";
import { liveTurnStartedAt } from "../src/shared/turn-start.ts";

const HOURS_AGO = 1_000_000;
const RUN = HOURS_AGO + 8 * 3_600_000;

const earlier = [
  { kind: "user", timestamp: HOURS_AGO },
  { kind: "assistant", timestamp: HOURS_AGO + 9_000 },
];

test("a run whose message is not stored yet counts from the run, never from the turn before it", () => {
  assert.equal(liveTurnStartedAt(RUN, earlier), RUN);
  // A hidden entry or a tool result of the earlier turn stops the look back the same way.
  assert.equal(liveTurnStartedAt(RUN, [...earlier, { kind: "hidden", timestamp: HOURS_AGO + 9_500 }]), RUN);
  // Nothing stored at all: the run.
  assert.equal(liveTurnStartedAt(RUN, []), RUN);
});

test("once the message that began the turn is stored, the turn counts from it, as its time when it is done", () => {
  const stored = [...earlier, { kind: "hidden", timestamp: RUN + 400 }, { kind: "user", timestamp: RUN + 400 }, { kind: "assistant", timestamp: RUN + 5_000 }];
  assert.equal(liveTurnStartedAt(RUN, stored), RUN + 400);
  // A trigger (a job, a PR follow-up) that woke the agent begins a turn too.
  assert.equal(liveTurnStartedAt(RUN, [...earlier, { kind: "trigger", timestamp: RUN + 50 }]), RUN + 50);
  // A message queued during the run begins the next turn within it.
  assert.equal(liveTurnStartedAt(RUN, [...stored, { kind: "user", timestamp: RUN + 60_000 }]), RUN + 60_000);
  // A reply to questions does not begin a turn: the run's time holds.
  assert.equal(liveTurnStartedAt(RUN, [...earlier, { kind: "user", answers: [{}], timestamp: RUN + 300 }]), RUN);
});

test("without the run's time (a server from before it) there is no count, not a guessed one", () => {
  assert.equal(liveTurnStartedAt(undefined, earlier), undefined);
});

test("a thought streaming on top of the turn before counts from the live turn, not from that turn's last step", () => {
  const base = assembleTurnBase({
    entries: [{ seq: 2, id: "a1", kind: "assistant", timestamp: HOURS_AGO + 9_000, parts: [{ type: "text", text: "earlier answer" }] }],
    results: new Map(),
    streaming: true,
    triggerTimestamp: HOURS_AGO,
  });
  const thoughtSince = (startedAt?: number) => {
    const { segments } = mergeTurnDraft(base, { streaming: true, draftParts: [{ type: "thinking", text: "xxx" }], startedAt });
    const step = segments.flatMap((segment) => (segment.kind === "process" ? segment.steps : [])).find((s) => s.kind === "thinking");
    assert.ok(step?.kind === "thinking");
    return step.startedAt;
  };
  assert.equal(thoughtSince(RUN), RUN);
  assert.equal(thoughtSince(undefined), undefined);
});

test("a later thought in the same live turn counts from the step before it, as before", () => {
  const base = assembleTurnBase({
    entries: [
      {
        seq: 2,
        id: "a1",
        kind: "assistant",
        timestamp: RUN + 2_000,
        parts: [{ type: "tool_call", callId: "c1", name: "bash", args: {}, step: toolStepOf("bash", {}) }],
      },
    ],
    results: new Map([["c1", { seq: 3, id: "r1", kind: "tool_result", callId: "c1", timestamp: RUN + 5_000, isError: false, output: "ok" }]]),
    streaming: true,
    triggerTimestamp: RUN + 100,
  });
  const { segments } = mergeTurnDraft(base, { streaming: true, draftParts: [{ type: "thinking", text: "next" }], startedAt: RUN + 100 });
  const step = segments.flatMap((segment) => (segment.kind === "process" ? segment.steps : [])).find((s) => s.kind === "thinking");
  assert.ok(step?.kind === "thinking");
  assert.equal(step.startedAt, RUN + 5_000);
});
