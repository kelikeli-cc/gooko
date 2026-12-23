// Real Pi E2E for a compaction, the way Gooko's long-term memory asks for one (an extension command calling
// `ctx.compact()`): Pi's compaction events and entry as Gooko projects them, and a message sent meanwhile. Pi refuses a
// prompt during a compaction; src/pi/rpc.ts recognizes that refusal by its wording and hands the prompt over once the
// compaction ends. test/host-runtime.test.ts checks the same with test/fixtures/fake-pi.mjs, whose wording is copied.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { ConversationState } from "../../src/protocol.ts";
import { realPi } from "./harness.ts";

// Pi keeps about 20k tokens of the newest messages: two long turns leave the first to summarize.
const LONG = (tag: string, word: string) => `${tag} ${`${word} `.repeat(16_000)}`;

test("real Pi E2E compaction: projected as Pi stores it, and a message sent meanwhile waits for it", { timeout: 90_000 }, async () => {
  const pi = await realPi("compaction", ["compact-ext.ts"]);
  const { host, store, conv } = pi;
  const settled = () => pi.live("agent_settled").length;
  try {
    for (const [key, message] of [
      ["long-1", LONG("ALPHA", "lorem")],
      ["long-2", LONG("OMEGA", "ipsum")],
      ["short", "OMEGA short"],
    ] as const) {
      const before = settled();
      assert.equal((await host.command(key, conv, { type: "prompt", message })).t, "ack");
      await pi.until(() => settled() > before, `${key} to settle`);
    }

    // The summary request reaches the scripted model with these instructions, which make it stream slowly.
    assert.equal((await host.command("compact", conv, { type: "prompt", message: "/e2e-compact [SLOW_STREAM]" })).t, "ack");
    const states = () => pi.frames.flatMap((f) => (f.t === "state" ? [f.state as ConversationState] : []));
    await pi.until(() => states().some((s) => s.compacting), "the compaction to start");
    assert.equal(states().find((s) => s.compacting)?.compactionReason, "manual");

    assert.deepEqual(await host.command("during", conv, { type: "prompt", message: "你好 during" }, undefined, undefined, true), {
      t: "ack",
      key: "during",
      status: "accepted",
    });
    assert.equal(store.commandState("during")?.state, "pending", "held while Pi compacts");

    await pi.until(() => pi.live("compaction_end").length > 0, "the compaction to end");
    const [end] = pi.live<{ aborted: boolean; errorMessage?: string }>("compaction_end");
    assert.equal(end?.aborted, false);
    assert.equal(end?.errorMessage, undefined);
    // Pi settles once for the compaction itself; the held message's turn is the reply after the compaction entry.
    const replied = () => {
      const shape = pi.shape();
      return shape.includes("compaction:") && shape.at(-1) === "message:assistant" && shape.lastIndexOf("compaction:") < shape.length - 1;
    };
    await pi.until(replied, "the held message's reply");

    assert.equal(store.commandState("during")?.state, "sent");
    assert.equal(pi.live("gooko_interrupted").length, 0, "the held message was handed over, not dropped");
    assert.equal(states().at(-1)?.compacting, undefined);

    const shape = pi.shape();
    const at = shape.indexOf("compaction:");
    assert.ok(at > 0, `no compaction entry: ${shape.join(" ")}`);
    assert.deepEqual(shape.slice(at), ["compaction:", "message:user", "custom_message:", "message:assistant"]);
    const entries = store.entries(conv, 500).map((row) => row.entry as { type: string; summary?: string; message?: unknown });
    assert.match(entries[at]?.summary ?? "", /mountain-1/, "the scripted model's summary is the one stored");
    assert.match(JSON.stringify(entries[at + 1]?.message), /你好 during/);
    // A coding session's first turn after it: where the messages compacted away still are (extensions/history-hint.ts).
    const hint = (entries[at + 2] as { customType?: string; content?: string }) ?? {};
    assert.equal(hint.customType, "gooko-history-hint");
    const file = hint.content?.match(/They are all in (\S+\.jsonl), /)?.[1];
    assert.match(readFileSync(file ?? "", "utf8"), /ALPHA lorem/);
    // The scripted model echoes the last thing it was sent: the hint reached it, behind the held message.
    assert.match(JSON.stringify(entries.at(-1)?.message), /echo: \[Gooko\] This conversation was compacted/);

    assert.deepEqual(
      store.entries(conv, 500).map((row) => row.entryId),
      await host.sessionEntryIds(conv),
    );
  } finally {
    await pi.close();
  }
});
