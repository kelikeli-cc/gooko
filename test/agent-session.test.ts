// A conversation of an agent at its awkward moments (src/agent/session.ts): what the person or an extension sent is in
// the conversation or back with whoever sent it, whatever happens meanwhile.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { StatementSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { crc32, deflateSync } from "node:zlib";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { readRetryAfter } from "../src/agent/requests.ts";
import type { SentEntry } from "../src/agent/transcript.ts";
import { agentLab, until } from "./fixtures/agent-lab.ts";

const COMPACTS = { compaction: { enabled: true, reserveTokens: 16_000, keepRecentTokens: 60 } };
/** A request so long that the next one needs a compaction first. */
const FULL = 90_000;
const bash = (command: string) => ({ id: command, name: "bash", arguments: { command } });

const RETRIES = (baseDelayMs: number) => ({ retry: { enabled: true, maxRetries: 2, baseDelayMs } });
const BUSY = { error: "529 overloaded" };

/** A picture that takes a moment to be made smaller. */
function largePicture(width = 3000, height = 2000) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const pixels = deflateSync(Buffer.alloc((width * 3 + 1) * height), { level: 1 });
  const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", pixels), chunk("IEND", Buffer.alloc(0))]);
  return { type: "image" as const, data: png.toString("base64"), mimeType: "image/png" };
}

test("a message stopped while it is prepared stays in the conversation", async () => {
  const lab = await agentLab({ replies: [], extension: (pi) => pi.on("before_agent_start", () => sleep(100)) });
  const sent = lab.send("hello");
  await sleep(20);
  await lab.session.abort();
  await sent.over;
  assert.equal(await sent.became, "started");
  assert.deepEqual(lab.said(), ["user: hello", "assistant: Request was aborted"]);
});

test("each message is stored with the id it was sent under, so two with the same words are told apart", async () => {
  const lab = await agentLab({ replies: [{ calls: [bash("sleep 0.2")] }] });
  const ids = (one: typeof lab) =>
    one.session.transcript
      .getEntries()
      .flatMap((entry: SentEntry | SessionEntry) => (entry.type === "message" && entry.message.role === "user" ? [(entry as SentEntry).sentAs] : []));
  const { over } = lab.send("go", { queue: { id: "k1", mode: "followUp" } });
  await until(() => lab.said().includes("assistant: [toolCall]"));
  await lab.send("ok", { queue: { id: "k2", mode: "steer" } }).became;
  await lab.send("ok", { queue: { id: "k3", mode: "followUp" } }).became;
  await over;
  assert.deepEqual(ids(lab), ["k1", "k2", "k3"]);
  assert.deepEqual(ids(await agentLab({ replies: [], after: lab })), ["k1", "k2", "k3"], "the next agent of the conversation says the same");
});

test("a queued message the model was about to get stays in the conversation when the run is stopped", async () => {
  const lab = await agentLab({ replies: [{ calls: [bash("sleep 0.2")] }] });
  const { over } = lab.send("go");
  await until(() => lab.said().includes("assistant: [toolCall]"));
  const look = lab.send("look", { images: [largePicture()], queue: { id: "look", mode: "steer" } });
  assert.equal(await look.became, "queued");
  // Taken from the queue, and its picture is being made to fit.
  await until(() => lab.session.pendingCount === 0);
  assert.deepEqual(await lab.session.clearQueue(), []);
  await lab.session.abort();
  await over;
  const said = lab.said();
  assert.equal(said.filter((line) => line.startsWith("user: look")).length, 1, said.join("\n"));
  assert.equal(said.at(-1), "assistant: Request was aborted");
});

test("a queued message is answered when an extension stops the run during the compaction before it", async () => {
  let ctx: ExtensionContext | undefined;
  const lab = await agentLab({
    settings: COMPACTS,
    replies: [{ text: "one ".repeat(300) }, { calls: [bash("sleep 0.2")], tokens: FULL }, { hangs: true }],
    extension: (pi) =>
      pi.on("agent_start", (_event, given) => {
        ctx = given;
      }),
  });
  await lab.send("first").over;
  const { over } = lab.send("second");
  await until(() => lab.said().includes("assistant: [toolCall]"));
  await lab.send("steer", { queue: { id: "steer", mode: "steer" } }).became;
  await until(() => lab.session.isCompacting);
  ctx!.abort();
  await over;
  assert.deepEqual(lab.said().slice(-2), ["user: steer", "assistant: ok"]);
  assert.deepEqual(await lab.session.clearQueue(), []);
});

