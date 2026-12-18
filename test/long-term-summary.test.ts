// The checkpoint a long-term conversation keeps when it is compacted (extensions/long-term-summary.ts) and how
// Gooko's bridge asks for it (extensions/long-term-memory.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { setupLongTermMemory } from "../extensions/long-term-memory.ts";
import {
  longTermSummary,
  RECALL_LINE,
  SUMMARY_BUDGET,
  type SummaryInput,
  shortenRequest,
  summaryRequest,
  summarySize,
  takeRemembered,
  withoutFileLists,
} from "../extensions/long-term-summary.ts";
import { MEMORY_WORTH } from "../src/shared/memory-notes.ts";
import { scratch } from "./helpers.ts";

const said = (role: "user" | "assistant", text: string) =>
  ({ role, content: [{ type: "text", text }], timestamp: 0 }) as unknown as SummaryInput["messagesToSummarize"][number];
const input = (over: Partial<SummaryInput> = {}): SummaryInput => ({
  messagesToSummarize: [said("user", "book the dentist for Friday"), said("assistant", "Booked for 2026-12-04 10:00.")],
  turnPrefixMessages: [],
  isSplitTurn: false,
  ...over,
});
const checkpoint = (recent: string, remember = "- (none)") =>
  `## Open\n- 2026-12-02 waiting for Bob's quote\n\n## Recent\n${recent}\n\n## Standing\n- replies in English\n\n## Reference\n(none)\n\n## To remember\n${remember}`;

/** A summary as Pi's own compaction leaves it when the cut fell inside a turn: two halves, each with its lines, then the file lists. */
const PI_SUMMARY = [
  "## Goal\nkeep the house running",
  "## To remember\n- 2026-12-01 Bob likes warm colours\n- (none)",
  "---",
  "**Turn Context (split turn):**",
  "## Original Request\nfix the heating",
  "## To remember\n- 2026-12-02 the plumber comes on Fridays\n- 2026-12-01 Bob likes warm colours",
  RECALL_LINE,
  "<read-files>\n/Users/me/a.md\n/Users/me/b.md\n</read-files>",
  "<modified-files>\n/Users/me/c.md\n</modified-files>",
].join("\n\n");

