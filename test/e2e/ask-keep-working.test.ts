// `ask_user` with `keepWorking` (src/conversation-asks.ts): the agent goes on without the answer, which joins the turn
// that runs, or starts one. The whole of Gooko with a stand-in for the model (prompt-lab.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Command, Dock, ServerMessage } from "../../src/protocol.ts";
import { sessionFactsOf } from "../../src/tasks/watch.ts";
import type { WireReply } from "../fixtures/mock-anthropic.ts";
import { type LabOptions, promptLab } from "./prompt-lab.ts";

const ask = (question = "Which branch?") => ({
  name: "ask_user",
  input: { keepWorking: true, questions: [{ question, options: [{ label: "main" }, { label: "dev" }] }] },
});
const DEV = [{ question: "Which branch?", answer: "dev" }];
const bash = (command: string) => ({ name: "bash", input: { command, description: "Works" } });

async function asking(name: string, replies: WireReply[], options: LabOptions = {}) {
  const lab = await promptLab(name, { mcp: false, ...options });
  const { store, host } = lab;
  const until = async (ready: () => boolean, what: string) => {
    for (const end = Date.now() + 20_000; !ready(); await new Promise((resolve) => setTimeout(resolve, 15)))
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
  };
  const id = lab.gooko.createSession({ userId: lab.owner, project: lab.project, title: "Lab session", origin: "owner" });
  await until(() => store.conversation(id)?.status === "ready", "the session's folder");
  const frames: ServerMessage[] = [];
  host.watchConversation(id, (frame) => frames.push(frame));
  lab.api.reply = (request) => (request.conversation === id ? replies.shift() : undefined);
  const live = (type: string) => frames.flatMap((frame) => (frame.t === "live" && (frame.event as { type: string }).type === type ? [frame.event] : []));
  let sent = 0;
  return {
    lab,
    id,
    until,
    settled: () => live("agent_settled").length,
    /** The cards the apps show. */
    cards: () => ((live("gooko_dock").at(-1) as { dock: Dock } | undefined)?.dock.attention ?? []).filter((item) => item.kind === "question"),
    send: (command: Command) => host.command(`k-${++sent}`, id, command),
    requests: () => lab.api.requests.filter((request) => request.conversation === id),
    /** What the last request ends with: the messages after the model's last one. */
    said: () => {
      const messages = (lab.api.requests.findLast((request) => request.conversation === id)?.body.messages ?? []) as { role: string }[];
      return JSON.stringify(messages.slice(messages.findLastIndex(({ role }) => role === "assistant") + 1));
    },
    phase: () => sessionFactsOf(store, host, id).phase,
    over: () => until(() => !host.isBusy(id), "the turn to be over"),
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
    assert.deepEqual([card?.kind === "question" && card.inTurn, card?.kind === "question" && card.payload.keepsWorking], [true, true]);
    assert.equal(it.lab.host.isRunning(it.id), true);
    assert.equal(it.phase(), "asking", "a list says that it needs its person");
    await it.send({ type: "answer", request: card!.id, answers: DEV });
    assert.equal(it.phase(), "running", "answered: nothing is needed any more");
    go.resolve();
    await it.until(() => it.requests().length === 3, "the request after the step");
    assert.match(it.said(), /Replied: Which branch\?: dev/);
    await it.over();
    assert.equal(it.settled(), 1, "one turn");
    assert.equal(it.cards().length, 0);
    assert.equal(it.lab.store.attention.get(card!.id)?.resolution, "answered");
  } finally {
    go.resolve();
    await it.lab.close();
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
    await it.lab.close();
  }
});

test("a message to the running turn leaves the cards open until the agent takes them back; one after it closes them", { timeout: 60_000 }, async () => {
  const go = Promise.withResolvers<void>();
  const it = await asking("ask-written-beside", [
    { calls: [ask()] },
    { calls: [ask("And who reviews?")] },
    { text: ["Working", "."], hold: go.promise, calls: [bash("true")] },
    { calls: [{ name: "ask_user", input: { questions: [] } }] },
    { calls: [ask("Release today?")] },
    { text: "Done but for the release." },
    { text: "Fine." },
  ]);
  const open = () => it.cards().flatMap((card) => (card.kind === "question" ? card.payload.questions.map(({ question }) => question) : []));
  try {
    await it.send({ type: "prompt", message: "do the thing" });
    await it.until(() => open().length === 2, "both cards");
    assert.deepEqual(open(), ["Which branch?", "And who reviews?"], "one does not take the other's place");
    await it.send({ type: "steer", message: "dev, and Ada reviews" });
    go.resolve();
    await it.until(() => it.requests().length === 4, "the request with the message");
    assert.match(it.said(), /Ada reviews/);
    assert.equal(it.lab.store.attention.openRows(it.id).length, 2, "the message may be of something else: the model says");
    await it.until(() => it.settled() === 1, "the turn to end");
    await it.over();
    assert.deepEqual(open(), ["Release today?"], "taken back, and a new one asked");
    await it.send({ type: "prompt", message: "no, tomorrow" });
    await it.until(() => it.settled() === 2, "the next turn");
    assert.deepEqual(open(), []);
  } finally {
    go.resolve();
    await it.lab.close();
  }
});

test("a turn whose agent dies while a card is open goes on, and the card stays", { timeout: 60_000 }, async () => {
  const never = new Promise<void>(() => {});
  const it = await asking("ask-agent-dies", [{ calls: [ask()] }, { text: ["Working", "."], hold: never }, { text: "The rest is done." }]);
  try {
    await it.send({ type: "prompt", message: "do the thing" });
    await it.until(() => it.requests().length === 2 && it.cards().length === 1, "the card and the work after it");
    it.lab.host.kill(it.id);
    await it.until(() => it.settled() === 1, "the turn to go on to its end");
    await it.over();
    assert.equal(it.requests().length, 3);
    assert.equal(it.cards().length, 1);
  } finally {
    await it.lab.close();
  }
});