test("a Stop after an extension ended the run keeps what waited from being answered", async () => {
  let ctx: ExtensionContext | undefined;
  const lab = await agentLab({
    replies: [{ hangs: true }],
    extension: (pi) =>
      pi.on("agent_start", (_event, given) => {
        ctx = given;
      }),
  });
  const { over } = lab.send("first");
  await until(() => lab.requests.length === 1);
  await lab.send("second").became;
  ctx!.abort();
  await Promise.all([lab.session.stop(), over]);
  assert.ok(!lab.said().includes("user: second"));
  assert.deepEqual(await lab.session.clearQueue(), [{ id: "second", mode: "followUp" }]);
});

test("a Stop while an extension still looks at the message ends it before it begins", async () => {
  const lab = await agentLab({
    replies: [],
    extension: (pi) =>
      pi.on("input", async () => {
        await sleep(100);
        return undefined;
      }),
  });
  const sent = lab.send("first");
  await sleep(20);
  await lab.session.stop();
  assert.equal(await sent.became, "stopped");
  await sent.over;
  assert.deepEqual(lab.said(), []);
  assert.equal(await lab.send("second").became, "started");
});

test("a message an extension queued stays when the person changes theirs", async () => {
  let api: ExtensionAPI | undefined;
  const lab = await agentLab({
    replies: [{ calls: [bash("sleep 0.2")] }],
    extension: (pi) => {
      api = pi;
    },
  });
  const { over } = lab.send("first");
  await until(() => lab.said().includes("assistant: [toolCall]"));
  api!.sendUserMessage("from the extension", { deliverAs: "followUp" });
  await lab.send("mine").became;
  assert.deepEqual((await lab.session.arrangeQueue([{ id: "mine", mode: "steer" }])).withdrawn, []);
  await over;
  assert.deepEqual(
    lab.said().filter((line) => line.startsWith("user")),
    ["user: first", "user: mine", "user: from the extension"],
  );
});

test("an extension's own system prompt is the one the model gets, for that run", async () => {
  let theirs: string | undefined = "Only say yes.";
  const lab = await agentLab({ replies: [], extension: (pi) => pi.on("before_agent_start", () => (theirs ? { systemPrompt: theirs } : undefined)) });
  await lab.send("first").over;
  theirs = undefined;
  await lab.send("second").over;
  const [forced, usual] = lab.requests.map((messages) => messages.filter(({ role }) => role === "system"));
  assert.deepEqual(
    forced!.map((message) => message.content),
    ["Only say yes."],
  );
  assert.ok(!usual!.some((message) => message.content === "Only say yes."));
});

test("a message that comes while the extensions hear of the end of a run is answered in it", async () => {
  const lab = await agentLab({ replies: [{ text: "one" }, { text: "two" }], extension: (pi) => pi.on("agent_end", () => sleep(100)) });
  const { over } = lab.send("first");
  await until(() => lab.events.some(({ type }) => type === "agent_end"));
  assert.equal(await lab.send("second").became, "queued");
  await over;
  assert.deepEqual(lab.said(), ["user: first", "assistant: one", "user: second", "assistant: two"]);
  assert.equal(lab.session.pendingCount, 0);
});

test("a store that cannot be written any more is reported, not talked past", async (t) => {
  const lab = await agentLab({ replies: [] });
  await lab.send("first").over;
  t.mock.method(StatementSync.prototype, "run", () => {
    throw new Error("database or disk is full");
  });
  await lab.send("while the disk is full").over.catch(() => undefined);
  await until(() => lab.broken.length > 0);
});

test("a /compact sent while the agent works is done between two of its steps, and the model reads nothing of it", async () => {
  const lab = await agentLab({
    settings: COMPACTS,
    replies: [{ text: "one ".repeat(300) }, { calls: [bash("sleep 0.2")] }, { text: "summary" }, { text: "done" }],
  });
  await lab.send("first").over;
  const { over } = lab.send("second");
  await until(() => lab.said().includes("assistant: [toolCall]"));
  const sent = lab.send("/compact the numbers", { queue: { id: "c", mode: "steer" } });
  assert.equal(await sent.became, "queued");
  await over;
  assert.equal(lab.requests.length, 4);
  assert.match(JSON.stringify(lab.requests[2]), /the numbers/, "what to keep in view goes with the request for a summary");
  assert.ok(!JSON.stringify(lab.requests[3]).includes("the numbers"));
  assert.equal(lab.said().at(-1), "assistant: done", "the work goes on");
  assert.equal(lab.events.filter((event) => event.type === "compaction_end" && event.result).length, 1);
});

