// Quoting a message to reply to it on the desktop (apps/desktop/src/views/conversation/quoting.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { quotedSeq } from "../apps/desktop/src/views/conversation/quoting.ts";
import type { AssistantPart, ProjectedEntry } from "../src/protocol.ts";

const turnEntry = (seq: number, ...parts: AssistantPart[]): ProjectedEntry => ({ seq, id: `e${seq}`, kind: "assistant", parts });
const call = (callId: string) => ({ type: "tool_call", callId, name: "bash", args: {}, step: { kind: "run" } }) as unknown as AssistantPart;

test("a quote of a turn leads back to its answer, not to a step the jump would open", () => {
  const entries = [turnEntry(2, call("c2")), turnEntry(4, { type: "text", text: "Done." }), turnEntry(5, { type: "text", text: " " }, call("c5"))];
  assert.equal(quotedSeq({ entries }), 4);
  assert.equal(quotedSeq({ entries: [turnEntry(7, call("c7"))] }), 7);
  assert.equal(quotedSeq({ entry: { seq: 5, id: "e5", kind: "user", text: "hi" } }), 5);
});
