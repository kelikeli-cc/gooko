// Cards that wait for the person: answered in the turn, written past, parked and answered later, and what is left of
// them when the agent's process goes away meanwhile.
import assert from "node:assert/strict";
import type { Command } from "../../src/protocol.ts";
import { askCall, card, DEV, dock, idle, lastSaid, settled, shown, status, waiting } from "./control.ts";
import { type Stage, scenario } from "./parity.ts";

const answer = (request: string, answers = DEV, note?: string): Command => ({ type: "answer", request, answers, ...(note ? { note } : {}) });

/** The model asks in its first answer, then says `then`. */
async function asked(lab: Stage, id: string, call = askCall(), then = "On it.") {
  lab.plan(id, [{ text: "One question.", calls: [call] }, { text: then }]);
  await lab.send(id, { type: "prompt", message: "do the thing" });
}

const open = (lab: Stage, id: string) => lab.store.attention.openItems(id).length;
/** What the list of conversations says of it. */
const state = (lab: Stage, id: string) => {
  const info = lab.host.conversationInfo(id);
  return { running: info?.running, unread: info?.unread };
};

scenario("ask/answered-in-the-turn", {}, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  const request = await card(lab, id);
  lab.note("the conversation while it waits", state(lab, id));
  assert.equal(lab.host.isRunning(id), true);
  await lab.settles(id, async () => lab.note("ack", await lab.send(id, answer(request), "the-answer")));
  assert.equal(lab.requests(id).length, 2);
  assert.ok(lastSaid(lab, id).includes("dev"));
  lab.note("the same key again", await lab.send(id, answer(request), "the-answer"));
  lab.note("answered again", await lab.send(id, answer(request)));
  lab.note("the conversation afterwards", state(lab, id));
  assert.equal(open(lab, id), 0);
});

scenario("ask/several-questions-with-a-note", {}, async (lab) => {
  const id = await lab.session();
  await asked(
    lab,
    id,
    askCall([
      {
        header: "Branch",
        question: "Which branch?",
        context: "Both build.",
        options: [{ label: "main", recommended: true, description: "safe" }, { label: "dev" }],
      },
      { question: "Which checks?", multiSelect: true, options: [{ label: "lint" }, { label: "tests" }, { label: "types" }] },
      { question: "Who reviews?", facts: [{ label: "Free", value: "Ada, Ben" }], options: [{ label: "Ada" }, { label: "Ben" }] },
    ]),
  );
  const request = await card(lab, id);
  const answers = [
    { header: "Branch", question: "Which branch?", answer: "main" },
    { question: "Which checks?", answer: "lint, tests" },
    { question: "Who reviews?", answer: "Skipped", skipped: true },
  ];
  await lab.settles(id, () => lab.send(id, answer(request, answers, "and squash it")));
});

scenario("ask/an-approval", {}, async (lab) => {
  const id = await lab.session();
  await asked(lab, id, askCall([{ kind: "approval", question: "Delete the branch?", facts: [{ label: "Branch", value: "old" }] }]));
  const request = await card(lab, id);
  lab.note("the card", dock(lab, id)?.attention);
  await lab.settles(id, () => lab.send(id, answer(request, [{ question: "Delete the branch?", answer: "Decline" }])));
});

scenario("ask/a-question-that-is-none", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { calls: [askCall([{ question: "Only one way?", options: [{ label: "yes" }] }])] },
    { calls: [askCall([{ question: " ", options: [{ label: "a" }, { label: "b" }] }])] },
    { text: "Never mind." },
  ]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "ask badly" }));
  assert.equal(open(lab, id), 0);
});

scenario("ask/two-cards-at-once", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [askCall(), askCall([{ question: "And who?", options: [{ label: "Ada" }, { label: "Ben" }] }])] }, { text: "On it." }]);
  await lab.send(id, { type: "prompt", message: "ask twice" });
  const first = await card(lab, id);
  // Whether the second is refused at once or asked after the first is the engine's to keep: it gets the time to be.
  const end = Date.now() + 5_000;
  await lab.until(() => lab.seen(id, "tool_execution_end") > 0 || Date.now() > end, "the second call to be refused");
  const before = lab.seen(id, "agent_settled");
  await lab.send(id, answer(first));
  await lab.until(() => lab.host.askWaiting(id) !== undefined || lab.seen(id, "agent_settled") > before, "the second card or the end");
  const second = lab.host.askWaiting(id);
  lab.note("a second card came after the first was answered", second !== undefined);
  if (second) await lab.send(id, answer(second, [{ question: "And who?", answer: "Ben" }]));
  await settled(lab, id, before);
});

