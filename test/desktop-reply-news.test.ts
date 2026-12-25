// What a screen reader hears of a conversation as it goes on (apps/desktop/src/views/conversation/replyNews.ts).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type ReplyState, replyNews } from "../apps/desktop/src/views/conversation/replyNews.ts";

/** What is said as a conversation goes through these states. */
const said = (...states: ReplyState[]) => states.slice(1).map((now, i) => replyNews(states[i]!, now));
const idle = { streaming: false, asking: false };
const working = { streaming: true, asking: false };

describe("a person who cannot see the conversation", () => {
  test("hears that a reply is done, and each one after it", () => {
    assert.deepEqual(said(idle, working, idle, working, idle), ["working", "replied", "working", "replied"]);
  });

  test("hears that a question waits, whether the turn goes on meanwhile or not, and not that it is a finished reply", () => {
    assert.deepEqual(said(working, { streaming: false, asking: true }), ["asked"]);
    assert.deepEqual(said(working, { streaming: true, asking: true }, { streaming: false, asking: true }), ["asked", undefined]);
  });

  test("hears nothing when an answered question closes and no turn ran", () => {
    assert.deepEqual(said({ streaming: false, asking: true }, idle), [undefined]);
  });
});