test("the lines to remember come from every section of a summary, and its file lists and those sections come off", () => {
  const { rest, lines } = takeRemembered(PI_SUMMARY);
  assert.deepEqual(lines, ["- 2026-12-01 Bob likes warm colours", "- 2026-12-02 the plumber comes on Fridays"]);
  assert.doesNotMatch(rest, /To remember|warm colours|plumber/);
  // What follows a section is not part of it.
  assert.match(rest, /\*\*Turn Context \(split turn\):\*\*\n\n## Original Request\nfix the heating/);
  assert.match(rest, /<read-files>/);
  const bare = withoutFileLists(PI_SUMMARY);
  assert.doesNotMatch(bare, /read-files|modified-files|\/Users\/me/);
  assert.ok(bare.endsWith(RECALL_LINE));
  assert.deepEqual(takeRemembered("## Open\n(none)"), { rest: "## Open\n(none)", lines: [] });
  // The heading as a model may write it, and "none" in the person's language: neither leaves a section or a note behind.
  for (const heading of ["## To Remember", "### To remember", "## To remember:"]) {
    assert.deepEqual(
      takeRemembered(`## Open\n(none)\n\n${heading}\n- 2026-12-01 a fact\n`),
      { rest: "## Open\n(none)", lines: ["- 2026-12-01 a fact"] },
      heading,
    );
  }
  for (const none of ["- (none)", "- None.", "- （无）", "- 无", "- なし"]) assert.deepEqual(takeRemembered(`## To remember\n${none}`).lines, [], none);
});

test("a size that holds across languages: a CJK character counts twice", () => {
  assert.equal(summarySize("abcdefgh"), 8);
  assert.equal(summarySize("周五发版"), 8);
  assert.equal(summarySize("周五 发版 OK-1"), 10 + 4);
});

test("the request asks for how things stand now, within a budget, from the messages and the checkpoint before", () => {
  const request = summaryRequest(input({ previousSummary: PI_SUMMARY }), { today: "2026-12-03", language: "English" });
  assert.match(request, /^<conversation>\n[\s\S]*book the dentist for Friday[\s\S]*<\/conversation>/);
  // The checkpoint before it comes without what is filed elsewhere or was only ever a list of files.
  const previous = /<previous-checkpoint>\n([\s\S]*?)\n<\/previous-checkpoint>/.exec(request)?.[1] ?? "";
  assert.match(previous, /keep the house running[\s\S]*fix the heating/);
  assert.doesNotMatch(previous, /To remember|warm colours|read-files|\/Users\/me|recall_history/);
  assert.match(request, /Today is 2026-12-03/);
  for (const heading of ["## Open", "## Recent", "## Standing", "## Reference", "## To remember"]) assert.ok(request.includes(`${heading}\n`), heading);
  assert.ok(request.indexOf("## Open") < request.indexOf("## Recent") && request.indexOf("## Reference") < request.indexOf("## To remember"));
  assert.equal(SUMMARY_BUDGET, 16_000);
  assert.match(request, /within about 16,000 characters \(a Chinese, Japanese or Korean character counts as two\)/);
  assert.match(request, /Open is never cut to fit, and whether an open item still matters is not yours to judge/);
  assert.match(request, /whatever has a date still ahead/);
  assert.match(request, /Update the previous checkpoint rather than starting over/);
  assert.ok(request.includes(MEMORY_WORTH));
  assert.match(request, /\[Gooko memory\][^\n]*already in memory\//);
  assert.match(request, /Skip general boundaries already owned by Gooko rules or USER\.md/);
  // No turn is cut, nobody asked for a focus: neither is mentioned.
  assert.doesNotMatch(request, /current-turn|Current turn|asked this checkpoint/);

  // The first checkpoint of a conversation has nothing to update.
  const first = summaryRequest(input(), { today: "2026-12-03" });
  assert.doesNotMatch(first, /previous-checkpoint|Update the previous checkpoint/);

  // A cut inside a turn: its start is given apart and gets a section; a person's `/compact …` is passed on.
  const split = summaryRequest(input({ isSplitTurn: true, turnPrefixMessages: [said("user", "now fix the heating")] }), {
    today: "2026-12-03",
    focus: "the  heating\nquotes",
  });
  assert.match(split, /<current-turn>\n[\s\S]*now fix the heating[\s\S]*<\/current-turn>/);
  assert.ok(split.indexOf("## Reference") < split.indexOf("## Current turn") && split.indexOf("## Current turn") < split.indexOf("## To remember"));
  assert.match(split, /The person asked this checkpoint to keep in view: the heating quotes$/);
  // A turn cut with nothing before it: the turn's start is all there is to write from.
  const turnOnly = summaryRequest(
    { messagesToSummarize: [], turnPrefixMessages: [said("user", "now fix the heating")], isSplitTurn: true },
    { today: "2026-12-03" },
  );
  assert.ok(turnOnly.startsWith("<current-turn>\n"));
  assert.doesNotMatch(turnOnly, /<conversation>|previous-checkpoint/);
});

test("a checkpoint is stored without its lines to remember, which are handed over for memory/", async () => {
  const asked: string[] = [];
  const result = await longTermSummary(input(), { today: "2026-12-03" }, async (prompt) => {
    asked.push(prompt);
    return `Here is the checkpoint.\n\n${checkpoint("- 2026-12-03 dentist booked for 2026-12-04 10:00", "- 2026-12-03 the dentist is Dr. Lee")}`;
  });
  assert.equal(asked.length, 1);
  assert.ok(result.summary.startsWith("## Open\n"), "nothing before the first heading");
  assert.ok(result.summary.endsWith(`## Reference\n(none)\n\n${RECALL_LINE}`));
  assert.doesNotMatch(result.summary, /To remember|Dr\. Lee/);
  assert.deepEqual(result.remember, ["- 2026-12-03 the dentist is Dr. Lee"]);
  assert.equal(result.rewritten, false);
  assert.equal(result.size, summarySize(result.summary.slice(0, -RECALL_LINE.length).trim()));

  // A checkpoint in a code fence comes out of it.
  const fenced = await longTermSummary(input(), { today: "2026-12-03" }, async () => `\`\`\`markdown\n${checkpoint("- 2026-12-03 dentist booked")}\n\`\`\``);
  assert.ok(fenced.summary.endsWith(`## Reference\n(none)\n\n${RECALL_LINE}`), fenced.summary.slice(-120));

  // A reply that is not a checkpoint is no summary at all.
  await assert.rejects(
    longTermSummary(input(), { today: "2026-12-03" }, async () => "I booked it."),
    /checkpoint format/,
  );
});

test("a checkpoint far over the budget is written again once, and the shorter one kept", async () => {
  const long = checkpoint(Array.from({ length: 1500 }, (_, i) => `- 2026-11-${String((i % 28) + 1).padStart(2, "0")} finished chore number ${i}`).join("\n"));
  assert.ok(summarySize(long) > SUMMARY_BUDGET * 1.5);
  const short = checkpoint("- 2026-12-02 chores done");
  const replies = (second: string | Error) => {
    const asked: string[] = [];
    return {
      asked,
      ask: async (prompt: string) => {
        asked.push(prompt);
        if (asked.length === 1) return long;
        if (second instanceof Error) throw second;
        return second;
      },
    };
  };

  const fixed = replies(short);
  const result = await longTermSummary(input(), { today: "2026-12-03" }, fixed.ask);
  assert.equal(fixed.asked.length, 2);
  assert.ok(fixed.asked[1]?.startsWith("<checkpoint>\n## Open\n"));
  assert.doesNotMatch(fixed.asked[1] ?? "", /To remember/);
  assert.match(fixed.asked[1] ?? "", /is about [\d,]+ characters and has to fit in 16,000 characters /);
  assert.equal(shortenRequest("## Open\n(none)").includes("Keep every line of Open and of Current turn"), true);
  assert.match(result.summary, /chores done/);
  assert.equal(result.rewritten, true);
  assert.ok(result.size < 400);

  // A second try that fails, is no checkpoint, or is no shorter: the first one stands, and the compaction goes on.
  for (const second of [new Error("overloaded"), "Sorry, I cannot.", `${long}\n- one more line`]) {
    const kept = await longTermSummary(input(), { today: "2026-12-03" }, replies(second).ask);
    assert.match(kept.summary, /finished chore number 1499/);
    assert.equal(kept.rewritten, false);
  }

  // Up to half again over the budget is taken as it is.
  const near = checkpoint(Array.from({ length: 500 }, (_, i) => `- 2026-12-01 finished chore number ${i}`).join("\n"));
  assert.ok(summarySize(near) > SUMMARY_BUDGET && summarySize(near) < SUMMARY_BUDGET * 1.5);
  const once = replies(short);
  await longTermSummary(input(), { today: "2026-12-03" }, async () => {
    once.asked.push("");
    return near;
  });
  assert.equal(once.asked.length, 1);
});

/** Gooko's long-term hooks on a stand-in for Pi, with the model's replies given. */
function bridge(replies: (() => { stopReason: string; text?: string; errorMessage?: string; fromProvider?: boolean })[]) {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  setupLongTermMemory(
    {
      on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.set(name, handler),
      registerCommand() {},
      registerTool() {},
      sendMessage() {},
    } as unknown as ExtensionAPI,
    async <T>(_ctx: ExtensionContext, method: string) => (method === "client_context" ? ({ replyLanguage: "Korean" } as T) : undefined),
    (value) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], details: value }),
  );
  const requests: { model: unknown; context: { systemPrompt?: string; messages: { content: { text: string }[] }[] }; options: Record<string, unknown> }[] = [];
  const notices: string[] = [];
  const compacted: { customInstructions?: string }[] = [];
  const home = scratch("summary");
  const model = { provider: "acme", id: "m1" };
  const ctx = {
    mode: "rpc",
    cwd: home,
    model,
    modelRegistry: {
      streamSimple: (asked: unknown, context: (typeof requests)[number]["context"], options: Record<string, unknown>) => ({
        result: async () => {
          requests.push({ model: asked, context, options });
          const reply = replies[requests.length - 1]!();
          return {
            stopReason: reply.stopReason,
            errorMessage: reply.errorMessage,
            content: [{ type: "thinking", thinking: "…" }, ...(reply.text === undefined ? [] : [{ type: "text", text: reply.text }])],
            usage: { input: 100, output: 10, cost: { total: 0.5, totalFromProvider: reply.fromProvider ?? true } },
          };
        },
      }),
    },
    ui: { notify: (message: string) => notices.push(message) },
    getContextUsage: () => ({ tokens: 400_000, contextWindow: 1_000_000 }),
    compact: (options: { customInstructions?: string }) => compacted.push(options),
  };
  return { handlers, requests, notices, compacted, home, model, ctx };
}

