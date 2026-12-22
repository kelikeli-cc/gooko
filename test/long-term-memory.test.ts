// Long-term conversations keep what they learned through compaction (extensions/long-term-memory.ts, src/memory/recall.ts).
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { HISTORY_HINT_MESSAGE, hintDue } from "../extensions/history-hint.ts";
import { compactAfterRuns, rememberedLines, thresholds } from "../extensions/long-term-memory.ts";
import { contextTokens, createTidyRunner, formatLocalTimestamp, readHistory, recallHistory, TIDY_AFTER_MS, tidyDue } from "../src/memory/recall.ts";
import { mainOf } from "../src/people.ts";
import { localDate, saveRemembered } from "../src/shared/memory-notes.ts";
import { scratch, TEST_MAIN, TEST_USER, testStore, zhError } from "./helpers.ts";

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const say = (id: string, role: "user" | "assistant", text: string, minutesAgo: number, tokens = 0) => ({
  id,
  type: "message",
  timestamp: at(minutesAgo),
  message: { role, content: [{ type: "text", text }], ...(tokens ? { usage: { totalTokens: tokens } } : {}) },
});

test("a summary's `## To remember` lines go to memory/, once", () => {
  const summary =
    "## Goal\nx\n\n## To remember\n- 2026-12-01 Bob 偏好深色主题\n- 2026-12-01 每周五发一次版\n\nEarlier messages are kept word for word; recall_history finds them.";
  assert.deepEqual(rememberedLines(summary), ["- 2026-12-01 Bob 偏好深色主题", "- 2026-12-01 每周五发一次版"]);
  assert.deepEqual(rememberedLines("## To remember\n- (none)\n"), []);
  assert.deepEqual(rememberedLines("## Goal\nnothing to keep"), []);
  const home = mkdtempSync(join(tmpdir(), "gooko-remember-"));
  assert.equal(saveRemembered(home, rememberedLines(summary), "2026-12-01"), 2);
  assert.equal(saveRemembered(home, ["- 2026-12-01 Bob 偏好深色主题", "- 2026-12-02 新的一条"], "2026-12-02"), 1);
  const file = readFileSync(join(home, "memory", "conversation-notes.md"), "utf8");
  assert.match(file, /^# Noted in conversations\n/);
  assert.equal(file.match(/Bob 偏好深色主题/g)?.length, 1);
  assert.match(file, /## 2026-12-02\n\n- 2026-12-02 新的一条/);
});

test("how full the context is, and which long-term conversations are tidied when left alone", () => {
  const store = testStore(join(scratch("tidy"), "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: "/tmp", title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.appendEntries(TEST_MAIN, [say("a", "user", "hi", 120), say("b", "assistant", "hello", 119, 300_000)]);
  assert.equal(contextTokens(store.entries(TEST_MAIN, 40)), 300_000);
  assert.deepEqual(
    tidyDue(store, () => false),
    [TEST_MAIN],
  );
  assert.deepEqual(
    tidyDue(store, () => true),
    [],
    "a running conversation is left alone",
  );
  assert.deepEqual(
    tidyDue(store, () => false, Date.now() - TIDY_AFTER_MS),
    [],
    "not yet an hour",
  );
  // Small, or just compacted: nothing to do.
  const compaction = { id: "c", type: "compaction", timestamp: at(100), summary: "…" };
  store.appendEntries(TEST_MAIN, [compaction]);
  assert.equal(contextTokens(store.entries(TEST_MAIN, 40)), undefined);
  assert.deepEqual(
    tidyDue(store, () => false),
    [],
  );
  store.upsertConversation({ id: "s1", kind: "session", cwd: "/tmp", title: "s", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.appendEntries("s1", [say("s-a", "assistant", "done", 120, 900_000)]);
  assert.deepEqual(
    tidyDue(store, () => false),
    [],
    "coding sessions keep their context",
  );
  store.close();
});

test("recall finds earlier words in the person's own conversations only", () => {
  const store = testStore(join(scratch("recall"), "app.sqlite"));
  const bob = store.accounts.createMember("Bob");
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: "/tmp", title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.upsertConversation({ id: mainOf(bob.id), kind: "main", cwd: "/tmp", title: "Pip", userId: bob.id, ownerConversation: mainOf(bob.id) });
  store.appendEntries(TEST_MAIN, [say("m1", "user", "我的测试账号是 qa12345", 300), say("m2", "assistant", "记下了", 299)]);
  store.appendEntries(mainOf(bob.id), [say("k1", "user", "qa12345 是 Alice 的账号", 200)]);
  const row = store.conversation(TEST_MAIN)!;
  const found = recallHistory(store, row, { query: "qa12345" });
  assert.equal(found.matches.length, 1);
  assert.equal(found.matches[0]!.from, "person");
  assert.equal(recallHistory(store, row, { query: "qa12345", everywhere: true }).matches.length, 1, "Bob's words are not Alice's to find");
  const read = readHistory(store, row, { seq: found.matches[0]!.seq, after: 1 });
  assert.match(read.messages[0]!, /person: 我的测试账号是 qa12345/);
  assert.match(read.messages[1]!, /you: 记下了/);
  assert.throws(() => readHistory(store, row, { seq: 1, conversation: mainOf(bob.id) }), zhError(/没有这个对话/));
  store.close();
});

test("when a long-term conversation is compacted depends on its model's window", () => {
  // Claude and Gemini: a million tokens, compacted at 400k all the same; OpenAI: about a quarter; smaller windows scale down.
  assert.deepEqual(thresholds(1_000_000), { compactAt: 400_000, flushAt: 360_000, tidyMin: 250_000 });
  assert.deepEqual(thresholds(272_000), { compactAt: 190_400, flushAt: 171_360, tidyMin: 136_000 });
  assert.deepEqual(thresholds(200_000), { compactAt: 140_000, flushAt: 126_000, tidyMin: 100_000 });
});

test("a coding session is compacted after a run that left its context past the same size, with Pi's own summary", () => {
  let settled: ((event: unknown, ctx: unknown) => void) | undefined;
  compactAfterRuns({
    on: (name: string, handler: (event: unknown, ctx: unknown) => void) => {
      if (name === "agent_settled") settled = handler;
    },
  } as unknown as ExtensionAPI);
  const asked: { customInstructions?: string; onComplete?: () => void; onError?: (error: Error) => void }[] = [];
  const notices: string[] = [];
  const after = (tokens: number | null, contextWindow = 1_000_000, mode = "rpc", aborted = false) =>
    settled?.(
      { aborted },
      {
        mode,
        getContextUsage: () => ({ tokens, contextWindow, percent: null }),
        compact: (options: (typeof asked)[number]) => asked.push(options),
        ui: { notify: (message: string) => notices.push(message) },
      },
    );

  // Under the size, of unknown size (just compacted), or not Gooko's: left alone.
  after(399_999);
  after(null);
  after(500_000, 1_000_000, "tui");
  // Stopped by its person, who is about to say what next: not kept waiting behind a summary.
  after(500_000, 1_000_000, "rpc", true);
  assert.equal(asked.length, 0);

  after(400_000);
  assert.equal(asked.length, 1);
  assert.equal(asked[0]?.customInstructions, undefined, "Pi's own summary, not the long-term one");
  // Not asked again while that one runs; again once it is done.
  after(450_000);
  assert.equal(asked.length, 1);
  asked[0]?.onComplete?.();
  after(450_000);
  assert.equal(asked.length, 2);
  // One that failed is said, and the next run can ask again.
  asked[1]?.onError?.(new Error("no key"));
  assert.deepEqual(notices, ["gooko:compaction-failed no key"]);
  // A smaller window is compacted earlier.
  after(150_000, 200_000);
  assert.equal(asked.length, 3);
});

test("a session is told where its original messages are once after each compaction, also when it was restarted", () => {
  const compaction = { type: "compaction" };
  const hint = { type: "custom_message", customType: HISTORY_HINT_MESSAGE };
  const reply = { type: "message" };
  assert.equal(hintDue([reply]), false);
  // Compacted in the middle of a run: the replies after it do not make up for the hint.
  assert.equal(hintDue([reply, compaction, reply]), true);
  assert.equal(hintDue([compaction, hint, reply]), false);
  assert.equal(hintDue([compaction, hint, reply, compaction]), true);
});

test("localDate and formatLocalTimestamp use local calendar time", () => {
  const sample = new Date(2026, 11, 1, 0, 30, 0);
  assert.equal(localDate(sample), "2026-12-01");
  assert.equal(formatLocalTimestamp(sample.getTime()), "2026-12-01 00:30");
});

test("readHistory respects total char budget around the anchor seq and reports remaining messages", () => {
  const store = testStore(join(scratch("recall-budget"), "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: "/tmp", title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.appendEntries(TEST_MAIN, [
    say("m1", "user", `before-2 ${"a".repeat(300)}`, 50),
    say("m2", "assistant", `before-1 ${"b".repeat(300)}`, 49),
    say("m3", "user", `anchor-hit ${"c".repeat(300)}`, 48),
    say("m4", "assistant", `after-1 ${"d".repeat(300)}`, 47),
    say("m5", "user", `after-2 ${"e".repeat(300)}`, 46),
  ]);
  const row = store.conversation(TEST_MAIN)!;
  const hit = recallHistory(store, row, { query: "anchor-hit" }).matches[0]!;
  const bounded = readHistory(store, row, { seq: hit.seq, before: 5, after: 5 }, 750);
  assert.ok(
    bounded.messages.some((m) => m.includes("anchor-hit")),
    "anchor message is always kept",
  );
  assert.ok(bounded.messages.length < 5, "surrounding messages are bounded by maxChars");
  assert.ok(bounded.more.before || bounded.more.after, "more flags reflect messages clipped by budget");
  store.close();
});

test("createTidyRunner retries after failures, blocks overlaps, and marks succeeded activity once", async () => {
  const store = testStore(join(scratch("tidy-runner"), "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: "/tmp", title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.appendEntries(TEST_MAIN, [say("a", "user", "hi", 120), say("b", "assistant", "hello", 119, 300_000)]);

  let attempts = 0;
  let shouldFail = true;
  let skipped = false;
  let releaseSecond: (() => void) | undefined;
  const errors: unknown[] = [];
  const run = createTidyRunner(
    store,
    () => false,
    async () => {
      attempts += 1;
      if (shouldFail) throw new Error("transient tidy error");
      if (skipped) return false;
      await new Promise<void>((resolve) => {
        releaseSecond = resolve;
      });
      return true;
    },
    (_id, err) => errors.push(err),
  );

  // First sweep fails: must NOT permanently mark tidied.
  await Promise.all(run());
  assert.equal(attempts, 1);
  assert.equal(errors.length, 1);

  // A sweep the host skipped (draining) is not a tidy either.
  shouldFail = false;
  skipped = true;
  await Promise.all(run());
  assert.equal(attempts, 2);
  skipped = false;

  // The next sweep retries; while in flight, another sweep must not start a duplicate run.
  const secondJobs = run();
  assert.equal(attempts, 3);
  assert.equal(run().length, 0, "in-flight tidy prevents overlapping trigger");
  releaseSecond?.();
  await Promise.all(secondJobs);

  // After success, the same activity timestamp is not tidied again until new activity arrives.
  assert.equal(run().length, 0);
  store.appendEntries(TEST_MAIN, [say("c", "assistant", "more", 90, 320_000)]);
  const afterNew = run();
  assert.equal(afterNew.length, 1);
  releaseSecond?.();
  await Promise.all(afterNew);
  store.close();
});
