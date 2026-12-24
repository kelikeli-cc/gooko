// Stop, wherever the turn is: what ends with it, what the person gets back, and what the model is told next time.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { alive, dock, gate, gone, idle, inFolder, lastSaid, midAnswer, release, runs, settled, shown, started, streamed, waitingCall } from "./control.ts";
import { type Stage, scenario } from "./parity.ts";

const ASK = { name: "ask_user", input: { questions: [{ question: "Which branch?", options: [{ label: "main" }, { label: "dev" }] }] } };

/** Presses Stop and waits until the conversation is free again. */
async function stop(lab: Stage, id: string) {
  const ack = await lab.send(id, { type: "abort" });
  await idle(lab, id);
  return ack;
}

const next = (lab: Stage, id: string, message = "carry on") => lab.settles(id, () => lab.send(id, { type: "prompt", message }));

scenario("stop/while-it-answers", {}, async (lab) => {
  const id = await lab.session();
  const held = await midAnswer(lab, id, "a long story");
  lab.note("ack", await stop(lab, id));
  held.open();
  assert.equal(lab.store.conversation(id)?.unread, false, "the person who stopped it has seen it");
  await next(lab, id);
});

scenario("stop/before-the-first-word", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ hold: new Promise(() => {}) }]);
  await lab.send(id, { type: "prompt", message: "nothing comes" });
  await lab.until(() => lab.seen(id, "message_start") > 0, "the answer to begin");
  lab.note("ack", await stop(lab, id));
  await next(lab, id);
});

scenario("stop/while-it-thinks", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ thinking: "Hmm, let me see", hold: new Promise(() => {}) }]);
  await lab.send(id, { type: "prompt", message: "think hard" });
  await lab.until(() => streamed(lab, id).includes("let me see"), "the thinking to show");
  lab.note("ack", await stop(lab, id));
  await next(lab, id);
});

scenario("stop/a-running-command", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { text: "This takes a while.", calls: [{ name: "bash", input: { command: "echo before; sleep 300 & echo $! > child.pid; echo $$ > slow.pid; wait" } }] },
  ]);
  await lab.send(id, { type: "prompt", message: "run the slow one" });
  const pid = await started(lab, id, "slow");
  const child = await started(lab, id, "child");
  await lab.until(() => lab.seen(id, "tool_execution_update") > 0, "its first line to show");
  lab.note("ack", await stop(lab, id));
  assert.ok(await gone(pid), "the command is gone");
  assert.ok(await gone(child), "and what it had started");
  await next(lab, id);
  lab.note("what the model is told of it", lastSaid(lab, id).includes("carry on"));
});

scenario("stop/several-commands-at-once", {}, async (lab) => {
  const id = await lab.session();
  // Commands of one message run one after the other: one is done, one runs, one has not begun.
  lab.plan(id, [{ calls: [{ name: "bash", input: { command: "echo quick" } }, waitingCall("a"), waitingCall("b")] }]);
  await lab.send(id, { type: "prompt", message: "three at once" });
  const pid = await started(lab, id, "a");
  await stop(lab, id);
  assert.ok(await gone(pid), "the running one is gone");
  await next(lab, id);
  assert.deepEqual([runs(lab, id, "a"), runs(lab, id, "b")], [1, 0]);
});

scenario("stop/a-command-the-model-wants-next", {}, async (lab) => {
  const id = await lab.session();
  const held = gate();
  // The call is still being written when Stop comes: it never runs.
  lab.plan(id, [{ text: ["I will delete it", "."], hold: held.opened, calls: [{ name: "bash", input: { command: "echo x > never.txt" } }] }]);
  await lab.send(id, { type: "prompt", message: "clean up" });
  await lab.until(() => streamed(lab, id).includes("I will delete it"), "the answer to start");
  await stop(lab, id);
  held.open();
  await next(lab, id);
  assert.equal(existsSync(inFolder(lab, id, "never.txt")), false);
});

scenario("stop/while-idle", {}, async (lab) => {
  const id = await lab.session();
  // Nothing has run yet: it starts nothing either.
  lab.note("before the first message", await stop(lab, id));
  assert.equal(lab.host.pgid(id), undefined);
  await next(lab, id, "hello");
  lab.note("after a turn", await stop(lab, id));
  await next(lab, id, "still there?");
});

scenario("stop/twice", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [waitingCall("slow")] }]);
  await lab.send(id, { type: "prompt", message: "run it" });
  const pid = await started(lab, id, "slow");
  lab.note("acks", await Promise.all([lab.send(id, { type: "abort" }), lab.send(id, { type: "abort" })]));
  await idle(lab, id);
  assert.ok(await gone(pid));
  await next(lab, id);
});