const compactEvent = (over: Record<string, unknown> = {}) => ({
  preparation: { ...input({ previousSummary: PI_SUMMARY }), firstKeptEntryId: "kept-1", tokensBefore: 401_000, fileOps: { read: new Set(["/Users/me/a.md"]) } },
  reason: "threshold",
  signal: new AbortController().signal,
  ...over,
});

test("every compaction of a long-term conversation gets the checkpoint, asked for through Pi's model runtime", async () => {
  const pi = bridge([() => ({ stopReason: "stop", text: checkpoint("- 2026-12-03 dentist booked", "- 2026-12-03 the dentist is Dr. Lee") })]);
  const event = compactEvent({ customInstructions: "the dentist" });
  const result = (await pi.handlers.get("session_before_compact")!(event, pi.ctx)) as {
    compaction: { summary: string; firstKeptEntryId: string; tokensBefore: number; usage: unknown; details: Record<string, unknown> };
  };
  // The request is the conversation's own model's, sent by Pi (its sign-in, endpoint and proxy), uncached, and stops with the compaction.
  assert.equal(pi.requests.length, 1);
  assert.equal(pi.requests[0]?.model, pi.model);
  assert.equal(pi.requests[0]?.options.signal, event.signal);
  assert.equal(pi.requests[0]?.options.cacheRetention, "none");
  assert.match(String(pi.requests[0]?.options.sessionId), /^[0-9a-f-]{36}$/);
  assert.match(pi.requests[0]?.context.systemPrompt ?? "", /Output only the checkpoint/);
  const prompt = pi.requests[0]?.context.messages[0]?.content[0]?.text ?? "";
  assert.match(prompt, /Write in Korean/);
  assert.match(prompt, /keep in view: the dentist$/);

  assert.equal(result.compaction.firstKeptEntryId, "kept-1");
  assert.equal(result.compaction.tokensBefore, 401_000);
  assert.ok(result.compaction.summary.endsWith(RECALL_LINE));
  assert.doesNotMatch(result.compaction.summary, /To remember|read-files|\/Users\/me/);
  assert.deepEqual(result.compaction.usage, { input: 100, output: 10, cost: { total: 0.5, totalFromProvider: true } });
  // No file lists to carry into the next compaction; the lines to remember ride beside the summary.
  assert.deepEqual(Object.keys(result.compaction.details).sort(), ["remember", "rewritten", "size"]);
  assert.deepEqual(result.compaction.details.remember, ["- 2026-12-03 the dentist is Dr. Lee"]);

  // Once compacted, they are in memory/; a summary of Pi's own is read for them instead.
  const notes = () => readFileSync(join(pi.home, "memory", "conversation-notes.md"), "utf8");
  pi.handlers.get("session_compact")!({ compactionEntry: { summary: result.compaction.summary, details: result.compaction.details } }, pi.ctx);
  assert.match(notes(), /- 2026-12-03 the dentist is Dr\. Lee/);
  pi.handlers.get("session_compact")!({ compactionEntry: { summary: PI_SUMMARY, details: { readFiles: [], modifiedFiles: [] } } }, pi.ctx);
  assert.match(notes(), /Bob likes warm colours[\s\S]*the plumber comes on Fridays/);
  // One of Pi's own written after ours has no such lines: nothing is added.
  const before = notes();
  pi.handlers.get("session_compact")!({ compactionEntry: { summary: "## Goal\nkeep the house running", details: { readFiles: ["/Users/me/a.md"] } } }, pi.ctx);
  assert.equal(notes(), before);

  // Gooko's own compactions (after a run, left alone) ask Pi with no instructions, and so come here too.
  pi.handlers.get("agent_settled")!({}, pi.ctx);
  assert.deepEqual(
    pi.compacted.map((options) => options.customInstructions),
    [undefined],
  );
});

