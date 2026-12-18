// Unit tests for ordered conversation retirement cleanup (`ConversationTeardown`).
import assert from "node:assert/strict";
import { test } from "node:test";
import { ConversationTeardown } from "../src/gooko/teardown.ts";

test("ConversationTeardown runs sync then async steps in registration order and isolates step errors", async () => {
  const log: string[] = [];
  const teardown = new ConversationTeardown();

  teardown
    .addSync("first", (id) => log.push(`sync:first:${id}`))
    .addSync("boom", () => {
      log.push("sync:boom");
      throw new Error("simulated sync error");
    })
    .addSync("third", (id, meta) => log.push(`sync:third:${id}:${meta.kind ?? meta.row?.kind ?? "none"}`))
    .addAsync("async1", async (id) => {
      await Promise.resolve();
      log.push(`async:1:${id}`);
    })
    .addAsync("asyncBoom", async () => {
      log.push("async:boom");
      throw new Error("simulated async error");
    })
    .addAsync("async2", async (id) => {
      log.push(`async:2:${id}`);
    });

  teardown.runSync("s-1", { kind: "session" });
  assert.deepEqual(log, ["sync:first:s-1", "sync:boom", "sync:third:s-1:session"]);

  log.length = 0;
  await teardown.retire("a-1", { kind: "assistant", userId: "u1" });
  assert.deepEqual(log, ["sync:first:a-1", "sync:boom", "sync:third:a-1:assistant", "async:1:a-1", "async:boom", "async:2:a-1"]);
});