test("a /compact that waits is given back on Stop, as a message is", async () => {
  const lab = await agentLab({ settings: COMPACTS, replies: [{ text: "one ".repeat(300) }, { hangs: true }] });
  await lab.send("first").over;
  const { over } = lab.send("second");
  await until(() => lab.requests.length === 2);
  await lab.send("/compact").became;
  await Promise.all([lab.session.stop(), over]);
  assert.deepEqual(await lab.session.clearQueue(), [{ id: "/compact", mode: "followUp" }]);
  assert.ok(!lab.events.some((event) => event.type === "compaction_start"));
});

test("a compaction an extension asks for in vain harms nothing", async () => {
  const lab = await agentLab({ replies: [], extension: (pi) => pi.on("agent_settled", (_event, ctx) => ctx.compact()) });
  // An unhandled rejection would fail this test.
  await lab.send("short").over;
  await until(() => lab.events.some(({ type }) => type === "compaction_end"));
  await sleep(10);
});

test("of two compactions asked for at once the later one is done, and a Stop reaches it", async () => {
  const told: string[] = [];
  const lab = await agentLab({
    settings: COMPACTS,
    replies: [{ text: "one ".repeat(300) }, { text: "two ".repeat(300) }, { hangs: true }, { hangs: true }],
    extension: (pi) =>
      pi.on("agent_settled", (_event, ctx) => {
        if (lab.requests.length !== 2) return;
        for (const name of ["first", "second"]) ctx.compact({ onComplete: () => told.push(`${name} done`), onError: () => told.push(`${name} ended`) });
      }),
  });
  const compactions = () => lab.events.flatMap(({ type }) => (type.startsWith("compaction_") ? [type] : []));
  await lab.send("first ".repeat(100)).over;
  await lab.send("second ".repeat(100)).over;
  await until(() => compactions().length === 3);
  assert.deepEqual(compactions(), ["compaction_start", "compaction_end", "compaction_start"]);
  assert.ok(lab.session.isCompacting);
  await lab.session.stop();
  await until(() => told.length === 2);
  assert.deepEqual(told, ["first ended", "second ended"]);
  assert.equal(compactions().at(-1), "compaction_end");
  assert.ok(!lab.session.isCompacting);
});

test("a run that is due a compaction waits for the one its person asked for, and makes no second one", async () => {
  let api: ExtensionAPI | undefined;
  const written = Promise.withResolvers<{ text: string }>();
  const lab = await agentLab({
    settings: COMPACTS,
    replies: [
      { text: "one ".repeat(300) },
      { text: "two ".repeat(300), tokens: FULL },
      BUSY,
      written.promise,
      { text: "and of the cut turn" },
      { text: "third" },
    ],
    extension: (pi) => {
      api = pi;
    },
  });
  await lab.send("first ".repeat(100)).over;
  await lab.send("second ".repeat(100)).over;
  // The one that was due after that answer failed, so the next run is due one.
  const before = lab.events.length;
  const asked = lab.session.compact("only the numbers");
  await until(() => lab.session.isCompacting);
  api!.sendMessage({ customType: "news", content: "news", display: true }, { triggerTurn: true });
  await sleep(20);
  written.resolve({ text: "summary" });
  assert.match((await asked).summary, /summary/);
  await until(() => lab.said().includes("assistant: third"));
  assert.equal(lab.events.slice(before).filter(({ type }) => type === "compaction_start").length, 1);
});

test("a Stop during a compaction between two requests begins no other one", async () => {
  const lab = await agentLab({ settings: COMPACTS, replies: [{ text: "one ".repeat(300), tokens: FULL }, { hangs: true }, { hangs: true }] });
  lab.send("first ".repeat(100));
  assert.equal(await lab.send("second").became, "queued");
  await until(() => lab.session.isCompacting);
  await lab.session.clearQueue();
  lab.session.stop();
  await until(() => !lab.session.isStreaming);
  assert.equal(lab.events.filter(({ type }) => type === "compaction_start").length, 1);
});

