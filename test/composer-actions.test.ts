// The buttons at the end of the composer's row (apps/desktop/src/views/composerActions.ts).
import assert from "node:assert/strict";
import test from "node:test";
import { type ComposerSituation, composerActions } from "../apps/desktop/src/views/composerActions.ts";

const actions = (given: Partial<ComposerSituation>) =>
  composerActions({ running: false, stoppable: false, busy: false, hasPayload: false, filesPending: false, disabled: false, ...given });
const working = { running: true, stoppable: true };

test("a file that uploads or failed does not take Queue away, which would put Stop under the pointer", () => {
  const queue = { stop: "secondary", send: "ready", queues: true };
  assert.deepEqual(actions({ ...working, hasPayload: true }), queue);
  assert.deepEqual(actions({ ...working, hasPayload: true, filesPending: true }), { ...queue, send: "waiting" });
  assert.deepEqual(actions({ ...working, filesPending: true }), { ...queue, send: "waiting" });
  // A compaction is stopped too, but what is sent does not queue.
  assert.deepEqual(actions({ stoppable: true, hasPayload: true, filesPending: true }), { stop: "secondary", send: "waiting", queues: false });
});

test("Stop is the only button while a turn runs and the box is empty, also as a message leaves it", () => {
  const alone = { stop: "primary", send: undefined, queues: false };
  assert.deepEqual(actions(working), alone);
  assert.deepEqual(actions({ ...working, busy: true, hasPayload: true }), alone);
});

test("with nothing to stop, the send button is always there and works only with something to send", () => {
  assert.deepEqual(actions({}), { stop: undefined, send: "waiting", queues: false });
  assert.deepEqual(actions({ hasPayload: true }), { stop: undefined, send: "ready", queues: false });
  for (const held of [{ filesPending: true }, { busy: true }, { disabled: true }]) assert.equal(actions({ hasPayload: true, ...held }).send, "waiting");
});
