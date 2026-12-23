import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createHandoff } from "../apps/desktop/electron/handoff.ts";
import identity from "../apps/desktop/electron/identity.json" with { type: "json" };

function setup({ paired = true } = {}) {
  const state = { paired, viewing: undefined as string | undefined };
  const opened: string[] = [];
  const offers: (string | undefined)[] = [];
  const app = Object.assign(new EventEmitter(), {
    setUserActivity: (type: string, userInfo: { conversationId?: string }) => {
      assert.equal(type, identity.handoffActivity);
      assert.deepEqual(Object.keys(userInfo), ["conversationId"]);
      offers.push(userInfo.conversationId);
    },
    invalidateCurrentActivity: () => offers.push(undefined),
  });
  const handoff = createHandoff({ app, paired: () => state.paired, viewing: () => state.viewing, open: (id) => opened.push(id) });
  const arrive = (type: string, userInfo: unknown) => {
    let taken = false;
    app.emit("continue-activity", { preventDefault: () => (taken = true) }, type, userInfo);
    return taken;
  };
  return { state, opened, offers, handoff, arrive };
}

test("a conversation handed off to an app that is still starting opens once it has its server, and once only", () => {
  const { state, opened, handoff, arrive } = setup({ paired: false });
  assert.equal(arrive(identity.handoffActivity, { conversationId: "main_a" }), true);
  assert.deepEqual(opened, []);
  state.paired = true;
  handoff.openAsked();
  handoff.openAsked();
  assert.deepEqual(opened, ["main_a"]);
});

test("another app's activity, or one without a usable conversation, opens nothing", () => {
  const { opened, arrive } = setup();
  assert.equal(arrive("com.example.other", { conversationId: "main_a" }), false);
  for (const userInfo of [undefined, null, {}, { conversationId: "" }, { conversationId: 7 }, { conversationId: "x".repeat(201) }]) {
    assert.equal(arrive(identity.handoffActivity, userInfo), false);
  }
  assert.deepEqual(opened, []);
});

test("the iPhone is offered the conversation on screen, and nothing once there is none", () => {
  const { state, offers, handoff } = setup();
  handoff.sync();
  state.viewing = "main_a";
  handoff.sync();
  handoff.sync();
  state.viewing = "session-1";
  handoff.sync();
  state.viewing = undefined;
  handoff.sync();
  assert.deepEqual(offers, ["main_a", "session-1", undefined]);
});
