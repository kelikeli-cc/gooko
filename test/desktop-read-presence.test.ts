// The desktop marks read on its presence, not on window focus (docs/plans/2026-12-20-push-notices.md, D9): the main
// process tells the window its presence after the host has the frame (apps/desktop/electron/presence.ts), and the
// window reads only while `focused` (apps/desktop/src/readPresence.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { createDesktopPresenceTracker, IDLE_AWAY_POLL_INTERVAL_MS, type PresenceState } from "../apps/desktop/electron/presence.ts";
import { readerHere, watchPresence } from "../apps/desktop/src/readPresence.ts";
import type { ClientPresenceState } from "../src/protocol.ts";

test("an idle Mac with Gooko in front stops reading, and its return reads; the host hears of each change before the window", () => {
  let idleSeconds = 0;
  const log: string[] = [];
  const tracker = createDesktopPresenceTracker({
    powerMonitor: { getSystemIdleTime: () => idleSeconds },
    // The window never loses focus: nobody touched the Mac, it just sat there.
    isWindowFocused: () => true,
    getActiveConversationId: () => "c1",
    canNotify: () => true,
    sendState: (state: PresenceState) => {
      log.push(`host:${state.state}`);
      return true;
    },
    onPresence: (state) => log.push(`window:${state}`),
  });
  let windowPresence: ClientPresenceState | undefined;
  const reads = () => readerHere({ electron: true, presence: windowPresence });
  const listen = (entry: string) => {
    if (entry.startsWith("window:")) windowPresence = entry.slice("window:".length) as ClientPresenceState;
  };

  tracker.sync();
  log.forEach(listen);
  assert.deepEqual(log, ["host:focused", "window:focused"]);
  assert.equal(reads(), true);

  idleSeconds = 125;
  tracker.sync();
  log.slice(2).forEach(listen);
  assert.deepEqual(log.slice(2), ["host:away", "window:away"]);
  assert.equal(reads(), false, "the window is still focused, but nobody is there");

  // Nothing changed: the window is not told again.
  tracker.sync();
  assert.equal(log.length, 4);

  idleSeconds = 0;
  assert.equal(tracker.current(), "focused", "asking brings it up to date");
  log.slice(4).forEach(listen);
  assert.deepEqual(log.slice(4), ["host:focused", "window:focused"]);
  assert.equal(reads(), true);
});

test("with no connection the window still hears presence; the next hello carries it", () => {
  const told: string[] = [];
  const tracker = createDesktopPresenceTracker({
    isWindowFocused: () => false,
    getActiveConversationId: () => undefined,
    canNotify: () => false,
    sendState: () => false,
    onPresence: (state) => told.push(state),
  });
  assert.equal(tracker.sync(), false);
  assert.deepEqual(told, ["present"]);
  assert.equal(tracker.current(), "present");
  assert.deepEqual(told, ["present"]);
});

test("the window reads on presence in the app, on window focus in a plain browser", () => {
  assert.equal(readerHere({ electron: true, presence: "focused" }), true);
  assert.equal(readerHere({ electron: true, presence: "present" }), false);
  assert.equal(readerHere({ electron: true, presence: "away" }), false);
  assert.equal(readerHere({ electron: true, presence: undefined }), false, "not before the main process answered");
  assert.equal(readerHere({ electron: false, windowFocused: true }), true);
  assert.equal(readerHere({ electron: false, windowFocused: false }), false);
});

test("a presence change that comes while the first answer is on its way wins over that answer", async () => {
  let listener: ((state: ClientPresenceState) => void) | undefined;
  let answer: (state: ClientPresenceState) => void = () => undefined;
  const seen: ClientPresenceState[] = [];
  const stop = watchPresence(
    {
      presence: () => new Promise<ClientPresenceState | undefined>((resolve) => (answer = resolve)),
      onPresence: (fn) => {
        listener = fn;
        return () => (listener = undefined);
      },
    },
    (state) => seen.push(state),
  );
  listener?.("away");
  answer("focused");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(seen, ["away"]);
  listener?.("focused");
  assert.deepEqual(seen, ["away", "focused"]);
  stop();
  assert.equal(listener, undefined);

  // With no change on the way, the answer is the state.
  const first: ClientPresenceState[] = [];
  watchPresence({ presence: async () => "present", onPresence: () => () => undefined }, (state) => first.push(state));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(first, ["present"]);
});

test("a person back at an idle Mac whose window stayed in front is noticed within the short poll, not the 15 s one", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let idleSeconds = 125;
  let locked = false;
  const told: string[] = [];
  const tracker = createDesktopPresenceTracker({
    powerMonitor: { getSystemIdleTime: () => idleSeconds, getSystemIdleState: () => (locked ? "locked" : "idle") },
    isWindowFocused: () => true,
    getActiveConversationId: () => "c1",
    canNotify: () => true,
    sendState: (state: PresenceState) => {
      told.push(state.state);
      return true;
    },
  });
  tracker.start();
  tracker.sync();
  assert.deepEqual(told, ["away"]);
  // The person touches the Mac 3 s later; the window gets no focus event, it never lost focus.
  t.mock.timers.tick(3_000);
  idleSeconds = 0;
  t.mock.timers.tick(IDLE_AWAY_POLL_INTERVAL_MS);
  assert.deepEqual(told, ["away", "focused"]);

  // Locked is not idle time alone: unlocking is an event, so the poll stays slow.
  locked = true;
  t.mock.timers.tick(15_000);
  assert.deepEqual(told, ["away", "focused", "away"]);
  locked = false;
  t.mock.timers.tick(IDLE_AWAY_POLL_INTERVAL_MS * 2);
  assert.deepEqual(told, ["away", "focused", "away"], "no fast poll while locked");
  t.mock.timers.tick(15_000);
  assert.deepEqual(told, ["away", "focused", "away", "focused"]);

  tracker.stop();
  idleSeconds = 125;
  t.mock.timers.tick(60_000);
  assert.equal(told.length, 4, "stop clears the live timer");
});