test("a Stop also stops a compaction asked for during a turn whose tool is slow to let go", async () => {
  const letGo = Promise.withResolvers<void>();
  const lab = await agentLab({
    settings: COMPACTS,
    replies: [{ text: "one ".repeat(300) }, { calls: [{ id: "slow", name: "slow", arguments: {} }] }, { text: "summary" }],
    extension: (pi) =>
      pi.registerTool({
        ...{ name: "slow", label: "slow", description: "slow", parameters: { type: "object", properties: {} } as never },
        execute: async () => {
          await letGo.promise;
          return { content: [{ type: "text", text: "done" }], details: undefined };
        },
      }),
  });
  await lab.send("first ".repeat(100)).over;
  const { over } = lab.send("second");
  await until(() => lab.events.some(({ type }) => type === "tool_execution_start"));
  const asked = lab.session.compact().then(
    () => "compacted",
    (error) => String(error),
  );
  const stopped = lab.session.stop();
  letGo.resolve();
  await Promise.all([over, stopped]);
  assert.match(await asked, /cancelled/);
  assert.ok(!lab.events.some(({ type }) => type === "compaction_start"));
});

test("a cut-off answer whose recovery was stopped leaves no result without its call", async () => {
  const lab = await agentLab({
    settings: COMPACTS,
    replies: [{ text: "one ".repeat(300) }, { stop: "length", calls: [bash("ls")], tokens: FULL }, { hangs: true }, { text: "summary" }],
  });
  await lab.send("first ".repeat(100)).over;
  const { over } = lab.send("write the file");
  await until(() => lab.session.isCompacting);
  await lab.session.abort();
  await over;
  await lab.send("go on").over;
  const last = lab.requests.at(-1)!;
  const calls = last.flatMap((message) => (message.role === "assistant" ? message.content.flatMap((part) => (part.type === "toolCall" ? [part.id] : [])) : []));
  const results = last.flatMap((message) => (message.role === "toolResult" ? [message.toolCallId] : []));
  assert.deepEqual(results, calls);
});

test("an answer that failed is asked for again once the extensions are done with the failure", async () => {
  const heard: string[] = [];
  const lab = await agentLab({
    settings: RETRIES(1),
    replies: [BUSY, { text: "at last" }],
    extension: (pi) => {
      // Longer than the wait before the next try.
      pi.on("turn_end", async ({ outcome }) => {
        await sleep(50);
        heard.push(`turn ${outcome}`);
        return { entries: outcome === "error" ? [{ type: "custom_message", customType: "note", content: "said of the failure", display: false }] : [] };
      });
      pi.on("agent_start", () => void heard.push("start"));
      pi.on("agent_end", () => void heard.push("end"));
    },
  });
  await lab.send("hello").over;
  assert.deepEqual(heard, ["start", "turn error", "end", "start", "turn completed", "end"]);
  assert.match(JSON.stringify(lab.requests[1]), /said of the failure/, "what an extension adds goes with the next try");
  assert.ok(!lab.requests[1]!.some(({ role }) => role === "assistant"), "the model does not read its failed answer");
});

test("an agent that died while it waited to ask again does not ask when it is started", async () => {
  const lab = await agentLab({ settings: RETRIES(200), replies: [BUSY] });
  const { over } = lab.send("hello");
  await until(() => lab.events.some(({ type }) => type === "auto_retry_start"));
  await sleep(20);
  const next = await agentLab({ settings: RETRIES(1), replies: [], after: lab });
  await over;
  await sleep(300);
  assert.equal(next.requests.length, 0, "nobody is there who would see the answer");
  await next.send("still there?").over;
  assert.deepEqual(next.said(), ["user: hello", "assistant: 529 overloaded", "user: still there?", "assistant: ok"]);
});

test("a Stop during the wait before the next try ends it, and leaves nothing of it for the next message", async () => {
  const lab = await agentLab({ settings: RETRIES(60_000), replies: [BUSY] });
  const { over } = lab.send("hello");
  await until(() => lab.events.some(({ type }) => type === "auto_retry_start"));
  await Promise.all([lab.session.stop(), over]);
  assert.equal(lab.requests.length, 1);
  assert.deepEqual(lab.events.at(-1), { type: "agent_settled", aborted: true });
  lab.events.length = 0;
  await lab.send("and now?").over;
  assert.deepEqual(lab.said(), ["user: hello", "assistant: 529 overloaded", "user: and now?", "assistant: ok"]);
  assert.equal(lab.events.filter(({ type }) => type === "agent_start").length, 1);
});

test("a turn whose model is gone ends with a reason", async () => {
  const lab = await agentLab({ replies: [] });
  lab.services.modelRuntime.unregisterProvider("acme");
  await lab.send("hello").over;
  assert.match(lab.said().at(-1)!, /^assistant: .+/);
});

