// Every push event is built in one place from its conversation (src/push/notice.ts): an in-turn card is its running
// turn's, so it carries the turn's own device (F4) and its emergency (F2), as the turn's end would.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readIdentity } from "../src/gooko/identity.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import { pushEvent } from "../src/push/notice.ts";
import type { PushNotifyEvent, PushService } from "../src/push/service.ts";
import { TimeSensitiveReplies } from "../src/push/time-sensitive.ts";
import { notifyPushForInTurnAsk, notifyPushForSettled } from "../src/push/triggers.ts";
import { TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";
import { phonePush } from "./push-fixture.ts";

const ASSISTANT = `assistant_${TEST_USER}_ops`;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "gooko-push-notice-"));
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = testStore(join(dir, "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.upsertConversation({ id: ASSISTANT, kind: "assistant", cwd: dir, title: "Ops", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const open = (conversationId: string, id: string) =>
    store.attention.open({
      id,
      conversationId,
      kind: "question",
      payload: {
        callId: id,
        questions: [{ id: `${id}:0`, callId: id, index: 0, question: "Roll back?", kind: "decision", multiSelect: false, options: [] }],
      },
    });
  const pushed: PushNotifyEvent[] = [];
  const push = {
    notify: async (event: PushNotifyEvent) => {
      pushed.push(event);
      return 1;
    },
    timeSensitiveReplies: new TimeSensitiveReplies(),
  } as unknown as PushService;
  const cleanup = () => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, home, store, open, push, pushed, cleanup };
}

const mac = { deviceId: "mac-1", platform: "macos" as const };

test("an in-turn card carries the turn's own device when its person drove the turn, and none for a background wake", () => {
  const { home, store, open, push, pushed, cleanup } = setup();
  try {
    const row = store.conversation(TEST_MAIN)!;
    const driven = { lastClient: () => mac as never, runningActors: () => [{ kind: "owner" as const }] };
    open(TEST_MAIN, "ask-1");
    notifyPushForInTurnAsk({ home, store, host: driven, push, row, callId: "ask-1" });
    assert.equal(pushed.length, 1);
    assert.equal(pushed[0]!.initiatorDeviceId, "mac-1");
    assert.equal(pushed[0]!.initiatorPlatform, "macos");
    assert.equal(pushed[0]!.subject, "ask:ask-1");

    // A turn the server woke: the device that last wrote here started nothing.
    const woken = { lastClient: () => mac as never, runningActors: () => [{ kind: "system" as const }] };
    open(TEST_MAIN, "ask-2");
    notifyPushForInTurnAsk({ home, store, host: woken, push, row, callId: "ask-2" });
    assert.equal(pushed.length, 2);
    assert.equal(pushed[1]!.initiatorDeviceId, undefined);
    assert.equal(pushed[1]!.initiatorPlatform, undefined);
  } finally {
    cleanup();
  }
});

test("a card raised in a turn marked time-sensitive is an emergency, and the parked turn does not raise it again", async () => {
  const { home, store, open, cleanup } = setup();
  const { push, alerts, events, settle, close } = phonePush(home, store);
  try {
    const row = store.conversation(ASSISTANT)!;
    push.timeSensitiveReplies.mark(ASSISTANT);
    open(ASSISTANT, "ask-1");
    notifyPushForInTurnAsk({ home, store, push, row, callId: "ask-1" });
    await settle();
    assert.equal(alerts.length, 1);
    assert.equal(events[0]!.kind, "ask_user");
    assert.equal(events[0]!.timeSensitive, "judged");
    assert.deepEqual([alerts[0]!.kind, alerts[0]!.level], ["ask_user", "time-sensitive"], "loud on the wire");
    assert.equal(push.timeSensitiveReplies.has(ASSISTANT), true, "the turn's end still takes the mark");

    notifyPushForSettled({
      home,
      store,
      host: { lastClient: () => undefined },
      push,
      row,
      run: { fromSeq: 0, actors: [] },
      manualAbort: false,
      continuing: false,
    });
    await settle();
    assert.equal(alerts.length, 1, "parked on the card its person was told of loudly");
    assert.equal(push.timeSensitiveReplies.has(ASSISTANT), false);
  } finally {
    close();
    cleanup();
  }
});

