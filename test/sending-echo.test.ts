// A message sent from the desktop, drawn before the host shows it back (apps/desktop/src/views/conversation/sendingEcho.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { lastSeq, type SendingMessage, sendingEntry, stillSending, withHandoff } from "../apps/desktop/src/views/conversation/sendingEcho.ts";
import type { HandoffMessage, ProjectedEntry } from "../src/protocol.ts";

const user = (seq: number, id: string, text = "hi"): ProjectedEntry => ({ seq, id, kind: "user", text });
const assistant = (seq: number, id: string): ProjectedEntry => ({ seq, id, kind: "assistant", parts: [] });
const echo = (key: string, text: string, afterSeq: number, queuedIds: string[] = []): SendingMessage => ({ key, conversation: "c", text, afterSeq, queuedIds });

test("it stays until an owner message is stored after it was sent, even with the reply already after that", () => {
  const before = [user(5, "u5"), assistant(6, "a6")];
  const sending = [echo("k1", "在吗", lastSeq(before))];
  assert.equal(lastSeq(before), 6);
  assert.deepEqual(stillSending(sending, before), sending);
  assert.deepEqual(stillSending(sending, [...before, user(7, "u7", "在吗"), assistant(8, "a8")]), []);
});

test("older history arriving above it, or an older window, does not count as it landing", () => {
  const sending = [echo("k1", "在吗", 6)];
  assert.deepEqual(stillSending(sending, [user(1, "u1"), assistant(2, "a2"), user(5, "u5"), assistant(6, "a6")]), sending);
  assert.deepEqual(stillSending(sending, [user(1, "u1"), assistant(2, "a2")]), sending);
});

test("two on their way give way in order", () => {
  const sending = [echo("k1", "一", 6), echo("k2", "二", 6)];
  assert.deepEqual(stillSending(sending, [user(7, "u7", "一")]), [sending[1]]);
});

test("it goes when a new queue item has its text (the agent got busy first), not for one already queued", () => {
  const queued = { id: "q1", mode: "follow_up" as const, text: "在吗", createdAt: 0 };
  assert.deepEqual(stillSending([echo("k1", "在吗", 6)], [], [queued]), []);
  const old = [echo("k1", "在吗", 6, ["q1"])];
  assert.deepEqual(stillSending(old, [], [queued]), old);
});

test("what it replies to shows with it from the start, on this device and on another", () => {
  const quote = { text: "It failed.", seq: 4 };
  assert.deepEqual(sendingEntry({ ...echo("k1", "why?", 0), quote }).quote, quote);
  const [shown] = withHandoff([], [{ ...held("k1", "prompt", "why?"), quote }], "c");
  assert.deepEqual(shown?.quote, quote);
});

test("its entry carries the files the way the conversation reads them", () => {
  const file = { id: "a".repeat(64), name: "a.png", mediaType: "image/png", size: 3 };
  const entry = sendingEntry({ ...echo("k1", "看图", 0), files: [file] });
  assert.equal(entry.id, "sending-k1");
  assert.equal(entry.text, "看图");
  assert.deepEqual(entry.files, [file]);
});

const held = (key: string, mode: HandoffMessage["mode"], text: string, afterSeq = 6): HandoffMessage => ({
  id: `q-${key}`,
  key,
  mode,
  text,
  afterSeq,
  createdAt: 0,
});

test("what the host holds to start a turn shows from any device, once, and this window's own as it drew it", () => {
  const mine = echo("k1", "一", 6);
  const shown = withHandoff([mine, echo("k3", "三", 6)], [held("k1", "prompt", "一"), held("k2", "prompt", "二")], "c");
  assert.deepEqual(
    shown.map((item) => item.key),
    ["k1", "k2", "k3"],
  );
  assert.equal(shown[0], mine);
  assert.equal(shown[1]?.text, "二");
});

test("one the host will queue is left to the queue, and a held one goes once its message is stored", () => {
  assert.deepEqual(withHandoff([echo("k1", "一", 6)], [held("k1", "follow_up", "一")], "c"), []);
  const shown = withHandoff([], [held("k2", "prompt", "二")], "c");
  assert.deepEqual(stillSending(shown, [user(7, "u7", "二")]), []);
  // A queued message with the same text that was there before does not take it away.
  const queued = { id: "q9", mode: "follow_up" as const, text: "二", createdAt: 0 };
  assert.equal(stillSending(withHandoff([], [held("k2", "prompt", "二")], "c", [queued]), [], [queued]).length, 1);
});

test("an assistant's held message keeps its sender", () => {
  const sender = { kind: "assistant" as const, id: "biscuit", conversationId: "assistant_u_biscuit", name: "Biscuit" };
  const [item] = withHandoff([], [{ ...held("k1", "prompt", "看看这个"), sender, intent: "peer" }], "c");
  const entry = sendingEntry(item!);
  assert.deepEqual(entry.peer, { id: "biscuit", conversationId: "assistant_u_biscuit", name: "Biscuit" });
  assert.equal(entry.text, "看看这个");
});

test("a wake-up the host holds gives way to a stored trigger, not to an owner's message", () => {
  const trigger = { line: { label: "job" as const, name: "Run tests" }, body: "" };
  const shown = withHandoff([], [{ ...held("k1", "prompt", "A command ended."), trigger }], "c");
  assert.deepEqual(shown[0]?.trigger, trigger);
  assert.equal(stillSending(shown, [user(7, "u7")]).length, 1);
  const stored: ProjectedEntry = { seq: 7, id: "t7", kind: "trigger", intent: "job", name: "Background command", absorb: true, ...trigger };
  assert.deepEqual(stillSending(shown, [stored]), []);
});