test("each message sent while a run settles gets its own answer", async (t) => {
  const lab = await agentLab({ replies: [], extension: (pi) => pi.on("agent_settled", () => sleep(50)) });
  const first = lab.send("first");
  await until(() => lab.events.some(({ type }) => type === "agent_end"));
  await sleep(10);
  const { modelRuntime } = lab.services;
  // Signed out for the second alone.
  t.mock.method(modelRuntime, "hasConfiguredAuth", () => false, { times: 1 });
  t.mock.method(modelRuntime, "checkAuth", async () => undefined, { times: 1 });
  const [second, third] = [lab.send("second"), lab.send("third")];
  await assert.rejects(second.became, /API key/);
  assert.equal(await third.became, "started");
  await Promise.all([first.over, third.over]);
  assert.deepEqual(lab.said(), ["user: first", "assistant: ok", "user: third", "assistant: ok"]);
});

test("an agent goes on with the turn the last one was killed in: what it ran is not run again, and the model is told", async () => {
  const first = await agentLab({ replies: [{ calls: [bash("echo ran >> count; sleep 30")] }] });
  const { over } = first.send("run it");
  const count = join(dirname(first.file), "work", "count");
  await until(() => existsSync(count));
  const next = await agentLab({ replies: [{ text: "It had run." }], after: first });
  await first.session.abort();
  await over;
  const goesOn: boolean[] = [];
  await next.session.goOn(1, (answer) => goesOn.push(answer));
  assert.deepEqual(goesOn, [true]);
  assert.equal(next.requests.length, 1);
  assert.equal(readFileSync(count, "utf8"), "ran\n");
  assert.equal(existsSync(join(dirname(next.file), "work", "count")), false, "nor by the next one");
  const asked = next.requests[0]!;
  assert.equal(asked.filter((message) => message.role === "toolResult" && message.isError).length, 1, "a call without a result would show as running");
  assert.match(JSON.stringify(asked.at(-1)), /did not stop you/);
  assert.equal(next.said().at(-1), "assistant: It had run.");
  // One more death after that: there is an answer, and nothing to go on with.
  const last = await agentLab({ replies: [], after: next });
  await last.session.goOn(2, (answer) => goesOn.push(answer));
  assert.deepEqual(goesOn, [true, false]);
  assert.equal(last.requests.length, 0);
});

test("a Stop as an agent takes a turn up ends it", async () => {
  const first = await agentLab({ replies: [{ calls: [bash("touch ran; sleep 30")] }] });
  const { over } = first.send("run it");
  await until(() => existsSync(join(first.cwd, "ran")));
  const next = await agentLab({ replies: [{ text: "Going on." }], after: first });
  await first.session.abort();
  await over;
  const goesOn = next.session.goOn(1, () => undefined);
  await next.session.stop();
  await goesOn;
  assert.equal(next.requests.length, 0);
});

test("an answer that was being written when the agent was killed is written anew", async () => {
  const first = await agentLab({ replies: [{ hangs: true }] });
  const { over } = first.send("tell me");
  await until(() => first.requests.length === 1);
  const next = await agentLab({ replies: [{ text: "Here." }], after: first });
  await first.session.abort();
  await over;
  await next.session.goOn(1, () => undefined);
  assert.equal(next.requests.length, 1);
  assert.equal(next.said().filter((line) => line === "user: tell me").length, 1);
  assert.equal(next.said().at(-1), "assistant: Here.");
});

test("a turn cut off because its agent is asked to end is not called over, so the next one goes on with it", async () => {
  const lab = await agentLab({ replies: [{ hangs: true }] });
  const { over } = lab.send("tell me");
  await until(() => lab.requests.length === 1);
  await lab.session.close();
  await over;
  assert.ok(!lab.events.some(({ type }) => type === "agent_settled"));
  const next = await agentLab({ replies: [{ text: "Here." }], after: lab });
  await next.session.goOn(1, () => undefined);
  assert.equal(next.said().at(-1), "assistant: Here.");
});

test("the wait a provider asks for is read in each way providers write it", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  assert.equal(readRetryAfter({ "retry-after": "2.5" }, now), 2_500);
  assert.equal(readRetryAfter({ "retry-after": "Thu, 01 Jan 2026 00:00:30 GMT" }, now), 30_000);
  assert.equal(readRetryAfter({ "retry-after": "60", "retry-after-ms": "300" }, now), 300);
  // A date gone by asks for no wait, and nonsense is no wait either: NaN would be no delay at all.
  assert.equal(readRetryAfter({ "retry-after": "Wed, 31 Dec 2025 23:59:00 GMT" }, now), 0);
  assert.equal(readRetryAfter({ "retry-after": "soon" }, now), undefined);
});
