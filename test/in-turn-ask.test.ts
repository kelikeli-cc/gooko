// An `ask_user` card that waits in its turn (src/conversation-asks.ts):
// what settles the waiting call, the status it gives its conversation, the answers its result projects, and the one
// push it gets. The whole run on real Pi: test/e2e/in-turn-ask.test.ts.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { computeConversationStatus } from "../src/attention/status.ts";
import { type AskOutcome, answeredCall, askUserDialog, goesOnFrom, InTurnAsks } from "../src/conversation-asks.ts";
import { projectEntries } from "../src/entry-projection-batch.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import { notifyPushForInTurnAsk, notifyPushForSettled } from "../src/push/triggers.ts";
import { TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";
import { phonePush } from "./push-fixture.ts";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "gooko-in-turn-ask-"));
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = testStore(join(dir, "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const open = (id: string) =>
    store.attention.open({
      id,
      conversationId: TEST_MAIN,
      kind: "question",
      payload: {
        callId: id,
        questions: [{ id: `${id}:0`, callId: id, index: 0, question: "Which branch?", kind: "decision", multiSelect: false, options: [] }],
      },
    });
  const cleanup = () => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, home, store, open, cleanup };
}

/** A turn of the conversation is over, with a reply when `text` is given. */
function turnEnds(on: Pick<Parameters<typeof notifyPushForSettled>[0], "home" | "store" | "push" | "row">, how: { text?: string; manualAbort?: boolean } = {}) {
  const fromSeq = how.text ? (on.store.entries(TEST_MAIN, 1).at(-1)?.seq ?? 0) : 0;
  if (how.text) {
    const message = { role: "assistant", content: [{ type: "text", text: how.text }], stopReason: "stop" };
    on.store.appendEntries(TEST_MAIN, [{ id: `e-${fromSeq + 1}`, type: "message", message } as { id: string }]);
  }
  notifyPushForSettled({
    ...on,
    host: { lastClient: () => undefined } as never,
    run: { fromSeq, actors: [] },
    manualAbort: how.manualAbort === true,
    continuing: false,
  });
}

test("a waiting call is settled once: by its answer, by its person writing instead, by the wait, by the server, by its Pi", async () => {
  const { store, open, cleanup } = setup();
  try {
    const changed: string[] = [];
    const asks = new InTurnAsks(store.attention, { waitMs: 60_000, changed: (id) => changed.push(id) });
    const answers = [{ question: "Which branch?", answer: "dev" }];

    open("ask-1");
    const answered = asks.wait(TEST_MAIN, "ask-1");
    assert.equal(asks.waiting(TEST_MAIN), "ask-1");
    assert.equal(asks.answer(TEST_MAIN, "ask-other", answers), false, "another card is not the one waiting");
    assert.equal(asks.answer(TEST_MAIN, "ask-1", answers, "on dev, please"), true);
    assert.deepEqual(await answered, { status: "answered", answers, note: "on dev, please" });
    assert.equal(asks.answer(TEST_MAIN, "ask-1", answers), false, "answered once");
    assert.equal(asks.waiting(TEST_MAIN), undefined);

    // Its person wrote instead: the attention rules supersede the card, which lets the call go.
    open("ask-2");
    const writtenPast = asks.wait(TEST_MAIN, "ask-2");
    store.attention.resolve("ask-2", "superseded", "test");
    assert.deepEqual(await writtenPast, { status: "superseded" });

    // Stopped or archived: nobody reads the result.
    open("ask-3");
    const stopped = asks.wait(TEST_MAIN, "ask-3");
    store.attention.resolve("ask-3", "cancelled", "test");
    assert.deepEqual(await stopped, { status: "cancelled" });

    // The server drains or holds: parked, the card stays open.
    open("ask-4");
    const parked = asks.wait(TEST_MAIN, "ask-4");
    asks.park();
    assert.deepEqual(await parked, { status: "awaiting_owner_response" });
    assert.equal(store.attention.openItems(TEST_MAIN).length, 1);
    store.attention.resolve("ask-4", "cancelled", "test");

    // Its Pi is gone: the call is let go, the card stays (parked).
    open("ask-5");
    const dropped = asks.wait(TEST_MAIN, "ask-5");
    asks.drop(TEST_MAIN);
    assert.deepEqual(await dropped, { status: "cancelled" });
    assert.equal(store.attention.openItems(TEST_MAIN)[0]?.id, "ask-5");

    // Every start and stop of a wait changed the dock and the status.
    assert.equal(changed.length, 10);
  } finally {
    cleanup();
  }
});