scenario("ask/written-past", {}, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  const request = await card(lab, id);
  const before = lab.seen(id, "agent_settled");
  lab.note("ack", await lab.send(id, { type: "follow_up", message: "neither, use release" }));
  await settled(lab, id, before);
  assert.equal(open(lab, id), 0);
  lab.note("answered too late", await lab.send(id, answer(request)));
  assert.ok(lastSaid(lab, id).includes("neither, use release"));
  lab.note("requests", lab.requests(id).length);
});

scenario("ask/written-past-with-a-steer", {}, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  await card(lab, id);
  const before = lab.seen(id, "agent_settled");
  lab.note("ack", await lab.send(id, { type: "steer", message: "just pick one" }));
  await settled(lab, id, before);
  assert.equal(open(lab, id), 0);
});

// Someone wrote before the question came: the card gives way at once instead of holding the message back.
scenario("ask/with-a-message-already-waiting", {}, async (lab) => {
  const id = await lab.session();
  const go = Promise.withResolvers<void>();
  lab.plan(id, [{ text: ["Let me ask", "."], hold: go.promise, calls: [askCall()] }, { text: "Fine." }]);
  await lab.send(id, { type: "prompt", message: "do the thing" });
  await lab.until(() => lab.seen(id, "message_update") > 0, "the answer to start");
  const before = lab.seen(id, "agent_settled");
  await lab.send(id, { type: "follow_up", message: "use main by the way" });
  go.resolve();
  await settled(lab, id, before);
  assert.equal(open(lab, id), 0);
});

// An assistant's message is not the person's: it waits, and the card stays.
scenario("ask/a-message-from-an-assistant-waits", {}, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  const request = await card(lab, id);
  await lab.host.command("peer-1", id, { type: "follow_up", message: "a note from Gooko" }, undefined, { kind: "assistant", conversationId: lab.main });
  assert.equal(lab.host.askWaiting(id), request);
  assert.equal(waiting(lab, id).length, 1);
  await lab.settles(id, () => lab.send(id, answer(request)));
});

scenario("ask/parked-and-answered-later", { host: { askWaitMs: 200 } }, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  const request = await card(lab, id, false);
  lab.note("the conversation while it is parked", state(lab, id));
  assert.equal(lab.requests(id).length, 1, "the turn ended without another word");
  assert.equal(lab.store.conversation(id)?.unread, true);
  await lab.settles(id, async () => lab.note("ack", await lab.send(id, answer(request, DEV, "but be quick"))));
  assert.equal(open(lab, id), 0);
});

scenario("ask/parked-and-answered-in-chinese", { host: { askWaitMs: 200 } }, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  const request = await card(lab, id, false);
  await lab.settles(id, () => lab.host.command("zh-1", id, answer(request), { ...lab.client, language: "zh-CN" }));
});

scenario("ask/parked-and-written-past", { host: { askWaitMs: 200 } }, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  const request = await card(lab, id, false);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "forget the question" }));
  assert.equal(open(lab, id), 0);
  lab.note("answered too late", await lab.send(id, answer(request)));
});

scenario("ask/parked-when-an-update-holds-new-work", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [askCall()] }]);
  await lab.send(id, { type: "prompt", message: "do the thing" });
  await card(lab, id);
  lab.host.holdAsks(true);
  const request = await card(lab, id, false);
  // Held, a new question parks at once too.
  lab.plan(id, [{ calls: [askCall()] }]);
  await lab.settles(id, () => lab.send(id, answer(request)));
  await card(lab, id, false);
  lab.host.holdAsks(false);
  assert.equal(open(lab, id), 1);
});

