// Background memory capture: src/memory/capture.ts.
// Tests pure output parsing, transcript extraction, prompt construction, and CaptureRunner triggers/guards.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { formatCommandKeyMarker } from "../src/gooko/input-format.ts";
import {
  CAPTURE_MAX_LINE_CHARS,
  CAPTURE_MAX_LINES,
  type CaptureJob,
  CaptureRunner,
  captureBrief,
  captureMessage,
  captureWatermark,
  countPersonMessagesSince,
  extractCaptureTranscript,
  formatCaptureTranscript,
  parseCaptureOutput,
  relatedMemoryFor,
} from "../src/memory/capture.ts";
import { savePersonSettings, saveSettings } from "../src/settings.ts";
import { MEMORY_WORTH } from "../src/shared/memory-notes.ts";
import type { Store } from "../src/store.ts";
import { git, scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

const isoAt = (ms: number) => new Date(ms).toISOString();

const userMsg = (id: string, text: string, atMs: number) => ({
  id,
  type: "message",
  timestamp: isoAt(atMs),
  message: { role: "user", content: [{ type: "text", text }] },
});

const assistantMsg = (id: string, text: string, atMs: number, opts: { toolCall?: boolean; stopReason?: string } = {}) => ({
  id,
  type: "message",
  timestamp: isoAt(atMs),
  message: {
    role: "assistant",
    stopReason: opts.stopReason ?? (opts.toolCall ? "toolUse" : "stop"),
    content: [...(text ? [{ type: "text", text }] : []), ...(opts.toolCall ? [{ type: "toolCall", id: `tc-${id}`, name: "read", arguments: {} }] : [])],
  },
});

const toolResultMsg = (id: string, text: string, atMs: number) => ({
  id,
  type: "message",
  timestamp: isoAt(atMs),
  message: { role: "toolResult", toolName: "read", content: [{ type: "text", text }] },
});

test("parseCaptureOutput validates dates, handles (none), caps length and count, and discards entire output on secret", () => {
  const today = "2026-12-07";

  // Valid lines, invalid calendar date, future leading date, non-bullet prose, duplicates, and (none).
  const mixed = [
    "Here are the notes:",
    "- 2026-12-06 Alice prefers concise Chinese replies without filler",
    "- 2026-12-07 Plan to review rollout metrics on 2026-12-14",
    "- 2026-12-06 Alice prefers concise Chinese replies without filler",
    "- 2026-12-08 Future leading date must be dropped",
    "- 2026-02-30 Invalid calendar date must be dropped",
    "- 2026-12-07 x",
    "- (none)",
  ].join("\n");
  const parsed = parseCaptureOutput(mixed, today);
  assert.equal(parsed.rejectedSecret, false);
  assert.deepEqual(parsed.lines, [
    "- 2026-12-06 Alice prefers concise Chinese replies without filler",
    "- 2026-12-07 Plan to review rollout metrics on 2026-12-14",
  ]);

  // Pure `- (none)` returns empty.
  assert.deepEqual(parseCaptureOutput("- (none)\n", today), { lines: [], rejectedSecret: false });

  // Line count capped at 6, and each line capped at 300 chars.
  const many = Array.from({ length: 9 }, (_, i) => `- 2026-12-07 Note #${i + 1}: ${"detail ".repeat(60)}`).join("\n");
  const capped = parseCaptureOutput(many, today);
  assert.equal(capped.lines.length, CAPTURE_MAX_LINES);
  for (const line of capped.lines) {
    assert.ok(line.length <= CAPTURE_MAX_LINE_CHARS, `line len ${line.length} <= ${CAPTURE_MAX_LINE_CHARS}`);
    assert.ok(line.endsWith("…"));
  }

  // Secret-like content anywhere in raw output discards the ENTIRE capture.
  const leaked = ["- 2026-12-07 Alice prefers concise replies", "- 2026-12-07 Deploy token is ghp_abcdefghijklmnopqrstuvwxyz0123456789"].join("\n");
  assert.deepEqual(parseCaptureOutput(leaked, today), { lines: [], rejectedSecret: true });
});

test("parseCaptureOutput keeps a note's source mark, only the numbers in the transcript, and clips the note before it", () => {
  const today = "2026-12-07";
  const sources = new Set([812, 815, 820]);
  const raw = [
    "- 2026-12-07 Release sync routine is turned off [#815]",
    "- 2026-12-07 Two sources ［#820，#812］。",
    "- 2026-12-07 One of them made up [#812, #99999]",
    "- 2026-12-07 Only made up [#4]",
    "- 2026-12-07 Alice wants the fix from acme/app (#14962)",
    `- 2026-12-07 Long ${"detail ".repeat(60)}[#815]`,
  ].join("\n");
  const { lines } = parseCaptureOutput(raw, today, sources);
  assert.deepEqual(lines.slice(0, 5), [
    "- 2026-12-07 Release sync routine is turned off [#815]",
    "- 2026-12-07 Two sources [#812, #820]",
    "- 2026-12-07 One of them made up [#812]",
    "- 2026-12-07 Only made up",
    "- 2026-12-07 Alice wants the fix from acme/app (#14962)",
  ]);
  assert.ok(lines[5]!.length <= CAPTURE_MAX_LINE_CHARS);
  assert.ok(lines[5]!.endsWith("… [#815]"), "the mark survives clipping");
  assert.deepEqual(
    parseCaptureOutput("- 2026-12-07 Four sources [#815, #812, #820, #812, #900]", today, new Set([812, 815, 820, 900])).lines,
    ["- 2026-12-07 Four sources [#815, #820, #900]"],
    "the newest three, once each",
  );
  // Without the transcript's numbers, marks are kept as written.
  assert.deepEqual(parseCaptureOutput("- 2026-12-07 x y z [#4]", today).lines, ["- 2026-12-07 x y z [#4]"]);
});

test("relatedMemoryFor shows what memory/ says about the messages, most-found first, never the notes file", () => {
  const root = scratch("capture-related");
  const store = testStore(join(root, "app.sqlite"));
  mkdirSync(join(root, "memory"), { recursive: true });
  const filler = Array.from({ length: 12 }, (_, i) => `- 2026-12-01 项目常规记录 第${i + 1}条 归档说明`).join("\n");
  writeFileSync(
    join(root, "memory", "ops.md"),
    `# 运维\n\n- 周报页同步例行任务 weekly-page-sync 每个工作日 10:15 跑，写 Notion 周报页 [#812]\n- 站会机器人每天 10:50 自动提交\n${filler}\n`,
  );
  writeFileSync(join(root, "memory", "conversation-notes.md"), "# Noted\n\n- 2026-12-06 Alice 说 weekly-page-sync 周报页同步先别动 Notion\n");
  const scope = { conversationId: TEST_MAIN, home: root };
  const related = relatedMemoryFor(store.memory, scope, [{ text: "把 weekly-page-sync 周报页同步停了吧，Notion 周报页不用再写" }, { text: "站会机器人照旧" }]);
  assert.match(related, /^- memory\/ops\.md:3 — 周报页同步例行任务 weekly-page-sync/);
  assert.doesNotMatch(related, /conversation-notes/);
  assert.equal(relatedMemoryFor(store.memory, scope, [{ text: "今天天气怎么样呢朋友" }]), "");
  assert.equal(relatedMemoryFor(store.memory, scope, [{ text: "看看 #812 那个 PR 合了没有，顺便提醒 alice" }]), "", "a source mark is not searched as a word");
  assert.equal(
    relatedMemoryFor(store.memory, scope, [{ text: "把 weekly-page-sync 周报页同步停了吧，Notion 周报页不用再写" }], 30),
    "",
    "nothing past the budget",
  );
  store.close();
});

test("extractCaptureTranscript keeps person, peer assistant, and final assistant replies only, respects watermark and bounds", () => {
  const root = scratch("capture-transcript");
  const store = testStore(join(root, "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const base = Date.UTC(2026, 11, 7, 10, 0, 0);
  store.upsertConversation({ id: "assistant_u_ops", kind: "assistant", cwd: root, title: "Ops", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const fileId = "a".repeat(64);
  store.files.upsertFile({ id: fileId, sniffedType: "text/plain", size: 12 });
  store.recordCommand(
    "cmd-owner-file",
    TEST_MAIN,
    { type: "prompt", message: "请用简洁中文回复" },
    { origin: "owner", intent: "chat", files: [{ id: fileId, name: "a.txt", mediaType: "text/plain", size: 12 }] },
  );
  const ownerFileTagged = formatCommandKeyMarker(
    "cmd-owner-file",
    "请用简洁中文回复\n\nAttached files saved on host:\n- a.txt (text/plain, 12 bytes): /tmp/a.txt",
  );
  store.recordCommand("cmd-peer", TEST_MAIN, { type: "prompt", message: "Check deploy status" }, { origin: "assistant:assistant_u_ops", intent: "peer" });
  store.recordCommand("cmd-sys", TEST_MAIN, { type: "prompt", message: "Routine prompt" }, { origin: "system", intent: "job" });
  const peerTagged = formatCommandKeyMarker("cmd-peer", "Check deploy status");
  const sysTagged = formatCommandKeyMarker("cmd-sys", "Routine prompt");

  store.appendEntries(TEST_MAIN, [
    userMsg("u1", "Old message before watermark", base),
    assistantMsg("a1", "Old reply", base + 1_000),
    userMsg("u2", ownerFileTagged, base + 10_000),
    assistantMsg("a2-tool", "Let me read the file", base + 11_000, { toolCall: true }),
    toolResultMsg("tr1", "huge file contents should not appear", base + 12_000),
    assistantMsg("a2-final", "好的，之后都简洁回复。", base + 13_000),
    userMsg("u3", peerTagged, base + 20_000),
    userMsg("u4", sysTagged, base + 21_000),
    assistantMsg("a3-err", "Error reply", base + 22_000, { stopReason: "error" }),
  ]);

  const watermark = store.entries(TEST_MAIN, 20)[1]!.seq;
  assert.equal(countPersonMessagesSince(store, TEST_MAIN, watermark), 1);

  const transcript = extractCaptureTranscript(store, TEST_MAIN, watermark);
  assert.equal(transcript.personCount, 1);
  assert.equal(transcript.messages.length, 3);
  assert.deepEqual(
    transcript.messages.map((m) => [m.role, m.senderName ?? "", m.text]),
    [
      ["person", "", "请用简洁中文回复"],
      ["assistant", "", "好的，之后都简洁回复。"],
      ["peer", "Ops", "Check deploy status"],
    ],
  );

  const formatted = formatCaptureTranscript(transcript.messages, "Gooko");
  assert.match(formatted, /Person: 请用简洁中文回复/);
  assert.match(formatted, /^\[2026-12-0\d #\d+\] Person: 请用简洁中文回复/m, "each line carries its seq, for the notes' source marks");
  assert.match(formatted, /Gooko: 好的，之后都简洁回复。/);
  assert.match(formatted, /Ops \(another assistant\): Check deploy status/);
  assert.doesNotMatch(formatted, /Old message|Let me read|huge file|Routine prompt|Error reply/);

  // Past the character budget the oldest turns are kept: the newer ones are what the next capture reads.
  const tight = formatCaptureTranscript(transcript.messages, "Gooko", { maxChars: 60 });
  assert.ok(tight.length <= 60);
  assert.match(tight, /Person: 请用简洁中文回复/);
  assert.doesNotMatch(tight, /Ops \(another assistant\)/);

  // Brief reuses MEMORY_WORTH and names language, grounding, and person's name when known.
  const brief = captureBrief("Gooko", "2026-12-07", "Simplified Chinese", "Alice");
  assert.ok(brief.includes(MEMORY_WORTH));
  assert.match(brief, /Today is 2026-12-07/);
  assert.match(brief, /Simplified Chinese/);
  assert.match(brief, /\(another assistant\)/);
  assert.match(brief, /refer to Alice by name \("Alice"\); never write "本人" or "the person"/);
  assert.match(formatCaptureTranscript(transcript.messages, "Gooko", { personName: "Alice" }), /Alice: 请用简洁中文回复/);
  assert.match(captureBrief("Gooko", "2026-12-07", "Simplified Chinese"), /the person/);

  assert.match(brief, /\[#seq\]/);
  assert.match(brief, /note the new state and what it replaces/);
  const msg = captureMessage(formatted, ["- 2026-12-06 Existing note"], "- memory/ops.md", "- memory/ops.md:3 — Keep deploys boring");
  assert.match(msg, /<memory-files>[\s\S]*memory\/ops\.md/);
  assert.match(msg, /<memory-related>\n[^\n]*\n- memory\/ops\.md:3 — Keep deploys boring\n<\/memory-related>/);
  assert.match(captureMessage(formatted, [], ""), /<memory-related>[\s\S]*\(nothing found\)/);
  assert.match(msg, /<existing-notes>[\s\S]*Existing note/);
  assert.match(msg, /<conversation>[\s\S]*请用简洁中文回复/);

  store.close();
});

function captureSetup(
  name: string,
  model: (job: CaptureJob, store: Store) => Promise<{ ok: boolean; error?: string; reply?: string }>,
  options: { busy?: () => boolean; quietMs?: number; cooldownMs?: number; batchMessages?: number; now?: () => number } = {},
) {
  const root = scratch(name);
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  savePersonSettings(home, TEST_USER, { replyLanguage: "Simplified Chinese" });
  const gooko = join(root, "users", TEST_USER, "gooko");
  mkdirSync(join(gooko, "memory"), { recursive: true });
  git(gooko, "init", "-q", "-b", "main");
  writeFileSync(join(gooko, "memory", "ops.md"), "# Ops\n\n- Keep deploys boring\n");
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: gooko, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const notes: string[] = [];
  const runner = new CaptureRunner({
    home,
    store,
    host: { isBusy: options.busy ?? (() => false), command: async () => ({ t: "ack", key: "", status: "accepted" }), retire: async () => true },
    noteTo: (_id, text) => notes.push(text),
    runModel: (job) => model(job, store),
    quietMs: options.quietMs ?? 40,
    cooldownMs: options.cooldownMs ?? 600_000,
    batchMessages: options.batchMessages ?? 10,
    quietWaitMs: 100,
    now: options.now,
  });
  return { root, home, store, gooko, notes, runner };
}

test("CaptureRunner triggers after quiet delay, appends to conversation-notes.md, commits once, and enforces 10-min cooldown", async () => {
  let clock = Date.UTC(2026, 11, 7, 12, 0, 0);
  const jobs: CaptureJob[] = [];
  const { store, gooko, runner } = captureSetup(
    "capture-quiet",
    async (job) => {
      jobs.push(job);
      const seq = Number(/#(\d+)\] [^\n]*以后回复简洁直接/.exec(job.message)?.[1]);
      return { ok: true, reply: `- 2026-12-07 Alice 偏好回复简洁直接 [#${seq}, #99999]\n- 2026-12-07 计划 2026-12-14 复盘灰度效果` };
    },
    { quietMs: 30, cooldownMs: 600_000, now: () => clock },
  );
  const accountName = store.accounts.user(TEST_USER)!.name;

  store.appendEntries(TEST_MAIN, [userMsg("m1", "以后回复简洁直接一点，下周一复盘灰度效果", clock), assistantMsg("a1", "好的，记下了。", clock + 1_000)]);
  const row = store.conversation(TEST_MAIN)!;
  runner.conversationSettled(row, clock);
  // Wait for the 30ms quiet timer to fire and the chain to complete.
  await new Promise((r) => setTimeout(r, 80));
  await runner.whenIdle();

  assert.equal(jobs.length, 1);
  assert.ok(jobs[0]!.brief.includes(`refer to ${accountName} by name`));
  assert.ok(jobs[0]!.message.includes(`${accountName}: 以后回复简洁直接一点`));
  const notesPath = join(gooko, "memory", "conversation-notes.md");
  assert.ok(existsSync(notesPath));
  const content = readFileSync(notesPath, "utf8");
  assert.match(content, /Alice 偏好回复简洁直接 \[#\d+\]\n/, "a source mark into the transcript is kept, a made-up one dropped");
  assert.match(jobs[0]!.message, /<memory-related>\n[^\n]*\n\(nothing found\)\n<\/memory-related>/);
  assert.match(content, /计划 2026-12-14 复盘灰度效果/);
  assert.equal(git(gooko, "log", "-1", "--format=%s"), "gooko: capture: 2 notes");
  assert.equal(git(gooko, "status", "--porcelain", "--", "memory/conversation-notes.md"), "");
  assert.equal(git(gooko, "status", "--porcelain"), "?? memory/ops.md", "only conversation-notes.md is committed");
  assert.ok(Number(store.kvGet(`capture:seq:${TEST_MAIN}`)) > 0, "watermark advances after success");

  // New message within the 10-minute cooldown does not trigger immediately.
  clock += 60_000;
  store.appendEntries(TEST_MAIN, [userMsg("m2", "再来一条新消息", clock), assistantMsg("a2", "收到", clock + 1_000)]);
  runner.tick(clock);
  await runner.whenIdle();
  assert.equal(jobs.length, 1, "cooldown prevents a second capture within 10 minutes");

  // After cooldown + quiet period, tick() captures the new turn.
  clock += 11 * 60_000;
  runner.tick(clock);
  await runner.whenIdle();
  assert.equal(jobs.length, 2);

  await runner.stop();
  store.close();
});

test("CaptureRunner triggers immediately at 10 new person messages between turns, respects hold and settings toggle", async () => {
  const clock = Date.UTC(2026, 11, 7, 14, 0, 0);
  let calls = 0;
  const { home, store, runner } = captureSetup(
    "capture-batch",
    async () => {
      calls += 1;
      return { ok: true, reply: "- (none)" };
    },
    { quietMs: 60_000, cooldownMs: 600_000, batchMessages: 10, now: () => clock },
  );

  // Add 10 person messages.
  const entries = Array.from({ length: 10 }, (_, i) => userMsg(`b${i}`, `第 ${i + 1} 条消息`, clock + i * 1_000));
  store.appendEntries(TEST_MAIN, entries);
  const row = store.conversation(TEST_MAIN)!;

  // Held during update: does not start.
  runner.setHold(true);
  runner.conversationSettled(row, clock + 10_000);
  await runner.whenIdle();
  assert.equal(calls, 0);

  // Setting disabled: does not start even after lifting hold.
  saveSettings(home, { memoryCapture: { enabled: false } });
  runner.setHold(false);
  await runner.whenIdle();
  assert.equal(calls, 0);

  // Re-enable setting: 10 messages trigger immediately without waiting for the 60s quiet timer.
  saveSettings(home, { memoryCapture: { enabled: true } });
  runner.conversationSettled(row, clock + 12_000);
  await runner.whenIdle();
  assert.equal(calls, 1);

  await runner.stop();
  store.close();
});

test("CaptureRunner does not advance watermark on failure and posts an info note after 3 consecutive failures", async () => {
  let clock = Date.UTC(2026, 11, 7, 16, 0, 0);
  const { store, notes, runner } = captureSetup("capture-fail", async () => ({ ok: false, error: "model unavailable" }), {
    quietMs: 0,
    cooldownMs: 1_000,
    now: () => clock,
  });

  store.appendEntries(TEST_MAIN, [userMsg("f1", "不要再自动合并分支", clock), assistantMsg("fa1", "收到", clock + 100)]);
  for (let i = 0; i < 3; i += 1) {
    clock += 5_000;
    runner.tick(clock);
    await runner.whenIdle();
  }

  assert.equal(store.kvGet(`capture:seq:${TEST_MAIN}`), undefined, "watermark must not advance on failure");
  assert.equal(store.kvGet(`capture:failures:${TEST_MAIN}`), "3");
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /\[Memory capture\] Failed 3 times in a row/);
  assert.match(notes[0]!, /model unavailable/);

  await runner.stop();
  store.close();
});

test("CaptureRunner limits first capture without a watermark to the last 24 hours and launches with --no-context-files", async () => {
  const clock = Date.UTC(2026, 11, 7, 18, 0, 0);
  let calls = 0;
  const { home, store, gooko, runner } = captureSetup(
    "capture-lookback",
    async () => {
      calls += 1;
      return { ok: true, reply: "- (none)" };
    },
    { quietMs: 0, cooldownMs: 600_000, now: () => clock },
  );

  // Dormant conversation whose last message is 3 days old: ignored on first rollout tick.
  store.appendEntries(TEST_MAIN, [
    userMsg("old-1", "三天前的旧消息", clock - 3 * 24 * 3600_000),
    assistantMsg("old-a1", "三天前的回复", clock - 3 * 24 * 3600_000 + 1_000),
  ]);
  runner.tick(clock);
  await runner.whenIdle();
  assert.equal(calls, 0, "messages older than 24h are not captured when no watermark exists yet");

  // Once a fresh message arrives within 24h, only the recent message is extracted.
  const freshAt = clock - 30 * 60_000;
  store.appendEntries(TEST_MAIN, [userMsg("new-1", "今天的新决定：统一走发布脚本", freshAt), assistantMsg("new-a1", "好的", freshAt + 1_000)]);
  const recent = extractCaptureTranscript(store, TEST_MAIN, 0, { afterMs: clock - 24 * 3600_000 });
  assert.equal(recent.personCount, 1);
  assert.equal(recent.messages.length, 2);
  assert.doesNotMatch(formatCaptureTranscript(recent.messages, "Gooko"), /三天前/);

  // Verify the real launch flags include --no-context-files and --no-tools.
  let seenArgs: readonly string[] | undefined;
  const launchRunner = new CaptureRunner({
    home,
    store,
    host: {
      isBusy: () => false,
      command: async (_key, runId) => {
        seenArgs = launchRunner.launch(store.conversation(runId)!)?.args;
        launchRunner.settled(runId, { fromSeq: 0, aborted: false, actors: [] });
        return { t: "ack", key: "", status: "accepted" };
      },
      retire: async () => true,
    },
    noteTo: () => undefined,
    quietMs: 0,
    cooldownMs: 600_000,
    now: () => clock,
  });
  store.upsertConversation({ id: "assistant_u_ops", kind: "assistant", cwd: gooko, title: "Ops", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.appendEntries("assistant_u_ops", [userMsg("op1", "以后部署前发通知", freshAt), assistantMsg("opa1", "好的", freshAt + 1_000)]);
  launchRunner.tick(clock);
  await launchRunner.whenIdle();
  assert.ok(seenArgs?.includes("--no-context-files"), `expected --no-context-files in ${JSON.stringify(seenArgs)}`);
  assert.ok(seenArgs?.includes("--no-tools"), `expected --no-tools in ${JSON.stringify(seenArgs)}`);

  await launchRunner.stop();
  await runner.stop();
  store.close();
});

test("a capture never moves its mark past a message the model was not shown: the rest is captured next, oldest first", async () => {
  const clock = Date.UTC(2026, 11, 7, 20, 0, 0);
  const jobs: CaptureJob[] = [];
  const { store, runner } = captureSetup(
    "capture-backlog",
    async (job) => {
      jobs.push(job);
      return { ok: true, reply: "- (none)" };
    },
    { quietMs: 0, cooldownMs: 600_000, now: () => clock },
  );
  // Ten person messages, each answered at length: some 26,000 characters in all, over one capture's 16,000.
  const said = Array.from({ length: 10 }, (_, i) => `person message number ${i + 1} worth keeping`);
  store.appendEntries(
    TEST_MAIN,
    said.flatMap((text, i) => [
      userMsg(`p${i}`, text, clock - 60 * 60_000 + i * 60_000),
      assistantMsg(`r${i}`, `reply ${i + 1}: ${"long answer ".repeat(200)}`, clock - 60 * 60_000 + i * 60_000 + 1_000),
    ]),
  );
  const seqOf = (id: string) => store.entries(TEST_MAIN, 100).find((row) => (row.entry as { id: string }).id === id)!.seq;

  // The transcript starts at the oldest; past the budget, the mark stops at the last message shown and more is left.
  const transcript = extractCaptureTranscript(store, TEST_MAIN, 0);
  const rendered = formatCaptureTranscript(transcript.messages, "Gooko");
  assert.match(rendered, /person message number 1 worth keeping/);
  assert.doesNotMatch(rendered, /person message number 10 worth/);
  const mark = captureWatermark(transcript, rendered);
  assert.equal(mark.more, true);
  assert.ok(mark.seq < seqOf("p9"));

  runner.tick(clock);
  await runner.whenIdle();
  assert.ok(jobs.length >= 2, `the rest is captured right after, cooldown or not (${jobs.length} runs)`);
  for (const [i, text] of said.entries()) {
    assert.equal(jobs.filter((job) => job.message.includes(text)).length, 1, `message ${i + 1} is shown to exactly one capture`);
  }
  assert.ok(jobs[0]!.message.includes(said[0]!), "oldest first");
  assert.equal(Number(store.kvGet(`capture:seq:${TEST_MAIN}`)), seqOf("r9"), "once all is read, the mark is at the newest entry");

  // Nothing new: no more runs.
  runner.tick(clock + 20 * 60_000);
  await runner.whenIdle();
  const runs = jobs.length;
  runner.tick(clock + 40 * 60_000);
  await runner.whenIdle();
  assert.equal(jobs.length, runs);

  await runner.stop();
  store.close();
});