test("a waiting call is parked when the wait runs out, and pushed once after the grace", async () => {
  const { store, open, cleanup } = setup();
  try {
    const due: string[] = [];
    const asks = new InTurnAsks(store.attention, { waitMs: 60, pushGraceMs: 20, changed: () => {}, pushDue: (_id, callId) => due.push(callId) });
    open("ask-1");
    const outcome: AskOutcome = await asks.wait(TEST_MAIN, "ask-1");
    assert.deepEqual(outcome, { status: "awaiting_owner_response" });
    assert.deepEqual(due, ["ask-1"]);

    // Answered within the grace: no push.
    open("ask-2");
    const answered = asks.wait(TEST_MAIN, "ask-2");
    asks.answer(TEST_MAIN, "ask-2", []);
    await answered;
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.deepEqual(due, ["ask-1"]);
  } finally {
    cleanup();
  }
});

test("a run waiting on its card waits on its person; otherwise running wins", () => {
  assert.deepEqual(computeConversationStatus({ running: true, runStartedAt: 5, openAttention: ["question"], askingInTurn: true }), {
    phase: "waiting",
    on: ["question"],
  });
  assert.deepEqual(computeConversationStatus({ running: true, runStartedAt: 5, openAttention: ["question"] }), { phase: "running", since: 5 });
});

test("an ask_user result answered in its turn projects its answers; a parked one does not", () => {
  const { home, store, cleanup } = setup();
  try {
    const call = { type: "toolCall", id: "ask-1", name: "ask_user", arguments: { questions: [{ question: "Which branch?" }] } };
    const result = (id: string, details: unknown) => ({
      id,
      type: "message",
      message: { role: "toolResult", toolCallId: "ask-1", toolName: "ask_user", content: [{ type: "text", text: "{}" }], details, isError: false },
    });
    store.appendEntries(TEST_MAIN, [
      { id: "a1", type: "message", message: { role: "assistant", content: [call], stopReason: "toolUse" } } as { id: string },
      result("r1", {
        ok: true,
        status: "answered",
        answers: [
          { question: "Which branch?", answer: "dev" },
          { question: "Tests?", answer: "", skipped: true },
          { question: "What should CI do with the slow suite?", answer: "skip" },
        ],
      }),
      result("r2", { ok: true, status: "awaiting_owner_response", questionCount: 1 }),
    ]);
    const projected = projectEntries(home, store, TEST_MAIN, store.entries(TEST_MAIN, 10));
    const results = projected.filter((entry) => entry.kind === "tool_result");
    assert.deepEqual(
      results.map((entry) => (entry.kind === "tool_result" ? entry.answers : undefined)),
      [
        [
          { question: "Which branch?", answer: "dev" },
          { question: "Tests?", answer: "", skipped: true },
          // Skipped is what the answer says it is, never a guess from its words.
          { question: "What should CI do with the slow suite?", answer: "skip" },
        ],
        undefined,
      ],
    );
  } finally {
    cleanup();
  }
});

