// When a live turn began, as the server tells every app (`ConversationState.turnStartedAt`), and what the desktop counts
// from it. The bug: after a long pause a message took seconds to be stored (the agent starting again, memory recall), and
// meanwhile the live turn counted from the newest stored message, the one hours before: "Working 7h 28m" for a message
// just sent, then back to 0s.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { assembleTurnBase, mergeTurnDraft } from "../apps/desktop/src/turnAssembly.ts";
import { beginStartingRun, takeActiveRunForExit } from "../src/conversation-runs.ts";
import { buildConversationState, createRuntime } from "../src/conversation-runtime.ts";
import { toolStepOf } from "../src/shared/tool-step.ts";
import { scratch, TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

const HOURS_AGO = 1_000_000;
const RUN = HOURS_AGO + 8 * 3_600_000;

test("a turn is going from the moment its run opens, and counts from its own message once that is stored", () => {
  const dir = scratch("turn-started");
  const store = testStore(join(dir, "app.sqlite"));
  const id = "s1";
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id, kind: "session", cwd: dir, title: "One", status: "ready" });
  let last = 0;
  const say = (role: "user" | "assistant", at: number) => {
    last += 1;
    const entry = {
      type: "message" as const,
      id: `e${last}`,
      parentId: null,
      timestamp: new Date(at).toISOString(),
      message: { role, content: "hi", timestamp: at },
    };
    store.appendEntries(id, [entry as never]);
  };
  const runtime = createRuntime(id, false);
  const since = () => buildConversationState(runtime, store).turnStartedAt;
  say("user", HOURS_AGO);
  say("assistant", HOURS_AGO + 9_000);
  assert.equal(since(), undefined, "nothing runs");

  const run = beginStartingRun(runtime.runs, "prompt", 2)!;
  assert.equal(since(), run.startedAt, "not from the turn before");
  say("user", run.startedAt + 400);
  assert.equal(since(), run.startedAt + 400);
  say("assistant", run.startedAt + 5_000);
  assert.equal(since(), run.startedAt + 400);
  say("user", run.startedAt + 60_000);
  assert.equal(since(), run.startedAt + 60_000, "a message queued during the run begins the next turn in it");

  takeActiveRunForExit(runtime.runs);
  assert.equal(since(), undefined);
  store.close();
});

test("a thought streaming on top of the turn before counts from the live turn, not from that turn's last step", () => {
  const base = assembleTurnBase({
    entries: [{ seq: 2, id: "a1", kind: "assistant", timestamp: HOURS_AGO + 9_000, parts: [{ type: "text", text: "earlier answer" }] }],
    results: new Map(),
    streaming: true,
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
  });
  const { segments } = mergeTurnDraft(base, { streaming: true, draftParts: [{ type: "thinking", text: "next" }], startedAt: RUN + 100 });
  const step = segments.flatMap((segment) => (segment.kind === "process" ? segment.steps : [])).find((s) => s.kind === "thinking");
  assert.ok(step?.kind === "thinking");
  assert.equal(step.startedAt, RUN + 5_000);
});
