// A message sent from the desktop, drawn before the host shows it back (apps/desktop/src/views/conversation/sendingEcho.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { outgoingMessages, type SendingMessage, sendingEntry } from "../apps/desktop/src/views/conversation/sendingEcho.ts";
import type { HandoffMessage, ProjectedEntry, QueuedMessage } from "../src/protocol.ts";

const user = (seq: number, key?: string, text = "hi"): ProjectedEntry => ({ seq, id: `u${seq}`, kind: "user", text, ...(key ? { key } : {}) });
const echo = (key: string, text: string, conversation = "c"): SendingMessage => ({ key, conversation, text });
const held = (key: string, mode: HandoffMessage["mode"], text: string): HandoffMessage => ({ id: key, key, mode, text, afterSeq: 6, createdAt: 0 });
const queued = (id: string, text: string): QueuedMessage => ({ id, mode: "follow_up", text, createdAt: 0 });

interface Seen {
  readonly local?: SendingMessage[];
  readonly handoff?: HandoffMessage[];
  readonly entries?: ProjectedEntry[];
  readonly queue?: QueuedMessage[];
}
const shown = ({ local = [], handoff = [], entries = [], queue = [] }: Seen) => outgoingMessages(local, handoff, "c", entries, queue);
const keysOf = (items: SendingMessage[]) => items.map((item) => item.key);

test("a message shows until it is stored, and no other message with the same words takes its place", () => {
  const local = [echo("k1", "ok")];
  // Sent from another device a moment before, with the same words.
  assert.deepEqual(keysOf(shown({ local, entries: [user(7, "k0", "ok")] })), ["k1"]);
  assert.deepEqual(keysOf(shown({ local, handoff: [held("k1", "prompt", "ok")], entries: [user(7, "k0", "ok")] })), ["k1"]);
  assert.deepEqual(keysOf(shown({ handoff: [held("k1", "prompt", "ok")], entries: [user(7, "k0", "ok"), user(8, "k1", "ok")] })), []);
});

test("one that was queued after all shows in the queue only, not for another there with the same words", () => {
  assert.deepEqual(keysOf(shown({ local: [echo("k1", "ok")], queue: [queued("k0", "ok")] })), ["k1"]);
  assert.deepEqual(keysOf(shown({ local: [echo("k1", "ok")], queue: [queued("k0", "ok"), queued("k1", "ok")] })), []);
  assert.deepEqual(keysOf(shown({ local: [echo("k1", "ok")], handoff: [held("k1", "follow_up", "ok")] })), []);
});

test("what the host holds to start a turn shows from any device, once, before what it has not listed yet", () => {
  const local = [echo("k1", "one"), echo("k3", "three"), echo("k4", "elsewhere", "other")];
  const items = shown({ local, handoff: [held("k1", "prompt", "one"), held("k2", "prompt", "two")] });
  assert.deepEqual(keysOf(items), ["k1", "k2", "k3"]);
  assert.equal(items[0], local[0], "the row this window drew stays as it is");
  assert.equal(items[1]?.text, "two");
});

test("a wake-up the host holds shows as its line until its own entry is stored", () => {
  const trigger = { line: { label: "job" as const, name: "Run tests" }, body: "" };
  const handoff = [{ ...held("k1", "prompt", "A command ended."), trigger }];
  assert.deepEqual(shown({ handoff, entries: [user(7, "k0")] })[0]?.trigger, trigger);
  const stored: ProjectedEntry = { seq: 7, id: "t7", kind: "trigger", key: "k1", intent: "job", name: "Background command", absorb: true, ...trigger };
  assert.deepEqual(shown({ handoff, entries: [stored] }), []);
});

test("what it replies to, its files and its sender show with it from the start", () => {
  const quote = { text: "It failed.", seq: 4 };
  const file = { id: "a".repeat(64), name: "a.png", mediaType: "image/png", size: 3 };
  const entry = sendingEntry({ ...echo("k1", "why?"), quote, files: [file] });
  assert.deepEqual([entry.id, entry.text, entry.quote, entry.files], ["sending-k1", "why?", quote, [file]]);
  const sender = { kind: "assistant" as const, id: "biscuit", conversationId: "assistant_u_biscuit", name: "Biscuit" };
  const [other] = shown({ handoff: [{ ...held("k2", "prompt", "look"), quote, sender, intent: "peer" }] });
  assert.deepEqual(sendingEntry(other!).quote, quote);
  assert.deepEqual(sendingEntry(other!).peer, { id: "biscuit", conversationId: "assistant_u_biscuit", name: "Biscuit" });
});
