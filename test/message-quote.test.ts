// A message that replies to a quoted passage: the model reads the passage with it, the apps get the two apart, and the
// quote stays with the message through the queue, an edit there and a restart.

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { recoverQueuedItem } from "../src/conversation-input.ts";
import { ConversationHost } from "../src/conversations.ts";
import { projectEntries } from "../src/entry-projection-batch.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import type { Command } from "../src/protocol.ts";
import { parseMessage } from "../src/server-parse.ts";
import { parseQuote } from "../src/shared/message-quote.ts";
import { scratch, TEST_USER, testStore } from "./helpers.ts";

const FAKE_PI = fileURLToPath(new URL("./fixtures/fake-pi.mjs", import.meta.url));

async function until(check: () => boolean, what: string, ms = 6000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

const sent = (command: unknown): Command | undefined => {
  const parsed = parseMessage(JSON.stringify({ t: "command", key: "k", conversation: "c1", command }));
  return parsed?.t === "command" ? parsed.command : undefined;
};

test("a quote is read with a message, never alone or malformed", () => {
  assert.deepEqual(sent({ type: "steer", message: "why?", quote: { text: " It failed. \r\n", seq: 4 } }), {
    type: "steer",
    message: "why?",
    quote: { text: "It failed.", seq: 4 },
  });
  assert.equal(sent({ type: "prompt", message: " ", quote: { text: "It failed." } }), undefined);
  assert.equal(sent({ type: "prompt", message: "why?", quote: { text: " " } }), undefined);
  assert.equal(sent({ type: "prompt", message: "why?", quote: "It failed." }), undefined);
  assert.deepEqual(parseQuote({ text: "It failed.", seq: -1 }), { text: "It failed." });
});

test("a long quote is cut without splitting a surrogate pair", () => {
  const { text } = parseQuote({ text: "😀".repeat(5000) })!;
  assert.ok(text.length <= 4000 && text.endsWith("😀…"));
  assert.doesNotThrow(() => encodeURIComponent(text));
});

test("the model reads the quoted passage, and the apps get it beside the person's words", async (t) => {
  const dir = scratch("message-quote");
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = testStore(join(dir, "app.sqlite"));
  const host = new ConversationHost(home, store, {
    model: "test/mock",
    stopTimeoutMs: 300,
    prepare: async (_argv, env) => ({ argv: [process.execPath, FAKE_PI], env }),
  });
  t.after(async () => {
    await host.drainAll(1000);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  host.create("c1", "assistant", dir, "Helper", TEST_USER);
  const quote = { text: "First line\n\nSecond line", seq: 1 };

  await host.command("k-1", "c1", { type: "prompt", message: "what is this?", quote });
  await until(() => store.entries("c1").some((e) => e.commandKey === "k-1") && !host.isRunning("c1"), "the turn to settle");
  const row = store.entries("c1").find((e) => e.commandKey === "k-1")!;
  const stored = JSON.stringify(row.entry);
  assert.ok(stored.includes(JSON.stringify("> First line\n>\n> Second line\n\nwhat is this?").slice(1, -1)), stored);
  const [projected] = projectEntries(home, store, "c1", [row]);
  assert.ok(projected?.kind === "user");
  assert.equal(projected.text, "what is this?");
  assert.deepEqual(projected.quote, quote);

  await host.command("k-hold", "c1", { type: "prompt", message: "hold" });
  await until(() => host.isRunning("c1"), "the held run");
  await host.command("k-2", "c1", { type: "follow_up", message: "and then?", quote });
  const queued = () => {
    const snap = host.snapshot("c1");
    return snap.t === "snapshot" ? (snap.draft.dock?.queue ?? []) : [];
  };
  await until(() => queued().length === 1, "the message to queue");
  assert.equal(queued()[0]!.text, "and then?");
  assert.deepEqual(queued()[0]!.quote, quote);

  await host.updateQueue("c1", { action: "edit", itemId: queued()[0]!.id, text: "and after that?" });
  assert.equal(queued()[0]!.text, "and after that?");
  assert.deepEqual(queued()[0]!.quote, quote);
  const recovered = recoverQueuedItem(home, store, "c1", "<!--gooko:cmd k-2-->\nwhatever Pi holds", "follow_up");
  assert.equal(recovered?.text, "and after that?");
  assert.deepEqual(recovered?.quote, quote);
  await host.command("k-stop", "c1", { type: "abort" });
});