test("a card pushed while its turn waited is not pushed again when the parked turn ends, nor when a later one does", async () => {
  const { home, store, open, cleanup } = setup();
  const { push, alerts, settle, close } = phonePush(home, store);
  try {
    const row = store.conversation(TEST_MAIN)!;
    open("ask-1");
    notifyPushForInTurnAsk({ home, store, push, row, callId: "ask-1" });
    notifyPushForInTurnAsk({ home, store, push, row, callId: "ask-1" });
    await settle();
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0]!.kind, "ask_user");
    assert.equal(alerts[0]!.body, "Which branch?");

    const settled = () => turnEnds({ home, store, push, row });
    settled();
    await settle();
    assert.equal(alerts.length, 1, "parked, its person already knows");
    // A later turn that ends on the same card (still open, not yet seen) is not told again either.
    settled();
    await settle();
    assert.equal(alerts.length, 1);
    // A card no longer open is not pushed.
    store.attention.resolve("ask-1", "cancelled", "test");
    notifyPushForInTurnAsk({ home, store, push, row, callId: "ask-1" });
    await settle();
    assert.equal(alerts.length, 1);
  } finally {
    close();
    cleanup();
  }
});

test("a card its person was told of and then read is not pushed again when its turn parks on it, unless as an emergency", async () => {
  const { home, store, open, cleanup } = setup();
  const { push, userId, alerts, settle, close } = phonePush(home, store);
  try {
    const row = store.conversation(TEST_MAIN)!;
    const parks = () => turnEnds({ home, store, push, row });
    open("ask-1");
    notifyPushForInTurnAsk({ home, store, push, row, callId: "ask-1" });
    await settle();
    assert.equal(alerts.length, 1);
    // Read on the phone, not answered: the notice goes, and minutes later the turn stops waiting and parks on the card.
    push.onConversationRead(userId, TEST_MAIN);
    parks();
    await settle();
    assert.equal(alerts.length, 1, "seen already");
    // A later turn that parks on it marked as an emergency says something the card did not.
    push.timeSensitiveReplies.mark(TEST_MAIN);
    parks();
    await settle();
    assert.deepEqual(
      alerts.map((alert) => alert.level),
      ["active", "time-sensitive"],
    );
  } finally {
    close();
    cleanup();
  }
});

test("a card the agent goes on without is pushed on its own, and the end of the turn tells its reply", async () => {
  const { home, store, cleanup } = setup();
  const { push, alerts, settle, close } = phonePush(home, store);
  try {
    const row = store.conversation(TEST_MAIN)!;
    const due: string[] = [];
    const asks = new InTurnAsks(store.attention, { pushGraceMs: 10, changed: () => {}, pushDue: (_id, callId) => due.push(callId) });
    const host = {
      askWaiting: () => undefined,
      isHandedOver: () => false,
      waitForAnswer: () => assert.fail("nothing waits"),
      askedMeanwhile: (id: string, callId: string) => asks.pushLater(id, callId),
    };
    const questions = [{ question: "Which branch?", options: [{ label: "main" }, { label: "dev" }] }];
    const input = { callId: "ask-1", keepWorking: true, questions };
    assert.equal((await askUserDialog({ store, host }, row, input)).status, "asked");
    assert.equal((await askUserDialog({ store, host }, row, input)).status, "asked", "asked again by the next agent: still one card");
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(due, ["ask-1"]);
    // Its agent may die inside the call: the answer is a message all the same, as the call has no place for one.
    assert.equal(answeredCall(store.attention, { type: "answer", request: "ask-1", answers: [] }), undefined);
    store.attention.claimForAnswer(TEST_MAIN, "ask-1", "key-1");
    notifyPushForInTurnAsk({ home, store, push, row, callId: "ask-1" }); // answered, and waiting for the turn's next step
    store.attention.releaseAnswerClaim("ask-1", "key-1");
    notifyPushForInTurnAsk({ home, store, push, row, callId: "ask-1" });
    turnEnds({ home, store, push, row }, { text: "The tests are done." });
    await settle();
    assert.deepEqual(
      alerts.map(({ kind, body }) => [kind, body]),
      [
        ["ask_user", "Which branch?"],
        ["reply", "The tests are done."],
      ],
    );
  } finally {
    close();
    cleanup();
  }
});

