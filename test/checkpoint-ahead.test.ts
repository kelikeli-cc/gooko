// A long-term conversation goes on while its checkpoint is written (extensions/checkpoint-ahead.ts): its person is
// answered meanwhile, nothing said is lost when the checkpoint comes in, and nothing they are asked is ended by it.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { CHECKPOINT_LIMIT_MS } from "../extensions/checkpoint-ahead.ts";
import { connectHost } from "../extensions/host.ts";
import { setupLongTermMemory } from "../extensions/long-term-memory.ts";
import { agentLab, askTool, type Reply, until, waits } from "./fixtures/agent-lab.ts";

/** Past the size a conversation is compacted at with the lab's model. */
const FULL = 75_000;
const CHECKPOINT = "## Open\n- the report is due\n\n## Unanswered\n(none)\n\n## Settled\n(none)\n\n## Standing\n(none)\n\n## Reference\n(none)";

/** `replies`: to the conversation. Each checkpoint asked for waits in `checkpoints` until the test writes it. */
async function longTerm(replies: (Reply | Promise<Reply>)[], extension: (pi: ExtensionAPI) => void = () => {}, after?: { readonly file: string }) {
  connectHost({ ask: async () => undefined, log: () => {} });
  const checkpoints: { readonly asked: string; readonly write: (reply: Reply) => void }[] = [];
  const lab = await agentLab({
    ...(after ? { after } : {}),
    settings: { compaction: { enabled: true, reserveTokens: 16_000, keepRecentTokens: 4 } },
    replies: (messages, stop) => {
      const asked = JSON.stringify(messages);
      if (!asked.includes("Write the checkpoint")) return replies.shift() ?? { text: "ok" };
      return new Promise<Reply>((write) => {
        checkpoints.push({ asked, write });
        stop?.addEventListener("abort", () => write({ error: "stopped" }));
      });
    },
    extension: (pi) => {
      setupLongTermMemory(
        pi,
        async () => undefined as never,
        (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }], details: value }),
      );
      extension(pi);
    },
  });
  const entries = (type: string) => lab.session.transcript.getEntries().filter((entry) => entry.type === type);
  const compactions = () => entries("compaction").map((entry) => (entry.type === "compaction" ? entry.summary : ""));
  const dropped = () => entries("usage").map((entry) => (entry.type === "usage" ? entry.note : undefined));
  const lastRequest = () => JSON.stringify(lab.requests.at(-1));
  return { ...lab, checkpoints, compactions, dropped, lastRequest };
}

test("a message sent while the checkpoint is written is answered first, and stays word for word after it", async () => {
  const lab = await longTerm([{ text: "noted" }, { text: "long answer", tokens: FULL }, { text: "yes, here", tokens: FULL }]);
  await lab.send("the report is due on Friday").over;
  await lab.send("go on").over;
  await until(() => lab.checkpoints.length === 1);
  await lab.send("are you there?").over;
  assert.ok(lab.said().includes("assistant: yes, here"));
  assert.deepEqual(lab.compactions(), []);

  lab.checkpoints[0]!.write({ text: CHECKPOINT });
  await until(() => lab.compactions().length === 1);
  await lab.send("what is open?").over;
  assert.match(lab.lastRequest(), /the report is due\\n/);
  assert.match(lab.lastRequest(), /are you there\?.*yes, here/);
  assert.doesNotMatch(lab.lastRequest(), /due on Friday/);
  assert.equal(lab.checkpoints.length, 1, "it was written once");
});

test("a checkpoint written during a turn comes in when the turn is over", async () => {
  const lab = await longTerm([
    { text: "noted" },
    { text: "long answer", tokens: FULL },
    { calls: [{ id: "c1", name: "bash", arguments: { command: "sleep 0.3" } }], tokens: FULL },
    { text: "done", tokens: FULL },
  ]);
  await lab.send("the report is due on Friday").over;
  await lab.send("go on").over;
  await until(() => lab.checkpoints.length === 1);
  const { over } = lab.send("run it");
  await until(() => lab.said().includes("assistant: [toolCall]"));
  lab.checkpoints[0]!.write({ text: CHECKPOINT });
  await over;
  assert.ok(lab.said().includes("assistant: done"), "the turn was not cut short");
  await until(() => lab.compactions().length === 1);
});

