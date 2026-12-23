// Real Pi E2E for an `ask_user` card that waits in its turn: answered,
// the answer is the call's result and the same run goes on; written past, the person's message comes next in that run;
// left long enough, it is parked and the turn ends as it always did, the answer starting a new one; Stop lets it go.
import assert from "node:assert/strict";
import { test } from "node:test";
import { askUserDialog } from "../../src/conversation-asks.ts";
import type { Dock, ProjectedEntry } from "../../src/protocol.ts";
import { type RealPi, type RealPiSetup, realPi } from "./harness.ts";

const ASK = `[TOOLJSON:ask_user:${JSON.stringify({ questions: [{ question: "Which branch?", options: [{ label: "main" }, { label: "dev" }] }] })}]`;
const ANSWER = [{ question: "Which branch?", answer: "dev" }];

/** The bridge's `ask_user` goes where Gooko sends it (src/gooko/dialog.ts). */
const withAsk = (options: RealPiSetup["options"] = {}): RealPiSetup => ({
  options,
  hooks: (host, store) => ({
    dialog: async (row, method, payload) => (method === "ask_user" ? askUserDialog({ store, host }, row, (payload ?? {}) as Record<string, unknown>) : null),
  }),
});

const talk = (shape: string[]) => shape.slice(shape.indexOf("message:user"));
const docks = (pi: RealPi) => pi.live<{ type: "gooko_dock"; dock: Dock }>("gooko_dock").map((event) => event.dock);
const inTurnCard = (pi: RealPi) =>
  docks(pi)
    .at(-1)
    ?.attention.find((item) => item.kind === "question" && item.inTurn);
const toolResults = (pi: RealPi) =>
  pi.host
    .history(pi.conv, Number.MAX_SAFE_INTEGER)
    .filter((entry): entry is Extract<ProjectedEntry, { kind: "tool_result" }> => entry.kind === "tool_result" && entry.toolName === "ask_user");

test("real Pi E2E in-turn ask_user: the answer is the call's result and the same run goes on", { timeout: 90_000 }, async () => {
  const pi = await realPi("ask-answered", [], withAsk());
  const { host, conv, store } = pi;
  try {
    assert.equal((await host.command("q1", conv, { type: "prompt", message: ASK })).t, "ack");
    await pi.until(() => inTurnCard(pi) !== undefined, "the card to show while the turn runs");
    const card = inTurnCard(pi)!;
    assert.equal(host.isRunning(conv), true);
    assert.equal(host.askWaiting(conv), card.id);

    const ack = await host.command("a1", conv, { type: "answer", request: card.id, answers: ANSWER });
    assert.deepEqual(ack, { t: "ack", key: "a1", status: "accepted" });
    // The same key again is a duplicate, not a second answer.
    assert.equal((await host.command("a1", conv, { type: "answer", request: card.id, answers: ANSWER })).t, "ack");
    await pi.until(() => pi.live("agent_settled").length > 0 && talk(pi.shape()).length === 4, "the turn to end");

    // One run: the call's result, then the model's next message. No user message for the answer.
    assert.equal(pi.live("agent_start").length, 1);
    assert.deepEqual(talk(pi.shape()), ["message:user", "message:assistant", "message:toolResult", "message:assistant"]);
    const [result] = toolResults(pi);
    assert.deepEqual(result?.answers, ANSWER);
    assert.equal(store.attention.openItems(conv).length, 0);
    assert.equal(host.askWaiting(conv), undefined);
    assert.equal(store.commandState("a1")?.state, "sent");
  } finally {
    await pi.close();
  }
});