test("a turn marked after its card went out ordinary raises the emergency when it parks on that card", async () => {
  const { home, store, open, cleanup } = setup();
  const { push, alerts, events, settle, close } = phonePush(home, store);
  try {
    const row = store.conversation(ASSISTANT)!;
    open(ASSISTANT, "ask-1");
    notifyPushForInTurnAsk({ home, store, push, row, callId: "ask-1" });
    await settle();
    assert.equal(alerts.length, 1);
    assert.equal(events[0]!.timeSensitive, undefined);
    assert.equal(alerts[0]!.level, "active");

    push.timeSensitiveReplies.mark(ASSISTANT);
    notifyPushForSettled({
      home,
      store,
      host: { lastClient: () => mac as never },
      push,
      row,
      run: { fromSeq: 7, actors: [{ kind: "owner" }] },
      manualAbort: false,
      continuing: false,
    });
    await settle();
    assert.equal(alerts.length, 2, "an emergency always raises");
    assert.equal(events[1]!.kind, "ask_user");
    assert.equal(events[1]!.body, "Roll back?");
    assert.equal(events[1]!.timeSensitive, "judged");
    assert.equal(events[1]!.initiatorDeviceId, "mac-1");
    assert.equal(events[1]!.subject, "turn:7");
    assert.deepEqual([alerts[1]!.body, alerts[1]!.level], ["Roll back?", "time-sensitive"]);
  } finally {
    close();
    cleanup();
  }
});

test("the builder takes kind, sender and title from the conversation's row, and only what the caller says besides", () => {
  const { home, store, cleanup } = setup();
  try {
    const sources = { home, store };
    assert.deepEqual(pushEvent(sources, TEST_USER, ASSISTANT, { body: "Done.", kind: "reply" }), {
      userId: TEST_USER,
      conversationId: ASSISTANT,
      conversationKind: "assistant",
      senderId: "ops",
      title: "Ops",
      body: "Done.",
      kind: "reply",
    });
    assert.deepEqual(pushEvent(sources, TEST_USER, TEST_MAIN, { title: "Nightly", body: "Ran.", kind: "routine", subject: "run:3", timeSensitive: "agreed" }), {
      userId: TEST_USER,
      conversationId: TEST_MAIN,
      conversationKind: "main",
      senderId: "main",
      title: "Nightly",
      body: "Ran.",
      kind: "routine",
      timeSensitive: "agreed",
      subject: "run:3",
    });
    // No row: told by its id, the main conversation as the person's Gooko.
    const other = "main_u-without-row";
    const event = pushEvent(sources, "u-without-row", other, { body: "Hi.", kind: "reply" });
    assert.equal(event.conversationKind, "main");
    assert.equal(event.senderId, "main");
    assert.equal(event.title, readIdentity(home, "u-without-row").name);
    // A settled turn without its person: no device, and no mark means not loud.
    const turn = pushEvent({ ...sources, host: { lastClient: () => mac as never } }, TEST_USER, TEST_MAIN, {
      body: "Done.",
      kind: "reply",
      turn: { actors: [{ kind: "assistant" }], marked: false },
    });
    assert.equal(turn.initiatorDeviceId, undefined);
    assert.equal(turn.timeSensitive, undefined);
  } finally {
    cleanup();
  }
});

test("a turn given up because it kept losing its agent tells its person, and not with what it said on the way", () => {
  const { home, store, push, pushed, cleanup } = setup();
  try {
    const said: { id: string; [key: string]: unknown } = {
      type: "message",
      id: "a1",
      message: { role: "assistant", content: [{ type: "text", text: "All done." }] },
    };
    store.appendEntries(TEST_MAIN, [said]);
    const row = store.conversation(TEST_MAIN)!;
    const run = { fromSeq: 0, exited: true, actors: [{ kind: "owner" as const }] };
    notifyPushForSettled({ home, store, host: { lastClient: () => undefined }, push, row, run, manualAbort: false, continuing: false });
    assert.equal(pushed.length, 1);
    assert.ok(!pushed[0]!.body.includes("All done."));
  } finally {
    cleanup();
  }
});
