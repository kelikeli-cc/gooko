// Real Pi E2E for the per-turn memory recall across a restart: a conversation's Pi is stopped when idle and resumed on
// the same session file, with the earlier recall messages still in its context. The passages they carried are read
// back from the session (`details.keys` on the hidden `gooko-memory-recall` message), so the resumed process does not
// attach them again (extensions/long-term-memory.ts, docs/memory.md).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { RECALL_LOG } from "../fixtures/recall-ext.ts";
import { realPi } from "./harness.ts";

test("real Pi E2E recall: a resumed Pi does not recall again what the session already carries", { timeout: 90_000 }, async () => {
  const pi = await realPi("recall-resume", ["recall-ext.ts"], { options: { idleMs: 1_500 } });
  const { host, store, conv } = pi;
  const settled = () => pi.live("agent_settled").length;
  const cwd = store.conversation(conv)!.cwd;
  const log = () =>
    readFileSync(join(cwd, RECALL_LOG), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { pid: number; exclude: string[] });
  const send = async (key: string, message: string) => {
    const before = settled();
    assert.equal((await host.command(key, conv, { type: "prompt", message })).t, "ack");
    await pi.until(() => settled() > before, `${key} to settle`);
  };
  try {
    await send("first", "check [RECALL k-one]");
    const recalls = () =>
      store.entries(conv, 500).flatMap((row) => {
        const entry = row.entry as { type?: string; customType?: string; details?: unknown };
        return entry.type === "custom_message" && entry.customType === "gooko-memory-recall" ? [entry.details] : [];
      });
    assert.deepEqual(recalls(), [{ keys: ["k-one"] }]);

    // Left idle, the Pi process is stopped; the next message starts a new one on the same session.
    assert.notEqual(host.pgid(conv), undefined);
    for (const until = Date.now() + 15_000; host.pgid(conv) !== undefined; ) {
      assert.ok(Date.now() < until, "the idle Pi was not stopped");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await send("second", "check [RECALL k-one] again");
    const [one, two] = log();
    assert.notEqual(two?.pid, one?.pid, "the second recall came from a new Pi process");
    assert.deepEqual(one?.exclude, []);
    assert.deepEqual(two?.exclude, ["k-one"], "the resumed process knows what the session already carries");
    assert.deepEqual(recalls(), [{ keys: ["k-one"] }], "the passage was not attached again");
  } finally {
    await pi.close();
  }
});