test("a question its person has not answered yet is not ended by a checkpoint that comes in", async () => {
  const lab = await longTerm(
    [{ text: "noted" }, { text: "long answer", tokens: FULL }, { calls: [{ id: "q1", name: "ask_user", arguments: {} }], tokens: FULL }],
    askTool(async () => waits("no answer yet")),
  );
  await lab.send("the report is due on Friday").over;
  await lab.send("go on").over;
  await until(() => lab.checkpoints.length === 1);
  void lab.send("ask me").over;
  await until(() => lab.session.restsOn === "q1");
  lab.checkpoints[0]!.write({ text: CHECKPOINT });
  await new Promise((next) => setTimeout(next, 50));
  assert.equal(lab.session.restsOn, "q1");
  assert.deepEqual(lab.compactions(), []);
});

test("nor by the idle tidy of an agent started since", async () => {
  const asks = askTool(async () => waits("no answer yet"));
  const before = await longTerm([{ text: "noted" }, { calls: [{ id: "q1", name: "ask_user", arguments: {} }], tokens: FULL }], asks);
  await before.send("the report is due on Friday").over;
  void before.send("ask me").over;
  await until(() => before.session.restsOn === "q1");
  const lab = await longTerm([], asks, before);
  assert.equal(lab.session.restsOn, "q1");
  await lab.send("/gooko-tidy").over;
  await until(() => lab.checkpoints.length === 1);
  lab.checkpoints[0]!.write({ text: CHECKPOINT });
  await new Promise((next) => setTimeout(next, 50));
  assert.equal(lab.session.restsOn, "q1");
});

test("what waits is answered when an extension ends the turn a checkpoint waited for", async () => {
  const leak = Promise.withResolvers<Reply>();
  const replies: (Reply | Promise<Reply>)[] = [{ text: "noted" }, { text: "long answer", tokens: FULL }, leak.promise, { text: "answered" }];
  const lab = await longTerm(replies, (pi) =>
    pi.on("message_end", ({ message }, ctx) => {
      if (JSON.stringify(message).includes("leaked call")) ctx.abort();
    }),
  );
  await lab.send("the report is due on Friday").over;
  await lab.send("go on").over;
  await until(() => lab.checkpoints.length === 1);
  void lab.send("run it").over;
  assert.equal(await lab.send("and this?").became, "queued");
  lab.checkpoints[0]!.write({ text: CHECKPOINT });
  leak.resolve({ text: "leaked call", tokens: FULL });
  await until(() => lab.said().includes("assistant: answered") && lab.compactions().length === 1);
});

test("a message on its way in when the checkpoint comes in is sent again after it, not answered beside it", async () => {
  const lab = await longTerm([{ text: "noted" }, { text: "long answer", tokens: FULL }], (pi) => {
    pi.on("input", async ({ text }) => {
      if (text !== "are you there?") return;
      lab.checkpoints[0]!.write({ text: CHECKPOINT });
      await until(() => lab.session.isCompacting);
    });
    // The compaction takes a while.
    pi.on("session_compact", () => new Promise((next) => setTimeout(next, 50)));
  });
  await lab.send("the report is due on Friday").over;
  await lab.send("go on").over;
  await until(() => lab.checkpoints.length === 1);
  assert.equal(await lab.send("are you there?").became, "compacting");
  await until(() => lab.compactions().length === 1 && !lab.session.isCompacting);
});