test("the usage of a rewrite is counted, and a summary that fails falls back to Pi's own", async () => {
  const long = checkpoint(Array.from({ length: 1500 }, (_, i) => `- 2026-11-01 finished chore number ${i}`).join("\n"));
  const twice = bridge([
    () => ({ stopReason: "stop", text: long }),
    () => ({ stopReason: "stop", text: checkpoint("- 2026-12-02 chores done"), fromProvider: false }),
  ]);
  const rewritten = (await twice.handlers.get("session_before_compact")!(compactEvent(), twice.ctx)) as {
    compaction: { usage: unknown; details: { rewritten: boolean } };
  };
  assert.equal(twice.requests.length, 2);
  // A cost is the provider's own figure only when both requests' were.
  assert.deepEqual(rewritten.compaction.usage, { input: 200, output: 20, cost: { total: 1, totalFromProvider: false } });
  assert.equal(rewritten.compaction.details.rewritten, true);

  // A request that failed (a dropped connection, an overloaded provider) is sent once more, and both are counted.
  const retried = bridge([
    () => ({ stopReason: "error", errorMessage: "terminated" }),
    () => ({ stopReason: "stop", text: checkpoint("- 2026-12-02 chores done") }),
  ]);
  const second = (await retried.handlers.get("session_before_compact")!(compactEvent(), retried.ctx)) as {
    compaction: { summary: string; usage: { input: number } };
  };
  assert.equal(retried.requests.length, 2);
  assert.equal(retried.requests[1]?.context.messages[0]?.content[0]?.text, retried.requests[0]?.context.messages[0]?.content[0]?.text);
  assert.match(second.compaction.summary, /chores done/);
  assert.equal(second.compaction.usage.input, 200);
  assert.deepEqual(retried.notices, []);

  // Cut off at the output limit, refused, or not a checkpoint: Pi's summary this once, and a note of why.
  const throws = (): never => {
    throw new Error("no sign-in for acme");
  };
  const overloaded = () => ({ stopReason: "error", errorMessage: "529 overloaded" });
  const failures: [(() => { stopReason: string; text?: string; errorMessage?: string })[], RegExp][] = [
    [[() => ({ stopReason: "length", text: "## Open\n- half a" })], /summary-fallback the summary request ended with length/],
    [[overloaded, overloaded], /summary-fallback 529 overloaded/],
    [[() => ({ stopReason: "stop", text: "I cannot help with that." })], /summary-fallback the summary did not follow the checkpoint format/],
    // Only thinking, no text; and a request that could not be sent at all.
    [[() => ({ stopReason: "stop" })], /summary-fallback the summary did not follow the checkpoint format/],
    [[throws], /summary-fallback no sign-in for acme/],
  ];
  for (const [replies, why] of failures) {
    const failing = bridge(replies);
    assert.equal(await failing.handlers.get("session_before_compact")!(compactEvent(), failing.ctx), undefined);
    assert.equal(failing.requests.length, replies.length);
    assert.equal(failing.notices.length, 1);
    assert.match(failing.notices[0] ?? "", why);
  }

  // Stopped by its person: no summary and no fallback.
  const stopping = new AbortController();
  const stopped = bridge([
    () => {
      stopping.abort();
      return { stopReason: "aborted" };
    },
  ]);
  assert.deepEqual(await stopped.handlers.get("session_before_compact")!(compactEvent({ signal: stopping.signal }), stopped.ctx), { cancel: true });
  assert.deepEqual(stopped.notices, []);
  // Stopped while a long one was being written again: the long one is not kept either.
  const late = new AbortController();
  const stoppedLate = bridge([
    () => ({ stopReason: "stop", text: long }),
    () => {
      late.abort();
      return { stopReason: "aborted" };
    },
  ]);
  assert.deepEqual(await stoppedLate.handlers.get("session_before_compact")!(compactEvent({ signal: late.signal }), stoppedLate.ctx), { cancel: true });

  // No model chosen: nothing of ours to ask.
  const none = bridge([]);
  assert.equal(await none.handlers.get("session_before_compact")!(compactEvent(), { ...none.ctx, model: undefined }), undefined);
});