scenario("stop/then-a-message-at-once", {}, async (lab) => {
  const id = await lab.session();
  await midAnswer(lab, id, "the wrong thing");
  await lab.send(id, { type: "abort" });
  lab.note("ack", await lab.send(id, { type: "prompt", message: "the right thing" }));
  await lab.until(() => shown(lab, id).length === 4 && !lab.host.isBusy(id), "the new message to be answered");
});

// Pressed and written in the same moment. The Pi child of 0.4.2 sometimes takes the message into the turn that is
// ending (`queued`), shows it nowhere and answers it only behind the next message; it is never lost for good.
scenario("stop/and-a-message-in-the-same-moment", { without: ["live", "requests", "entries"] }, async (lab) => {
  const id = await lab.session();
  for (let round = 0; round < 4; round += 1) {
    await midAnswer(lab, id, `wrong ${round}`);
    const [, sent] = await Promise.all([lab.send(id, { type: "abort" }), lab.send(id, { type: "prompt", message: `right ${round}` })]);
    assert.equal(sent.t === "ack" && sent.status, "accepted");
    const answered = () => shown(lab, id).some((line, at, all) => line === `user: right ${round}` && all[at + 1]?.startsWith("assistant"));
    await lab.until(() => answered() && !lab.host.isBusy(id), "an answer", 2_000).catch(() => next(lab, id, `are you there? ${round}`));
    await idle(lab, id);
    assert.ok(answered(), "the message was answered");
  }
  lab.note("every message was answered in the end", true);
});

scenario("stop/while-the-agent-starts", { without: ["live"] }, async (lab) => {
  const id = await lab.session();
  const sent = lab.send(id, { type: "prompt", message: "never mind" });
  lab.note("stopped", await lab.send(id, { type: "abort" }));
  lab.note("the message", await sent);
  await idle(lab, id);
  assert.equal(lab.requests(id).length, 0, "the model was never asked");
  await next(lab, id, "this instead");
});

scenario("stop/a-card-that-waits", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [ASK] }]);
  await lab.send(id, { type: "prompt", message: "ask me" });
  await lab.until(() => lab.host.askWaiting(id) !== undefined && (dock(lab, id)?.attention.length ?? 0) > 0, "the card to show");
  const card = lab.host.askWaiting(id)!;
  lab.note("ack", await stop(lab, id));
  assert.deepEqual(dock(lab, id)?.attention, []);
  lab.note("answered too late", await lab.send(id, { type: "answer", request: card, answers: [{ question: "Which branch?", answer: "dev" }] }));
  await next(lab, id);
});

scenario("stop/a-parked-card", { host: { askWaitMs: 200 } }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [ASK] }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "ask me" }));
  await lab.until(() => (dock(lab, id)?.attention.length ?? 0) > 0, "the parked card to show");
  // Nothing runs; the card is closed all the same.
  lab.note("ack", await stop(lab, id));
  assert.deepEqual(dock(lab, id)?.attention, []);
  await next(lab, id);
});

scenario("stop/while-it-waits-to-retry", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ status: 529, error: { type: "overloaded_error", message: "Overloaded" } }]);
  await lab.send(id, { type: "prompt", message: "try" });
  await lab.until(() => lab.watch(id).some((frame) => frame.t === "state" && frame.state.retry !== undefined), "the wait to show");
  lab.note("ack", await stop(lab, id));
  assert.equal(lab.requests(id).length, 1, "it was not tried again");
  await next(lab, id);
});

scenario("stop/by-an-assistant", {}, async (lab) => {
  const id = await lab.session();
  await midAnswer(lab, id, "work for Gooko");
  const ack = await lab.host.command("peer-stop", id, { type: "abort" }, undefined, { kind: "assistant", conversationId: lab.main });
  lab.note("ack", ack);
  await idle(lab, id);
  // The person did not stop it themselves: it is news to them.
  assert.equal(lab.store.conversation(id)?.unread, true);
  await next(lab, id);
});

scenario("stop/between-two-tools", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [waitingCall("one")] }, { text: ["Now the second", "."], hold: new Promise(() => {}) }]);
  await lab.send(id, { type: "prompt", message: "two steps" });
  const pid = await started(lab, id, "one");
  release(lab, id, "one");
  await lab.until(() => streamed(lab, id).includes("Now the second"), "the next answer to start");
  assert.equal(alive(pid), false);
  await stop(lab, id);
  await next(lab, id);
  assert.equal(runs(lab, id, "one"), 1, "what was done is not done again");
});

scenario("stop/in-gookos-own-conversation", {}, async (lab) => {
  await midAnswer(lab, lab.main, "a long story");
  lab.note("ack", await stop(lab, lab.main));
  const before = lab.seen(lab.main, "agent_settled");
  await lab.send(lab.main, { type: "prompt", message: "carry on" });
  await settled(lab, lab.main, before);
});