scenario("ask/two-devices-answer", {}, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  const request = await card(lab, id);
  const phone = { ...lab.client, deviceId: "lab-phone", deviceName: "Lab Phone", platform: "ios" as const, isLocal: false };
  await lab.settles(id, async () => {
    const acks = await Promise.all([
      lab.host.command("mac-1", id, answer(request), lab.client),
      lab.host.command("phone-1", id, answer(request, [{ question: "Which branch?", answer: "main" }]), phone),
    ]);
    lab.note("acks", acks);
    assert.deepEqual(acks.map(status), ["accepted", "failed"]);
  });
  assert.ok(!lastSaid(lab, id).includes('\\"answer\\":\\"main\\"'), "the model got one answer");
});

scenario("ask/two-devices-answer-a-parked-one", { host: { askWaitMs: 200 } }, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  const request = await card(lab, id, false);
  await lab.settles(id, async () => {
    const acks = await Promise.all([
      lab.host.command("mac-1", id, answer(request), lab.client),
      lab.host.command("phone-1", id, answer(request, [{ question: "Which branch?", answer: "main" }]), { ...lab.client, deviceId: "lab-phone" }),
    ]);
    lab.note("acks", acks);
    assert.deepEqual(acks.map(status), ["accepted", "failed"]);
  });
  assert.equal(shown(lab, id).filter((line) => line.startsWith("user")).length, 1, "the answer is the card's result, not a message of its own");
  assert.ok(!lastSaid(lab, id).includes('\\"answer\\":\\"main\\"'), "the model got one answer");
});

scenario("ask/the-agent-dies-while-a-card-waits", {}, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  await card(lab, id);
  lab.host.kill(id);
  await lab.until(() => !lab.host.isBusy(id), "the loss to be noticed");
  // Nobody waits any more, but the question still stands.
  const request = await card(lab, id, false);
  lab.note("the conversation then", state(lab, id));
  assert.equal(open(lab, id), 1);
  await lab.settles(id, async () => lab.note("ack", await lab.send(id, answer(request))));
  assert.equal(open(lab, id), 0);
});

scenario("ask/the-agent-restarts-while-a-card-is-parked", { host: { askWaitMs: 200 } }, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  const request = await card(lab, id, false);
  await lab.restart(id);
  assert.equal(open(lab, id), 1);
  await lab.settles(id, () => lab.send(id, answer(request)));
});

scenario("ask/refused", {}, async (lab) => {
  const id = await lab.session();
  lab.note("no such question", await lab.send(id, answer("toolu_none")));
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "hello" }));
  lab.note("still none", await lab.send(id, answer("toolu_none")));
  await idle(lab, id);
});

const wants = (name: string) => ({ name: "request_secret", input: { name, reason: "to call the API" } });

scenario("ask/a-secret", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ text: "I need a key.", calls: [wants("EXAMPLE_TOKEN")] }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "call the API" }));
  const requestId = await card(lab, id, false);
  lab.note("the conversation while it waits", state(lab, id));
  // Writing does not answer it: the card stays.
  lab.plan(id, [{ text: ["Take", " your time."], gapMs: 400 }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "one moment" }));
  assert.equal(await card(lab, id, false), requestId);
  lab.plan(id, [{ calls: [{ name: "run_with_secrets", input: { command: "echo got $EXAMPLE_TOKEN", secrets: ["EXAMPLE_TOKEN"] } }] }, { text: "It works." }]);
  await lab.settles(id, async () => {
    const value = ["lab", "value", "1234567890"].join("-");
    await lab.gooko.handle("secrets.submit", { conversationId: id, requestId, name: "EXAMPLE_TOKEN", value, scope: "session" }, "secret-1", lab.client);
  });
  assert.equal(open(lab, id), 0);
  assert.ok(!JSON.stringify(lab.requests(id).map((request) => request.body)).includes("lab-value-1234567890"), "the model never sees it");
});

scenario("ask/a-secret-refused", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [wants("EXAMPLE_TOKEN"), wants("OTHER_TOKEN")] }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "call the API" }));
  await card(lab, id, false);
  assert.equal(open(lab, id), 2);
  const cancel = async (at: number) => {
    const { id: requestId } = lab.store.attention.openItems(id)[0]!;
    lab.note(`cancelled ${at}`, await lab.gooko.handle("secrets.requests.cancel", { conversationId: id, requestId }, `cancel-${at}`, lab.client));
  };
  await cancel(1);
  assert.equal(lab.requests(id).length, 1, "it hears of them once, when all are handled");
  await lab.settles(id, () => cancel(2));
  assert.equal(open(lab, id), 0);
});
