import assert from "node:assert/strict";
import { test } from "node:test";
import { type Attempt, whileRestarting } from "../apps/desktop/src/commandRetry.ts";

const answers = (...list: Attempt[]) => {
  let calls = 0;
  return { attempt: async () => list[Math.min(calls++, list.length - 1)] as Attempt, calls: () => calls };
};

test("a command refused by a restarting server is sent again until the new server takes it", async () => {
  const server = answers(
    { status: "restarting", error: "Gooko is restarting" },
    { status: "unknown", error: "disconnected" },
    { status: "unsent", error: "not connected" },
    { status: "accepted" },
  );
  assert.deepEqual(await whileRestarting(server.attempt, { waitMs: 0 }), { status: "accepted" });
  assert.equal(server.calls(), 4);
});

test("the new server's refusal ends the wait", async () => {
  const server = answers({ status: "restarting", error: "Gooko is restarting" }, { status: "failed", error: "no model" }, { status: "accepted" });
  assert.deepEqual(await whileRestarting(server.attempt, { waitMs: 0 }), { status: "failed", error: "no model" });
  assert.equal(server.calls(), 2);
});

test("other refusals and lost answers are returned as before, and the wait is bounded", async () => {
  assert.deepEqual(await whileRestarting(answers({ status: "failed", error: "no" }).attempt), { status: "failed", error: "no" });
  assert.deepEqual(await whileRestarting(answers({ status: "unknown", error: "lost" }).attempt), { status: "unknown", error: "lost" });
  assert.deepEqual(await whileRestarting(answers({ status: "unsent", error: "offline" }).attempt), { status: "failed", error: "offline", unsent: true });
  let time = 0;
  const stuck = answers({ status: "restarting", error: "still" });
  const result = await whileRestarting(stuck.attempt, { waitMs: 0, limitMs: 3, now: () => time++ });
  assert.deepEqual(result, { status: "unknown", error: "still" });
});