test("real Pi E2E in-turn ask_user: writing instead lets the card go and the message comes next", { timeout: 90_000 }, async () => {
  const pi = await realPi("ask-written-past", [], withAsk());
  const { host, conv, store } = pi;
  try {
    assert.equal((await host.command("q1", conv, { type: "prompt", message: ASK })).t, "ack");
    await pi.until(() => inTurnCard(pi) !== undefined, "the card to show while the turn runs");
    const card = inTurnCard(pi)!;
    // The composer sends a follow-up while a turn runs: unless the card gives way it would wait behind the card for good.
    assert.equal((await host.command("w1", conv, { type: "follow_up", message: "use main instead" })).t, "ack");
    await pi.until(() => pi.live("agent_settled").length > 0 && talk(pi.shape()).length === 5, "the turn to end");

    assert.equal(pi.live("agent_start").length, 1);
    const shape = talk(pi.shape());
    assert.deepEqual(shape.slice(0, 3), ["message:user", "message:assistant", "message:toolResult"]);
    assert.deepEqual(shape.slice(3), ["message:user", "message:assistant"]);
    assert.equal(store.attention.openItems(conv).length, 0);
    assert.equal(toolResults(pi)[0]?.answers, undefined);
    // Answering it now is refused: it is gone.
    const late = await host.command("a1", conv, { type: "answer", request: card.id, answers: ANSWER });
    assert.equal(late.t === "ack" && late.status, "failed");
  } finally {
    await pi.close();
  }
});

test("real Pi E2E in-turn ask_user: a message already waiting in the queue lets the card go at once", { timeout: 90_000 }, async () => {
  const pi = await realPi("ask-after-queued", [], withAsk());
  const { host, conv, store } = pi;
  try {
    // The person writes while the model is still thinking, before it asks: the card must not hold the message back.
    assert.equal((await host.command("q1", conv, { type: "prompt", message: `[DELAY:1500]${ASK}` })).t, "ack");
    await pi.until(() => pi.live("agent_start").length > 0, "the turn to start");
    const queued = await host.command("w1", conv, { type: "follow_up", message: "use main instead" });
    assert.equal(queued.t === "ack" && queued.disposition, "queued");
    await pi.until(() => pi.live("agent_settled").length > 0 && talk(pi.shape()).length === 5, "the turn to end", 10_000);

    assert.equal(pi.live("agent_start").length, 1);
    assert.deepEqual(talk(pi.shape()).slice(3), ["message:user", "message:assistant"]);
    assert.equal(store.attention.openItems(conv).length, 0);
    assert.ok(!docks(pi).some((dock) => dock.attention.some((item) => item.kind === "question" && item.inTurn)), "never waited");
  } finally {
    await pi.close();
  }
});

test("real Pi E2E in-turn ask_user: parked after the wait, the turn ends and the answer starts a new one", { timeout: 90_000 }, async () => {
  const pi = await realPi("ask-parked", [], withAsk({ askWaitMs: 800 }));
  const { host, conv, store } = pi;
  try {
    assert.equal((await host.command("q1", conv, { type: "prompt", message: ASK })).t, "ack");
    const parked = () =>
      docks(pi)
        .at(-1)
        ?.attention.find((item) => item.kind === "question" && !item.inTurn);
    await pi.until(() => talk(pi.shape()).length === 3 && parked() !== undefined, "the wait to run out and the turn to end");
    assert.deepEqual(talk(pi.shape()), ["message:user", "message:assistant", "message:toolResult"]);
    const card = parked();
    assert.ok(card, "the card stays open");
    assert.equal(card.kind === "question" && card.inTurn, undefined);
    assert.equal(store.attention.openItems(conv).length, 1);

    assert.equal((await host.command("a1", conv, { type: "answer", request: card.id, answers: ANSWER })).t, "ack");
    await pi.until(() => pi.live("agent_settled").length >= 2 && talk(pi.shape()).length === 5, "the answer's turn");
    assert.equal(pi.live("agent_start").length, 2);
    assert.equal(talk(pi.shape())[3], "message:user");
  } finally {
    await pi.close();
  }
});

test("real Pi E2E in-turn ask_user: Stop ends the wait and the turn", { timeout: 90_000 }, async () => {
  const pi = await realPi("ask-stopped", [], withAsk());
  const { host, conv, store } = pi;
  try {
    assert.equal((await host.command("q1", conv, { type: "prompt", message: ASK })).t, "ack");
    await pi.until(() => inTurnCard(pi) !== undefined, "the card to show while the turn runs");
    assert.equal((await host.command("s1", conv, { type: "abort" })).t, "ack");
    await pi.until(() => pi.live("agent_settled").length > 0, "the turn to stop", 15_000);
    assert.equal(host.isRunning(conv), false);
    assert.equal(host.askWaiting(conv), undefined);
    assert.equal(store.attention.openItems(conv).length, 0);
  } finally {
    await pi.close();
  }
});
