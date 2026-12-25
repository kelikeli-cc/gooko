// `ask_user` with `keepWorking` (src/conversation-asks.ts): the agent goes on without the answer, which joins the turn
// that runs, or starts one. The whole of Gooko with a stand-in for the model (prompt-lab.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionFactsOf } from "../../src/tasks/watch.ts";
import type { WireReply } from "../fixtures/mock-anthropic.ts";
import { askCall, DEV, dock, idle, lastSaid } from "../parity/control.ts";
import { openStage } from "../parity/parity.ts";
import type { LabOptions } from "./prompt-lab.ts";

const ask = (question?: string) => askCall(question ? [{ question, options: [{ label: "main" }, { label: "dev" }] }] : undefined, { keepWorking: true });
const bash = (command: string) => ({ name: "bash", input: { command, description: "Works" } });

async function asking(name: string, replies: WireReply[], options?: LabOptions) {
  const { stage } = await openStage(name, options);
  const id = await stage.session();
  stage.plan(id, replies);
  return {
    stage,
    id,
    until: stage.until,
    send: stage.send.bind(undefined, id),
    settled: () => stage.seen(id, "agent_settled"),
    /** The cards the apps show. */
    cards: () => (dock(stage, id)?.attention ?? []).filter((item) => item.kind === "question"),
    requests: () => stage.requests(id),
    said: () => lastSaid(stage, id),
    phase: () => sessionFactsOf(stage.store, stage.host, id).phase,
    over: () => idle(stage, id),
  };
}

test("the turn goes on while the card is open, and the answer joins it at its next step", { timeout: 60_000 }, async () => {
  const go = Promise.withResolvers<void>();
  const it = await asking("ask-joins", [{ calls: [ask()] }, { text: ["Working", "."], hold: go.promise, calls: [bash("true")] }, { text: "On dev then." }]);
  try {
    await it.send({ type: "prompt", message: "do the thing" });
    await it.until(() => it.requests().length === 2, "the model to be asked again without an answer");
    assert.match(it.said(), /asked/);
    await it.until(() => it.cards().length === 1, "the card");
    const [card] = it.cards();
    assert.deepEqual([card?.inTurn, card?.payload.keepsWorking], [true, true]);
    assert.equal(it.stage.host.isRunning(it.id), true);
    assert.equal(it.phase(), "asking", "a list says that it needs its person");
    let told = 0;
    const { host } = it.stage;
    const listChanged = host.listChanged.bind(host);
    host.listChanged = () => {
      told += 1;
      listChanged();
    };
    await it.send({ type: "answer", request: card!.id, answers: DEV });
    assert.equal(it.phase(), "running", "answered: nothing is needed any more");
    assert.ok(told > 0, "and the lists hear of it now, not when the step is over");
    go.resolve();
    await it.until(() => it.requests().length === 3, "the request after the step");
    assert.match(it.said(), /Replied: Which branch\?: dev/);
    await it.over();
    assert.equal(it.settled(), 1, "one turn");
    assert.equal(it.cards().length, 0);
    assert.equal(it.stage.store.attention.get(card!.id)?.resolution, "answered");
  } finally {
    go.resolve();
    await it.stage.close();
  }
});

test("what ends in the background wakes the agent past an open card, whose answer then starts a turn", { timeout: 60_000 }, async () => {
  const it = await asking(
    "ask-woken",
    [
      { calls: [ask(), { name: "start_job", input: { command: "sleep 1", description: "Build", on_complete: "Look at it" } }] },
      { text: "The build runs." },
      { text: "The build is fine." },
      { text: "On dev then." },
    ],
    { gooko: { scheduler: true } },
  );
  try {
    await it.send({ type: "prompt", message: "build it" });
    await it.until(() => it.settled() === 2, "the turn the command wakes");
    await it.over();
    assert.equal(it.cards().length, 1, "the card is still there");
    assert.equal(it.phase(), "asking");
    await it.send({ type: "answer", request: it.cards()[0]!.id, answers: DEV });
    await it.until(() => it.settled() === 3, "the turn of the answer");
    assert.match(it.said(), /Replied: Which branch\?: dev/);
    assert.equal(it.cards().length, 0);
  } finally {
    await it.stage.close();
  }
});

