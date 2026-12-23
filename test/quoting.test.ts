// Quoting a message to reply to it on the desktop (apps/desktop/src/views/conversation/quoting.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { quotedSeq } from "../apps/desktop/src/views/conversation/quoting.ts";
import type { AssistantPart, ProjectedEntry } from "../src/protocol.ts";

const user = (seq: number): ProjectedEntry => ({ seq, id: `e${seq}`, kind: "user", text: "hi" });
const said = (seq: number, text: string): ProjectedEntry => ({ seq, id: `e${seq}`, kind: "assistant", parts: [{ type: "text", text }] });
const called = (seq: number): ProjectedEntry => ({
  seq,
  id: `e${seq}`,
  kind: "assistant",
  parts: [{ type: "tool_call", callId: `c${seq}`, name: "bash", args: {}, step: { kind: "run" } } as unknown as AssistantPart],
});
const result = (seq: number): ProjectedEntry => ({
  seq,
  id: `e${seq}`,
  kind: "tool_result",
  callId: `c${seq - 1}`,
  toolName: "bash",
  isError: false,
  output: "ok",
});

test("a quote of a turn leads back to its answer, not to a step the jump would open, nor into the next turn", () => {
  const entries = [user(1), called(2), result(3), said(4, "Done."), user(5), said(6, "Next.")];
  assert.equal(quotedSeq(entries, "e2"), 4);
  assert.equal(quotedSeq(entries, "e5"), 5);
});

test("a message not stored yet has nowhere to lead back to", () => {
  assert.equal(quotedSeq([user(1)], "sending-k1"), undefined);
});
