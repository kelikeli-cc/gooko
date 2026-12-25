import assert from "node:assert/strict";
import test from "node:test";
import { Handoff } from "../src/conversation-handoff.ts";
import { prepareCommandInput } from "../src/conversation-input.ts";
import type { Command, ServerMessage } from "../src/protocol.ts";

const fakeHome = { root: "/tmp", sessionsDir: "/tmp/sessions" };
const prompt = (message: string) => ({ type: "prompt", message }) as const;
const add = (handoff: Handoff, key: string, command: Exclude<Command, { type: "abort" }>, busy: boolean, afterSeq: number) =>
  handoff.add(key, command, prepareCommandInput(fakeHome, key, "c", command, { kind: "owner" }), busy, afterSeq);
const keys = (handoff: Handoff) => handoff.toPublic([]).map((item) => item.key);

test("a held message starts a run when nothing else is held, and queues behind one that is", () => {
  const handoff = new Handoff();
  add(handoff, "k1", prompt("first"), false, 3);
  add(handoff, "k2", prompt("second"), false, 3);
  add(handoff, "k3", { type: "steer", message: "now" }, true, 3);
  assert.deepEqual(
    handoff.toPublic([]).map((item) => [item.key, item.mode, item.afterSeq]),
    [
      ["k1", "prompt", 3],
      ["k2", "follow_up", 3],
      ["k3", "steer", 3],
    ],
  );
});

test("one that started a run stays until its message is stored; the rest leave when handed over", () => {
  const handoff = new Handoff();
  add(handoff, "k1", prompt("first"), false, 0);
  add(handoff, "k2", prompt("second"), false, 0);
  handoff.started("k1");
  assert.equal(handoff.release("k1"), false);
  const queued = handoff.item("k2")!;
  assert.deepEqual(keys(handoff), ["k1", "k2"]);
  assert.deepEqual(
    handoff.toPublic([queued]).map((item) => item.key),
    ["k1"],
    "a queued one shows in the queue instead",
  );
  assert.equal(handoff.release("k2"), true);
  assert.equal(handoff.landed(["k-other"]), false, "another message was stored");
  assert.equal(handoff.landed(["k1"]), true);
  assert.deepEqual(keys(handoff), []);
});

test("a settle clears only those started before it, not one a new run started meanwhile", () => {
  const handoff = new Handoff();
  add(handoff, "k1", prompt("first"), false, 0);
  handoff.started("k1");
  const before = handoff.startedKeys();
  add(handoff, "k2", prompt("second"), false, 0);
  handoff.started("k2");
  assert.equal(handoff.clearStarted(before), true);
  assert.deepEqual(keys(handoff), ["k2"]);
  assert.equal(handoff.clearStarted(), true, "the child is gone: all of them");
  assert.deepEqual(keys(handoff), []);
});

test("a long message is cut without splitting a surrogate pair", () => {
  const handoff = new Handoff();
  add(handoff, "k1", prompt(`${"a".repeat(7999)}😀tail`), false, 0);
  const [item] = handoff.toPublic([]);
  assert.equal(item!.text, `${"a".repeat(7999)}…`);
  assert.doesNotThrow(() => encodeURIComponent(item!.text));
});

test("the sender hears back at once when a compaction starts before Pi has the message, and gets the outcome later", async () => {
  const handoff = new Handoff();
  let deliver: (ack: ServerMessage) => void = () => {};
  const delivery = new Promise<ServerMessage>((resolve) => {
    deliver = resolve;
  });
  const late: ServerMessage[] = [];
  const answer = handoff.answer("k1", false, delivery, (ack) => late.push(ack));
  handoff.holdAll();
  assert.deepEqual(await answer, { t: "ack", key: "k1", status: "accepted" });
  const failed: ServerMessage = { t: "ack", key: "k1", status: "failed", error: "refused" };
  deliver(failed);
  await delivery;
  assert.deepEqual(late, [failed]);
});

test("a delivery that answers before any compaction is the answer, with nothing reported later", async () => {
  const handoff = new Handoff();
  const ack: ServerMessage = { t: "ack", key: "k1", status: "accepted" };
  const late: ServerMessage[] = [];
  assert.deepEqual(await handoff.answer("k1", false, Promise.resolve(ack), (one) => late.push(one)), ack);
  handoff.holdAll();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(late, []);
});
