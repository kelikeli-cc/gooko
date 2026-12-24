// Keeping a prompt cached while a conversation is likely to go on (src/agent/cache-warmer.ts): the last request goes out
// again before its cache expires. What it saves is money and the wait for the first word, so nothing else shows a fault.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { CacheWarmingMode } from "@earendil-works/pi-coding-agent";
import { CacheWarmer, type SentRequest } from "../src/agent/cache-warmer.ts";
import { agentLab, until } from "./fixtures/agent-lab.ts";

const MINUTE = 60_000;
const cost = { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 };
/** Of a size that pays off while idle too. */
const TOKENS = 90_000;
/** Pi leaves ten seconds before a cache expires: this one is refreshed after a fifth of a second. */
const promptCache = { short: 10.2, long: 10.2 };
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const conversation = (cacheWarming: CacheWarmingMode, options: Partial<Parameters<typeof agentLab>[0]> = {}) =>
  agentLab({
    replies: Array.from({ length: 50 }, () => ({ text: "Hello.", tokens: TOKENS })),
    settings: { cacheWarming },
    model: { cost, promptCache },
    ...options,
  });

test("an idle conversation sends its last request again, for one token, until the next message", async () => {
  const lab = await conversation("idle");
  try {
    await lab.send("hi").over;
    await until(() => lab.requests.length >= 3);
    assert.deepEqual(lab.requests[1], lab.requests[0]);
    assert.deepEqual(lab.limits.slice(1, 3), [1, 1]);
    assert.deepEqual(lab.said(), ["user: hi", "assistant: Hello."], "nobody sees it");
    const costs = () => lab.session.transcript.getEntries().filter((entry) => entry.type === "usage" && entry.kind === "cache_warm");
    await until(() => costs().length >= 2);

    await lab.send("go on").over;
    const second = lab.requests.findLastIndex((_request, index) => lab.limits[index] !== 1);
    await until(() => lab.requests.length >= second + 3);
    for (const request of lab.requests.slice(second + 1)) assert.deepEqual(request, lab.requests[second], "the older request is dropped");
  } finally {
    await lab.session.close();
  }
  const sent = lab.requests.length;
  await later(300);
  assert.equal(lab.requests.length, sent, "nor after the conversation is closed");
});

test("nothing is sent again when it is off, when only running turns want it, or when an extension says no", async () => {
  const labs = await Promise.all([
    conversation("off"),
    conversation("streaming"),
    // What a background run's bridge answers.
    conversation("idle", { extension: (pi) => void pi.on("cache_warming_decision", () => ({ action: "stop" })) }),
  ]);
  try {
    await Promise.all(labs.map((lab) => lab.send("hi").over));
    await later(500);
    assert.deepEqual(
      labs.map((lab) => lab.requests.length),
      [1, 1, 1],
    );
  } finally {
    await Promise.all(labs.map((lab) => lab.session.close()));
  }
});

test("a cache is refreshed before its five minutes are over, for half an hour at most", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const sentAt: number[] = [];
    const warmer = new CacheWarmer({
      mode: () => "idle",
      stream: () => {
        sentAt.push(Date.now() / MINUTE);
        return { result: async () => ({ stopReason: "stop" }) as AssistantMessage };
      },
      promptTokens: () => TOKENS,
      decide: async ({ action }) => action,
      warmed: () => undefined,
    });
    const model = { api: "anthropic-messages", cost, promptCache: { short: 300 } } as unknown as SentRequest["model"];
    warmer.sent({ model, context: { messages: [] }, options: { cacheRetention: "short" }, isCurrent: () => true });
    warmer.settled();
    for (let half = 0; half < 120; half += 1) {
      mock.timers.tick(MINUTE / 2);
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.deepEqual(sentAt, [4.5, 9, 13.5, 18, 22.5, 27]);
  } finally {
    mock.timers.reset();
  }
});