test("a checkpoint that failed still leaves the conversation compacted, and what it cost is counted", async () => {
  const lab = await longTerm([{ text: "noted" }, { text: "long answer", tokens: FULL }, { text: "Pi's own summary" }]);
  await lab.send("the report is due on Friday").over;
  await lab.send("go on").over;
  await until(() => lab.checkpoints.length === 1);
  lab.checkpoints[0]!.write({ text: "I cannot help with that." });
  await until(() => lab.compactions().length === 1);
  assert.match(lab.compactions()[0]!, /Pi's own summary/);
  assert.deepEqual(lab.dropped(), ["fallback"]);
});

test("a checkpoint whose provider hangs is given up without a wait, and the next turn begins another", async (t) => {
  const { setTimeout: wait } = globalThis;
  t.mock.method(globalThis, "setTimeout", (run: () => void, ms?: number) => wait(run, ms === CHECKPOINT_LIMIT_MS ? 50 : ms));
  const lab = await longTerm([{ text: "noted" }, { text: "long answer", tokens: FULL }, { text: "yes, here", tokens: FULL }]);
  await lab.send("the report is due on Friday").over;
  await lab.send("go on").over;
  await until(() => lab.checkpoints.length === 1);
  await until(() => lab.dropped().includes("stopped"));
  assert.equal(lab.session.isCompacting, false);
  assert.deepEqual(lab.compactions(), []);

  await lab.send("are you there?").over;
  assert.ok(lab.said().includes("assistant: yes, here"));
  await until(() => lab.checkpoints.length === 2);
  lab.checkpoints[1]!.write({ text: CHECKPOINT });
  await until(() => lab.compactions().length === 1);
});

test("a turn an extension begins waits for the compaction under way", async () => {
  const summary = Promise.withResolvers<Reply>();
  let wake = () => {};
  const lab = await longTerm([{ text: "noted" }, { text: "long answer", tokens: FULL }, summary.promise, { text: "woken" }], (pi) => {
    wake = () => pi.sendMessage({ customType: "wake", content: "a task is done", display: false }, { triggerTurn: true });
  });
  await lab.send("the report is due on Friday").over;
  await lab.send("go on").over;
  await until(() => lab.checkpoints.length === 1);
  const before = lab.requests.length;
  lab.checkpoints[0]!.write({ text: "I cannot help with that." });
  await until(() => lab.requests.length === before + 1);
  wake();
  await new Promise((next) => setTimeout(next, 50));
  assert.equal(lab.requests.length, before + 1);
  summary.resolve({ text: "Pi's own summary" });
  await until(() => lab.said().includes("assistant: woken"));
  assert.match(lab.lastRequest(), /Pi's own summary.*a task is done/);
});

test("a checkpoint that failed during a turn its person stopped begins no compaction", async () => {
  const lab = await longTerm([
    { text: "noted" },
    { text: "long answer", tokens: FULL },
    { calls: [{ id: "c1", name: "bash", arguments: { command: "sleep 5" } }], tokens: FULL },
    { text: "sure", tokens: FULL },
  ]);
  await lab.send("the report is due on Friday").over;
  await lab.send("go on").over;
  await until(() => lab.checkpoints.length === 1);
  const { over } = lab.send("run it");
  await until(() => lab.said().includes("assistant: [toolCall]"));
  lab.checkpoints[0]!.write({ text: "I cannot help with that." });
  await until(() => lab.dropped().length === 1);
  await lab.session.stop();
  await over;
  assert.equal(await lab.send("do that instead").became, "started");
  await until(() => lab.checkpoints.length === 2);
  assert.deepEqual(lab.compactions(), []);
});

test("after an overflow the checkpoint is one that keeps as little as it can", async () => {
  const lab = await longTerm([
    { text: "noted" },
    { text: "long answer", tokens: FULL },
    { error: "prompt is too long: 120000 tokens > 100000 maximum" },
    { text: "it fits now" },
  ]);
  await lab.send("the report is due on Friday").over;
  await lab.send("go on").over;
  await until(() => lab.checkpoints.length === 1);
  void lab.send("a very long message, all of it to be read").over;
  await until(() => lab.checkpoints.length === 2);
  lab.checkpoints[1]!.write({ text: CHECKPOINT });
  await until(() => lab.said().includes("assistant: it fits now"));
  assert.doesNotMatch(lab.lastRequest(), /long answer/);
});

test("a /compact with something to keep in view gets a checkpoint of its own", async () => {
  const lab = await longTerm([{ text: "noted" }, { text: "long answer", tokens: FULL }]);
  await lab.send("the report is due on Friday").over;
  await lab.send("go on").over;
  await until(() => lab.checkpoints.length === 1);
  void lab.send("/compact the dentist").over;
  await until(() => lab.checkpoints.length === 2);
  assert.match(lab.checkpoints[1]!.asked, /keep in view: the dentist/);
  lab.checkpoints[1]!.write({ text: CHECKPOINT });
  await until(() => lab.compactions().length === 1 && lab.dropped().length === 1);
});

test("a /compact waits for the one being written, and a Stop then ends only the waiting", async () => {
  const lab = await longTerm([{ text: "noted" }, { text: "long answer", tokens: FULL }]);
  await lab.send("the report is due on Friday").over;
  await lab.send("go on").over;
  await until(() => lab.checkpoints.length === 1);
  const { over } = lab.send("/compact");
  await until(() => lab.session.isCompacting);
  await lab.session.stop();
  await over;
  assert.deepEqual(lab.compactions(), []);
  lab.checkpoints[0]!.write({ text: CHECKPOINT });
  await until(() => lab.compactions().length === 1);
  assert.equal(lab.checkpoints.length, 1);
});

test("a turn its person stopped is not followed by a checkpoint", async () => {
  const lab = await longTerm([{ text: "noted" }, { calls: [{ id: "c1", name: "bash", arguments: { command: "sleep 5" } }], tokens: FULL }]);
  await lab.send("the report is due on Friday").over;
  const { over } = lab.send("go on");
  await until(() => lab.said().includes("assistant: [toolCall]"));
  await lab.session.stop();
  await over;
  await new Promise((next) => setTimeout(next, 50));
  assert.equal(lab.checkpoints.length, 0);
});