test("a message to the running turn leaves the cards open until the agent takes them back; one after it closes them", { timeout: 60_000 }, async () => {
  const go = Promise.withResolvers<void>();
  const read = Promise.withResolvers<void>();
  const it = await asking("ask-written-beside", [
    { calls: [ask()] },
    { calls: [ask("And who reviews?")] },
    { text: ["Working", "."], hold: go.promise, calls: [bash("true")] },
    { text: ["Settled", "."], hold: read.promise, calls: [askCall([])] },
    { calls: [ask("Release today?")] },
    { text: "Done but for the release." },
    { text: "Fine." },
  ]);
  const open = () => it.cards().flatMap((card) => card.payload.questions.map(({ question }) => question));
  try {
    await it.send({ type: "prompt", message: "do the thing" });
    // With the step after them begun: a message sent before it would join that one, not the next.
    await it.until(() => open().length === 2 && it.requests().length === 3, "both cards and the work after them");
    assert.deepEqual(open(), ["Which branch?", "And who reviews?"], "one does not take the other's place");
    // The cards show before the step after them is asked for: sent sooner, the message would be read with that one.
    await it.until(() => it.requests().length === 3, "the step the message is sent in");
    await it.send({ type: "steer", message: "dev, and Ada reviews" });
    go.resolve();
    await it.until(() => it.requests().length === 4, "the request with the message");
    assert.match(it.said(), /Ada reviews/);
    assert.equal(it.stage.store.attention.openRows(it.id).length, 2, "the message may be of something else: the model says");
    read.resolve();
    await it.until(() => it.settled() === 1, "the turn to end");
    await it.over();
    assert.deepEqual(open(), ["Release today?"], "taken back, and a new one asked");
    await it.send({ type: "prompt", message: "no, tomorrow" });
    await it.until(() => it.settled() === 2, "the next turn");
    assert.deepEqual(open(), []);
  } finally {
    go.resolve();
    read.resolve();
    await it.stage.close();
  }
});

test("a turn whose agent dies while a card is open goes on, and the card stays", { timeout: 60_000 }, async () => {
  const never = new Promise<void>(() => {});
  const it = await asking("ask-agent-dies", [{ calls: [ask()] }, { text: ["Working", "."], hold: never }, { text: "The rest is done." }]);
  try {
    await it.send({ type: "prompt", message: "do the thing" });
    await it.until(() => it.requests().length === 2 && it.cards().length === 1, "the card and the work after it");
    it.stage.host.kill(it.id);
    await it.until(() => it.settled() === 1, "the turn to go on to its end");
    await it.over();
    assert.equal(it.requests().length, 3);
    assert.equal(it.cards().length, 1);
  } finally {
    await it.stage.close();
  }
});

test("an answer that waits for the turn's next step when the agent dies reaches the turn that goes on", { timeout: 60_000 }, async () => {
  const never = new Promise<void>(() => {});
  const it = await asking("ask-answered-then-dies", [
    { calls: [ask()] },
    { text: ["Working", "."], hold: never },
    { text: "Going on.", calls: [bash("true")] },
    { text: "On dev then." },
  ]);
  try {
    await it.send({ type: "prompt", message: "do the thing" });
    await it.until(() => it.requests().length === 2 && it.cards().length === 1, "the card and the work after it");
    const card = it.cards()[0]!.id;
    await it.send({ type: "answer", request: card, answers: DEV });
    it.stage.host.kill(it.id);
    await it.until(() => it.settled() === 1, "the turn to go on to its end");
    await it.over();
    assert.match(JSON.stringify(it.requests().at(-1)?.body.messages), /Replied: Which branch\?: dev/);
    assert.equal(it.stage.store.attention.get(card)?.resolution, "answered");
  } finally {
    await it.stage.close();
  }
});