test("a second ask_user while a card waits in the turn is refused, and the first keeps waiting", async () => {
  const { store, cleanup } = setup();
  try {
    const row = store.conversation(TEST_MAIN)!;
    const answered = async () => ({ status: "answered" as const, answers: [] });
    const host = { askWaiting: () => "ask-1", askedMeanwhile: () => {}, isHandedOver: () => false, waitForAnswer: answered };
    const questions = [{ question: "Which branch?", options: [{ label: "main" }, { label: "dev" }] }];
    await assert.rejects(askUserDialog({ store, host }, row, { callId: "ask-2", questions }), /put every question in one ask_user call/);
    assert.equal(store.attention.openItems(TEST_MAIN).length, 0);
    const free = { ...host, askWaiting: () => undefined };
    assert.deepEqual(await askUserDialog({ store, host: free }, row, { callId: "ask-2", questions }), {
      ok: true,
      id: "ask-2",
      questionCount: 1,
      status: "answered",
      answers: [],
    });
  } finally {
    cleanup();
  }
});

test("a card answered in its turn does not hold back the push of the reply the turn ends on", async () => {
  const { home, store, open, cleanup } = setup();
  const { push, alerts, settle, close } = phonePush(home, store);
  try {
    const row = store.conversation(TEST_MAIN)!;
    const settled = (how: { manualAbort?: boolean } = {}) => turnEnds({ home, store, push, row }, { text: "Deployed.", ...how });
    open("ask-1");
    notifyPushForInTurnAsk({ home, store, push, row, callId: "ask-1" });
    await settle();
    store.attention.resolve("ask-1", "answered", "k1");
    settled();
    await settle();
    assert.deepEqual(
      alerts.map((alert) => [alert.kind, alert.body]),
      [
        ["ask_user", "Which branch?"],
        ["reply", "Deployed."],
      ],
    );

    // Stopped after its card was pushed: the next turn's reply is pushed all the same.
    open("ask-2");
    notifyPushForInTurnAsk({ home, store, push, row, callId: "ask-2" });
    await settle();
    settled({ manualAbort: true });
    store.attention.resolve("ask-2", "cancelled", "stop");
    settled();
    await settle();
    assert.deepEqual(alerts.at(-1)?.kind, "reply");
    assert.equal(alerts.length, 4);
  } finally {
    close();
    cleanup();
  }
});

test("answering the waiting card lets the call go before the card closes, so no status sees a wait on nothing", () => {
  const { store, open, cleanup } = setup();
  try {
    const asks = new InTurnAsks(store.attention, { waitMs: 60_000, changed: () => {} });
    const seen: (string | undefined)[] = [];
    store.attention.addResolvedListener(() => seen.push(asks.waiting(TEST_MAIN)));
    open("ask-1");
    void asks.wait(TEST_MAIN, "ask-1");
    store.recordCommand("a1", TEST_MAIN, { type: "answer", request: "ask-1", answers: [] });
    assert.equal(store.attention.claimForAnswer(TEST_MAIN, "ask-1", "a1").ok, true);
    asks.answerCommand(store, undefined, TEST_MAIN, "a1", { type: "answer", request: "ask-1", answers: [] });
    assert.deepEqual(seen, [undefined]);
    assert.equal(store.commandState("a1")?.state, "sent");
  } finally {
    cleanup();
  }
});

test("a turn that goes on with an answer counts from its card, unless the card waited longer than the apps can take off", () => {
  const { store, open, cleanup } = setup();
  try {
    open("ask-1");
    const { createdAt } = store.attention.get("ask-1")!;
    const answer = { type: "answer", request: "ask-1", answers: [] } as const;
    const since = (waitedMs: number, restsOn = "ask-1") => goesOnFrom(store.attention, restsOn, answer, createdAt + waitedMs);
    const HOUR = 3_600_000;
    assert.equal(since(HOUR), createdAt);
    assert.equal(since(72 * HOUR), createdAt + 72 * HOUR);
    assert.equal(since(HOUR, "ask-0"), undefined);
  } finally {
    cleanup();
  }
});
