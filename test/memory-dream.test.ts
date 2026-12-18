// memory/ in the search index and the memory tidy-up: src/memory/search-index.ts, src/memory/dream.ts,
// extensions/memory-notes.ts. The model's part of a pass is played by the test, editing the copy as a run would.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mock, test } from "node:test";
import { confineToCwd, insideCwd } from "../extensions/dream-guard.ts";
import { commitAssistantHome, saveUserContext } from "../src/assistant.ts";
import {
  checkDream,
  type DreamJob,
  DreamRunner,
  dreamBrief,
  dreamDue,
  dreamMessage,
  memoryFilesBlock,
  noteSources,
  pendingNotes,
  pruneFocus,
  removeNotes,
  takenNotes,
} from "../src/memory/dream.ts";
import { recallHistory } from "../src/memory/recall.ts";
import { chunkMarkdown } from "../src/memory/search-index.ts";
import { mainOf } from "../src/people.ts";
import { savePersonSettings } from "../src/settings.ts";
import { MEMORY_WORTH, noteKey, noteLines, readSeen, saveRemembered } from "../src/shared/memory-notes.ts";
import type { Store } from "../src/store.ts";
import { git, scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

const write = (home: string, path: string, text: string) => {
  mkdirSync(join(home, path, ".."), { recursive: true });
  writeFileSync(join(home, path), text);
};
const read = (home: string, path: string) => readFileSync(join(home, path), "utf8");

test("a memory file is cut into list items and paragraphs, labelled with its title and heading", () => {
  const { title, chunks } = chunkMarkdown(
    [
      "# Google Cloud", // 1
      "", // 2
      "## 账单", // 3
      "- 2026-11-30 每月账单发到 billing@example.com", // 4
      "  - 由 Alice 付款", // 5
      "- 2026-12-01 预算上限 50 美元", // 6
      "", // 7
      "```", // 8
      "gcloud billing", // 9
      "", // 10
      "```", // 11
      "## History", // 12
      "- [superseded 2026-12-01] 预算上限 30 美元", // 13
      "### 更早", // 14
      "旧的一段话", // 15
      "## 联系人", // 16
      "张三", // 17
    ].join("\n"),
  );
  assert.equal(title, "Google Cloud");
  assert.deepEqual(
    chunks.map((c) => [c.heading, c.history, c.lineStart, c.lineEnd]),
    [
      ["账单", false, 4, 5],
      ["账单", false, 6, 6],
      ["账单", false, 8, 11],
      ["History", true, 13, 13],
      ["更早", true, 15, 15],
      ["联系人", false, 17, 17],
    ],
  );
});

/** A person with a Gooko (and an assistant) whose memory is in `root`. */
function setup(name: string) {
  const root = scratch(name);
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  // A person who writes Chinese: the reports they read come in Chinese.
  savePersonSettings(home, TEST_USER, { replyLanguage: "Simplified Chinese" });
  const gooko = join(root, "users", TEST_USER, "gooko");
  const helper = join(root, "users", TEST_USER, "assistants", "ops");
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: gooko, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const helperId = `assistant_${TEST_USER}_ops`;
  store.upsertConversation({ id: helperId, kind: "assistant", cwd: helper, title: "Ops", userId: TEST_USER, ownerConversation: TEST_MAIN });
  return { root, home, store, gooko, helper, helperId };
}

test("recall_history finds a Chinese phrase in a topic file, follows edits, and keeps to the person's own memory", () => {
  const { root, store, gooko, helper, helperId } = setup("memory-search");
  write(gooko, "memory/google-cloud.md", "# Google Cloud\n\n## 账单\n- 2026-11-30 每月账单发到 billing@example.com\n- 2026-12-01 预算上限 50 美元\n");
  write(gooko, "memory/projects/gooko.md", "# Gooko\n\n- 部署在 host.local 上\n\n## History\n- [superseded 2026-12-01] 预算上限 30 美元\n");
  write(gooko, "memory/.notes-seen", "预算上限 hidden\n");
  write(helper, "memory/budget.md", "# 团队预算\n\n- 每月云服务预算上限 3000 元\n");
  const bob = store.accounts.createMember("Bob");
  const bobHome = join(root, "users", bob.id, "gooko");
  store.upsertConversation({ id: mainOf(bob.id), kind: "main", cwd: bobHome, title: "Pip", userId: bob.id, ownerConversation: mainOf(bob.id) });
  write(bobHome, "memory/budget.md", "# Bob 的预算\n\n- 预算上限 100 元\n");
  const row = store.conversation(TEST_MAIN)!;

  const found = recallHistory(store, row, { query: "每月账单" });
  assert.deepEqual(
    found.memories.map((m) => [m.path, m.lines, m.heading]),
    [["memory/google-cloud.md", "4", "账单"]],
  );
  assert.match(found.memories[0]!.text, /billing@example\.com/);
  // The title and the heading count: "Google Cloud" is in neither line.
  assert.equal(recallHistory(store, row, { query: "Google Cloud 账单" }).memories.length, 2);

  // Current facts before superseded ones; dot files are not memory.
  const budget = recallHistory(store, row, { query: "预算上限" }).memories;
  assert.deepEqual(
    budget.map((m) => [m.path, m.superseded ?? false]),
    [
      ["memory/google-cloud.md", false],
      ["memory/projects/gooko.md", true],
    ],
  );
  // Everywhere: the person's assistants too (by full path), never someone else's.
  const everywhere = recallHistory(store, row, { query: "预算上限", everywhere: true }).memories;
  assert.deepEqual(everywhere.map((m) => m.path).sort(), [join(helper, "memory/budget.md"), "memory/google-cloud.md", "memory/projects/gooko.md"].sort());
  assert.equal(everywhere.find((m) => m.path.startsWith(helper))?.conversation, helperId);

  // Edited, added and deleted files are seen at the next search.
  write(gooko, "memory/google-cloud.md", "# Google Cloud\n\n## 账单\n- 2026-12-02 账单改发到 finance@example.com\n");
  const later = new Date(Date.now() + 5_000);
  utimesSync(join(gooko, "memory/google-cloud.md"), later, later);
  assert.match(recallHistory(store, row, { query: "账单" }).memories[0]!.text, /finance@example\.com/);
  assert.equal(recallHistory(store, row, { query: "billing" }).memories.length, 0);
  write(gooko, "memory/people.md", "# 人\n\n- 张三负责值班\n");
  assert.equal(recallHistory(store, row, { query: "值班" }).memories[0]!.path, "memory/people.md");
  store.close();
});

test("a note the tidy-up took is not saved again when a compaction repeats it", () => {
  const home = scratch("seen");
  write(home, "memory/.notes-seen", `${noteKey("- 2026-12-01 Bob 偏好深色主题")}\n`);
  assert.equal(saveRemembered(home, ["- 2026-12-01  Bob 偏好深色主题", "- 2026-12-02 每周五发版"], "2026-12-02"), 1);
  assert.doesNotMatch(read(home, "memory/conversation-notes.md"), /深色/);
});

test("when a pass is due, and what makes its result unusable", () => {
  const at = (h: number, m = 0) => new Date(2026, 11, 2, h, m).getTime();
  assert.equal(dreamDue(0, undefined, at(5)), false, "no new notes");
  assert.equal(dreamDue(1, undefined, at(5)), true, "the first one after 04:00");
  assert.equal(dreamDue(1, at(4, 30), at(23)), false, "once a night");
  assert.equal(dreamDue(1, at(23) - 86_400_000, at(3)), false, "not before 04:00");
  assert.equal(dreamDue(30, at(4, 30), at(17)), true, "a backlog after 12 hours");
  assert.equal(dreamDue(30, at(10), at(17)), false);

  const big = `# Big\n${Array.from({ length: 12 }, (_, i) => `- fact ${i}`).join("\n")}\n`;
  const before = new Map([
    ["memory/big.md", big],
    ["memory/small.md", "# S\n- a\n- a again\n- a once more\n"],
    ["memory/conversation-notes.md", "# N\n- 2026-12-01 x\n"],
  ]);
  const ok = new Map([...before, ["memory/small.md", "# S\n- a\n"], ["memory/conversation-notes.md", "# N\n"]]);
  assert.equal(checkDream(before, ok), undefined, "a small file may shrink; the notes may go");
  assert.match(checkDream(before, new Map([...ok].filter(([p]) => p !== "memory/big.md")))?.zh ?? "", /删掉了 memory\/big\.md/);
  assert.match(checkDream(before, new Map([...ok, ["memory/big.md", "# Big\n- fact 0\n- fact 1\n"]]))?.zh ?? "", /从 12 行删到了 2 行/);
  assert.match(checkDream(before, new Map([...ok, ["memory/new.md", "# K\n- token ghp_abcdefghijklmnopqrstuvwxyz0123456789\n"]]))?.zh ?? "", /像密钥/);

  const small = new Map([...before, ["memory/small.md", "# S\n"]]);
  assert.match(checkDream(new Map([["memory/small.md", "# S\n- a\n- b\n- c\n"]]), small)?.zh ?? "", /主题文件从 3 行删到了 0 行/, "small files together");
  assert.match(checkDream(before, new Map([...ok].filter(([p]) => p !== "memory/conversation-notes.md")))?.zh ?? "", /删掉了 memory\/conversation-notes\.md/);
  const kept = takenNotes("# N\n- 2026-12-01 x\n- 2026-12-01 y\n", "# N\n- 2026-12-01 y\n");
  assert.ok("taken" in kept && kept.taken.has(noteKey("- 2026-12-01 x")) && kept.taken.size === 1 && kept.left === 1);
  assert.match(JSON.stringify(takenNotes("# N\n- 2026-12-01 x\n", "# N\n- 2026-12-01 x。\n")), /被改写了/, "a note may only be deleted");

  const notes = "# 对话里记下的事\n\n## 2026-12-01\n\n- 2026-12-01 a\n- 2026-12-01 b\n\n## 2026-12-02\n\n- 2026-12-02 c\n";
  assert.equal(removeNotes(notes, new Set([noteKey("- 2026-12-01 a"), noteKey("- 2026-12-01 b")])), "# 对话里记下的事\n\n## 2026-12-02\n\n- 2026-12-02 c\n");

  // A follow-up indented under a note is part of it: taken and removed with it, and left whole when part of it stays.
  const nested =
    "# N\n\n## 2026-12-03\n\n- 2026-12-03 key out of titles\n  - also: only a precaution\n- 2026-12-03 d\n\n## 2026-12-04\n\n  - stray follow-up\n";
  assert.deepEqual(noteLines(nested), ["- 2026-12-03 key out of titles\n  - also: only a precaution", "- 2026-12-03 d", "  - stray follow-up"]);
  const whole = takenNotes(nested, "# N\n\n## 2026-12-03\n\n- 2026-12-03 d\n");
  assert.ok("taken" in whole && whole.taken.size === 2 && whole.left === 1, "the note and the stray follow-up go");
  assert.equal(removeNotes(nested, "taken" in whole ? whole.taken : new Set()), "# N\n\n## 2026-12-03\n\n- 2026-12-03 d\n");
  const part = takenNotes(nested, "# N\n\n## 2026-12-03\n\n  - also: only a precaution\n- 2026-12-03 d\n\n## 2026-12-04\n\n  - stray follow-up\n");
  assert.ok("taken" in part && part.taken.size === 0 && part.left === 3, "a note partly kept stays whole");
});

const NOTES = "# 对话里记下的事\n\n## 2026-12-01\n\n- 2026-12-01 偏好深色主题\n- 2026-12-01 每周五发版\n- 2026-12-01 想试试 Rust\n";

/** A Gooko home that is a git repository with memory and notes, and a runner whose model part is `model`. */
function dreamSetup(name: string, model: (job: DreamJob, store: Store) => Promise<{ ok: boolean; error?: string; reply?: string }>, busy = () => false) {
  const ctx = setup(name);
  mkdirSync(ctx.gooko, { recursive: true });
  git(ctx.gooko, "init", "-q", "-b", "main");
  write(ctx.gooko, "memory/preferences.md", "# 偏好\n\n- 2026-11-01 回复要简短\n");
  write(ctx.gooko, "memory/conversation-notes.md", NOTES);
  const reports: string[] = [];
  const notes: string[] = [];
  const runner = new DreamRunner({
    home: ctx.home,
    store: ctx.store,
    host: { isBusy: busy, command: async () => ({ t: "ack", key: "", status: "accepted" }), retire: async () => true },
    noteTo: (_id, text) => notes.push(text),
    report: () => reports.push(...runner.takeReports(TEST_MAIN)),
    runModel: (job) => model(job, ctx.store),
    quietWaitMs: 100,
  });
  return { ...ctx, runner, reports, notes };
}

test("a pass folds notes into topic files, keeps what came meanwhile, and commits once", async () => {
  let sawBrief = "";
  let sawMessage = "";
  const { home, gooko, runner, reports, store } = dreamSetup("dream", async (job) => {
    sawBrief = job.brief;
    sawMessage = job.message;
    assert.match(job.message, /<new-notes>\n- 2026-12-01 偏好深色主题/);
    assert.ok(!existsSync(join(job.workDir, "USER.md")));
    write(job.workDir, "memory/preferences.md", "# 偏好\n\n- 2026-11-01 回复要简短\n- 2026-12-01 偏好深色主题\n");
    write(job.workDir, "memory/release.md", "# 发布\n\n- 2026-12-01 每周五发版\n");
    write(job.workDir, "memory/conversation-notes.md", "# 对话里记下的事\n\n## 2026-12-01\n\n- 2026-12-01 想试试 Rust\n");
    // Meanwhile the conversation is compacted and notes one more line.
    saveRemembered(gooko, ["- 2026-12-02 周末升级数据库"], "2026-12-02");
    return { ok: true, reply: "\nfolded 2, left 1\n- extra bullet that must not pollute git log" };
  });
  saveUserContext(home, TEST_USER, "Name: Alice\nLives in Chengdu");
  assert.match(runner.start(store.conversation(TEST_MAIN)!), /开始整理/);
  await runner.whenIdle();
  assert.match(sawBrief, /^Today is \d{4}-\d{2}-\d{2}\./);
  assert.match(sawMessage, /<user-profile>\nRead-only[\s\S]*Lives in Chengdu\n<\/user-profile>/);
  assert.equal(read(gooko, "memory/preferences.md"), "# 偏好\n\n- 2026-11-01 回复要简短\n- 2026-12-01 偏好深色主题\n");
  assert.equal(read(gooko, "memory/release.md"), "# 发布\n\n- 2026-12-01 每周五发版\n");
  const notes = read(gooko, "memory/conversation-notes.md");
  assert.doesNotMatch(notes, /深色|发版/);
  assert.match(notes, /想试试 Rust/);
  assert.match(notes, /## 2026-12-02\n\n- 2026-12-02 周末升级数据库/, "a note added during the pass stays");
  assert.equal(readSeen(gooko).size, 3);
  assert.equal(saveRemembered(gooko, ["- 2026-12-01 偏好深色主题"]), 0, "never applied twice");
  assert.equal(git(gooko, "log", "-1", "--format=%s"), "gooko: dream: 2 notes, 2 files — folded 2, left 1");
  assert.equal(git(gooko, "status", "--porcelain"), "");
  assert.deepEqual(reports, ["记忆整理完成：处理了 2 条笔记，更新了 preferences.md、release.md，保留 1 条"]);
  // Only the note added meanwhile is new; the one left is not counted again.
  assert.deepEqual(pendingNotes(gooko).fresh, ["- 2026-12-02 周末升级数据库"]);
  store.close();
});

test("dreamBrief and dreamMessage carry date, read-only profile dedupe, and ephemeral pruning guidance", () => {
  const brief = dreamBrief("Gooko", "2026-12-03");
  assert.match(brief, /^Today is 2026-12-03\./);
  assert.match(brief, /<user-profile>/);
  assert.match(brief, /pending confirmation/);
  assert.match(brief, /convert relative dates/);
  assert.match(brief, /recall_history/);
  assert.match(brief, /one plain line only/i);
  assert.ok(brief.includes(MEMORY_WORTH));
  assert.match(brief, /date is still ahead[^\n]*leave its line in memory\/conversation-notes\.md until the date has passed/, "a plan ahead is not dropped");
  assert.match(brief, /with the indented lines under it/);
  assert.match(brief, /Prune as you go/);
  assert.match(brief, /at most a fifth/);
  assert.match(brief, /in what you write into a topic file, convert relative dates/, "not in a note that stays in the notes");
  assert.match(brief, /A line you leave there stays exactly as it was written/);
  assert.match(brief, /merged, shipped, deployed, sent or handed to a session/);
  assert.match(brief, /cut it down to that, keeping its wording/);
  assert.match(brief, /repeat or are superseded by <user-profile>[^\n]*narrower exceptions/);
  assert.doesNotMatch(brief, /Never delete an existing fact/);
  const work = scratch("dream-msg");
  assert.doesNotMatch(dreamMessage(work, ["- 2026-12-03 x"], ["- 2026-12-03 x"], "   "), /<user-profile>/);
  assert.match(dreamMessage(work, ["- 2026-12-03 x"], ["- 2026-12-03 x"], "Name: Alex"), /<user-profile>[\s\S]*Name: Alex/);
});

test("a pass is shown the messages the new notes cite, and the topic files over budget", () => {
  const root = scratch("dream-sources");
  const store = testStore(join(root, "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const at = Date.UTC(2026, 11, 14, 4, 0, 0);
  const said = (id: string, role: string, text: string, ms: number) => ({
    id,
    type: "message",
    timestamp: new Date(ms).toISOString(),
    message: { role, content: [{ type: "text", text }], ...(role === "assistant" ? { stopReason: "stop" } : {}) },
  });
  store.appendEntries(TEST_MAIN, [
    said("u1", "user", "把周报页同步停了吧", at),
    said("a1", "assistant", `周报页同步：已经停了。${"配置还在。".repeat(400)}`, at + 1000),
    said("u2", "user", "unrelated", at + 2000),
  ]);
  const [u1, a1, u2] = store.entries(TEST_MAIN, 10).map((e) => e.seq);
  const entryAt = (seq: number) => store.entriesAround(TEST_MAIN, seq, 0, 0).entries.find((e) => e.seq === seq);
  const sources = noteSources(
    [`- 2026-12-14 周报页同步已停 [#${a1}, #${u1}]`, "- 2026-12-14 no mark", "- 2026-12-14 gone [#999]", `- 2026-12-14 PR (#${u2}) is not a source`],
    entryAt,
  );
  const lines = sources.split("\n");
  assert.equal(lines.length, 2);
  assert.equal(lines[0], `#${u1} 2026-12-14 person: 把周报页同步停了吧`);
  assert.match(lines[1]!, new RegExp(`^#${a1} 2026-12-14 assistant: 周报页同步：已经停了。`));
  assert.ok(lines[1]!.length < 1600, "a long message is cut");
  assert.equal(noteSources(["- 2026-12-14 x [#999]"], entryAt), "");
  assert.equal(noteSources([`- 2026-12-14 x [#${u1}, #${a1}]`], entryAt, 1200), lines[0], "what does not fit is left out, the rest still shown");
  const peer = { seq: 5, entry: said("p", "user", "部署好了", at), origin: "assistant:assistant_u_ops" };
  const routine = { seq: 6, entry: said("r", "user", "跑日报", at), origin: "system" };
  const others = (seq: number) => [peer, routine].find((e) => e.seq === seq);
  assert.equal(noteSources(["- x [#5, #6]"], others), "#5 2026-12-14 another assistant: 部署好了", "another assistant is not the person; a routine is nobody");

  const work = scratch("dream-sources-work");
  write(work, "memory/big.md", `# Big\n\n${"- a lasting fact\n".repeat(900)}`);
  write(work, "memory/small.md", "# Small\n\n- one\n");
  const message = dreamMessage(work, ["- 2026-12-14 x"], ["- 2026-12-14 x"], undefined, undefined, sources);
  assert.match(message, /<sources>\n[^\n]*\n#\d+ 2026-12-14 person: 把周报页同步停了吧/);
  assert.match(message, /<over-budget>\nmemory\/big\.md \([\d,]+\)\n<\/over-budget>/);
  assert.doesNotMatch(dreamMessage(work, [], [], undefined, undefined, ""), /<sources>/);
  const brief = dreamBrief("Gooko", "2026-12-14");
  assert.match(brief, /Check a note against its sources before you fold it/);
  assert.match(brief, /keep its marks at the end of that fact/);
  assert.match(brief, /should not grow by folding/);
  store.close();
});

test("a pass sees the topic files whole while they are small, else their index", () => {
  const work = scratch("dream-files");
  write(work, "memory/preferences.md", "# 偏好\n\n- 2026-11-01 回复要简短\n");
  write(work, "memory/projects/acme.md", "# Acme\n\n- 部署在 host.local\n");
  write(work, "memory/conversation-notes.md", "# 对话里记下的事\n\n- 2026-12-03 x\n");
  const whole = memoryFilesBlock(work);
  assert.match(whole, /<file path="memory\/preferences.md">\n# 偏好\n\n- 2026-11-01 回复要简短\n<\/file>/);
  assert.match(whole, /<file path="memory\/projects\/acme.md">[\s\S]*host\.local/);
  assert.doesNotMatch(whole, /conversation-notes|2026-12-03 x/);
  const index = memoryFilesBlock(work, 20);
  assert.match(index, /read the files a note could belong to/);
  assert.doesNotMatch(index, /<file |回复要简短/);
  assert.match(memoryFilesBlock(scratch("dream-files-none")), /\(none yet\)/);
});

test("nothing is applied when the files changed meanwhile or the result fails its checks", async () => {
  const conflict = dreamSetup("dream-conflict", async (job) => {
    write(job.workDir, "memory/preferences.md", "# 偏好\n\n- 2026-11-01 回复要简短\n- 2026-12-01 偏好深色主题\n");
    write(job.workDir, "memory/conversation-notes.md", "# 对话里记下的事\n");
    write(conflict.gooko, "memory/preferences.md", "# 偏好\n\n- 2026-11-01 回复要简短\n- 2026-12-02 不要表情\n");
    return { ok: true };
  });
  conflict.runner.start(conflict.store.conversation(TEST_MAIN)!);
  await conflict.runner.whenIdle();
  assert.match(read(conflict.gooko, "memory/preferences.md"), /不要表情/);
  assert.equal(read(conflict.gooko, "memory/conversation-notes.md"), NOTES);
  assert.equal(readSeen(conflict.gooko).size, 0);
  assert.match(conflict.reports[0]!, /本次未能整理记忆：整理时 memory\/preferences\.md 被改过/);

  const lossy = dreamSetup("dream-lossy", async (job) => {
    write(job.workDir, "memory/preferences.md", "# 偏好\n");
    write(job.workDir, "memory/big.md", "# 新\n- x\n");
    return { ok: true };
  });
  write(lossy.gooko, "memory/preferences.md", `# 偏好\n${Array.from({ length: 10 }, (_, i) => `- 偏好 ${i}`).join("\n")}\n`);
  lossy.runner.start(lossy.store.conversation(TEST_MAIN)!);
  await lossy.runner.whenIdle();
  assert.match(lossy.reports[0]!, /没有采用这次整理：memory\/preferences\.md 从 10 行删到了 0 行/);
  assert.ok(!existsSync(join(lossy.gooko, "memory/big.md")));

  // A conversation that stays busy keeps its files.
  const busy = dreamSetup(
    "dream-busy",
    async (job) => {
      write(job.workDir, "memory/conversation-notes.md", "# 对话里记下的事\n");
      return { ok: true };
    },
    () => true,
  );
  busy.runner.start(busy.store.conversation(TEST_MAIN)!);
  await busy.runner.whenIdle();
  assert.equal(read(busy.gooko, "memory/conversation-notes.md"), NOTES);
  assert.match(busy.reports[0]!, /对话仍在进行中/);
  // A ledger that is not a plain file: checked before anything is written.
  const odd = dreamSetup("dream-odd", async (job) => {
    write(job.workDir, "memory/preferences.md", "# 偏好\n\n- 2026-11-01 回复要简短\n- 2026-12-01 偏好深色主题\n");
    write(job.workDir, "memory/conversation-notes.md", "# 对话里记下的事\n");
    return { ok: true };
  });
  mkdirSync(join(odd.gooko, "memory/.notes-seen"));
  odd.runner.start(odd.store.conversation(TEST_MAIN)!);
  await odd.runner.whenIdle();
  assert.equal(read(odd.gooko, "memory/preferences.md"), "# 偏好\n\n- 2026-11-01 回复要简短\n");
  assert.equal(read(odd.gooko, "memory/conversation-notes.md"), NOTES);
  assert.match(odd.reports[0]!, /memory\/\.notes-seen 不是普通的文件或文件夹/);
  for (const s of [conflict.store, lossy.store, busy.store, odd.store]) s.close();
});

test("passes start on their own once a night; the third failure in a row leaves a note", async () => {
  const started: string[] = [];
  const ctx = dreamSetup("dream-tick", async (job) => {
    started.push(job.conversation.id);
    return { ok: false, error: "模型不可用" };
  });
  const night = new Date();
  night.setDate(night.getDate() + 1);
  night.setHours(5, 0, 0, 0);
  const day = 86_400_000;
  for (const at of [night.getTime(), night.getTime() + 3_600_000, night.getTime() + day, night.getTime() + 2 * day]) {
    ctx.runner.tick(at);
    await ctx.runner.whenIdle();
  }
  assert.deepEqual(started, [TEST_MAIN, TEST_MAIN, TEST_MAIN], "once a night; the assistant has no notes");
  assert.equal(ctx.notes.length, 1);
  assert.match(ctx.notes[0]!, /Failed 3 times in a row; the last time: 模型不可用/);
  assert.equal(ctx.reports.length, 0, "automatic passes are silent");
  assert.equal(read(ctx.gooko, "memory/conversation-notes.md"), NOTES);
  ctx.store.close();
});

// What happened on a live home (2026-12-12): the pass kept a reminder in the notes but converted its "in two days" to a
// date and cut off its second half. The whole pass was refused, nothing said so, and the next pass dropped the reminder.
test("a note the pass rewrote stays as it was written, and the pass still counts; a failed pass is in the log", async () => {
  const kept =
    "- 2026-12-12 Alice：sitemap 已提交到搜索后台（刚提交显示抓取失败，查过文件正常，让她等一两天，两天后还不行再截图），并请求收录首页。另一个搜索引擎部署后自动通知。";
  const rewritten =
    "- 2026-12-12 Alice：sitemap 已提交到搜索后台（刚提交显示抓取失败，查过文件正常，让她等一两天，约 2026-12-14 还不行再截图），并请求收录首页。";
  const other = "- 2026-12-12 部署会整体替换站点目录，要长期留在站点根的文件必须进仓库";
  const notes = `# N\n\n## 2026-12-12\n\n${kept}\n${other}\n`;
  const traced = takenNotes(notes, `${rewritten}\n`);
  assert.ok("taken" in traced, JSON.stringify(traced));
  assert.deepEqual([...traced.taken], [noteKey(other)], "the rewritten note is left, the other one taken");
  assert.equal(traced.left, 1);
  // A line that is nobody's, or could be either of two notes, is still refused.
  assert.match(JSON.stringify(takenNotes(notes, "- 2026-12-12 记得给构建机做清理，顺便把日志盘的旧文件删掉\n")), /被改写了/);
  const twins = "# N\n- 2026-12-12 每周五下午三点和 Alice 对一次账目明细\n- 2026-12-12 每周五下午三点和 Bob 对一次账目明细\n";
  assert.match(JSON.stringify(takenNotes(twins, "- 2026-12-12 每周五下午三点对一次账目明细\n")), /被改写了/);
  // Two notes merged into one line: taking it for the longer one would lose the other, so the pass is refused.
  const short = "- 2026-12-12 Bob 下周三来取测试机";
  assert.match(JSON.stringify(takenNotes(`# N\n${kept}\n${short}\n`, `${rewritten.replace(/。$/, "；Bob 下周三来取测试机。")}\n`)), /被改写了/);
  // A converted date is not what a note is told by: the line left is the short reminder, not the note that names that day.
  const launch = "- 2026-12-12 上线改到 2026-12-14 晚上十点";
  assert.match(JSON.stringify(takenNotes(`# N\n${launch}\n- 2026-12-12 后天复盘\n`, "- 2026-12-12 2026-12-14 复盘\n")), /被改写了/);
  // A few words shared with a long note do not make a short line that note.
  assert.match(JSON.stringify(takenNotes(notes, "- 2026-12-12 sitemap 已提交到搜索后台\n")), /被改写了/);
  // The same note written down twice is still one note.
  const twice = takenNotes(`# N\n\n## 2026-12-11\n\n${kept}\n\n## 2026-12-12\n\n${kept}\n${other}\n`, `${rewritten}\n`);
  assert.ok("taken" in twice && twice.left === 1 && twice.taken.size === 1, JSON.stringify(twice));

  const errors = mock.method(console, "error", () => undefined);
  try {
    const ctx = dreamSetup("dream-rewrite", async (job) => {
      write(job.workDir, "memory/preferences.md", "# 偏好\n\n- 2026-11-01 回复要简短\n- 2026-12-12 要长期留在站点根的文件必须进仓库\n");
      write(job.workDir, "memory/conversation-notes.md", `${rewritten}\n`);
      return { ok: true, reply: "folded 1, left 1" };
    });
    write(ctx.gooko, "memory/conversation-notes.md", notes);
    ctx.runner.start(ctx.store.conversation(TEST_MAIN)!);
    await ctx.runner.whenIdle();
    assert.deepEqual(ctx.reports, ["记忆整理完成：处理了 1 条笔记，更新了 preferences.md，保留 1 条"]);
    assert.equal(read(ctx.gooko, "memory/conversation-notes.md"), `# N\n\n## 2026-12-12\n\n${kept}\n`, "in its own words, not the pass's");
    assert.match(read(ctx.gooko, "memory/preferences.md"), /必须进仓库/);
    assert.equal(errors.mock.callCount(), 0);
    ctx.store.close();

    // An automatic pass that fails tells the person nothing, so it has to be in the log, the first time already.
    const failing = dreamSetup("dream-failure-log", async () => ({ ok: false, error: "模型不可用" }));
    const night = new Date();
    night.setDate(night.getDate() + 1);
    night.setHours(5, 0, 0, 0);
    failing.runner.tick(night.getTime());
    await failing.runner.whenIdle();
    assert.equal(failing.reports.length + failing.notes.length, 0);
    assert.equal(errors.mock.callCount(), 1);
    assert.match(
      String(errors.mock.calls[0]?.arguments[0]),
      new RegExp(`memory tidy-up of ${TEST_MAIN} \\(run-dream-[0-9a-f]{8}\\) failed \\(1 in a row\\): 模型不可用`),
    );
    failing.store.close();
  } finally {
    errors.mock.restore();
  }
});

test("memory over its budget: a pass is given one file to prune, a different one each time, also on a night without notes", async () => {
  const lines = (count: number, text: string) => Array.from({ length: count }, (_, i) => `- 2026-11-01 ${text} ${i}`).join("\n");
  const big = `# 站点\n\n${lines(400, "PR 合并了，派了新会话接着做下一步")}\n`;
  const bigger = `# 运维\n\n${lines(500, "上线了一版，状态正常，接着做下一步")}\n`;
  const small = "# 偏好\n\n- 2026-11-01 回复要简短\n";
  assert.ok(big.length > 12_000 && bigger.length > big.length);
  const files = new Map([
    ["memory/site.md", big],
    ["memory/ops.md", bigger],
    ["memory/preferences.md", small],
    ["memory/conversation-notes.md", `# N\n${lines(2000, "笔记不算")}\n`],
  ]);
  assert.equal(pruneFocus(new Map([["memory/preferences.md", small]]), {}), undefined, "within budget");
  assert.deepEqual(pruneFocus(files, {}), { path: "memory/ops.md", chars: bigger.length }, "the largest first");
  const hashOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
  // A pass pruned ops.md (no hash: it is up again in its turn), so the other one comes first; then ops.md again.
  assert.equal(pruneFocus(files, { "memory/ops.md": { at: 1, hash: "" } })?.path, "memory/site.md", "then the one not pruned yet");
  assert.equal(pruneFocus(files, { "memory/ops.md": { at: 1, hash: "" }, "memory/site.md": { at: 2, hash: "" } })?.path, "memory/ops.md", "in turns");
  // A pass that took nothing out of a file settles it, until it changes.
  const settled = { "memory/ops.md": { at: 3, hash: hashOf(bigger) }, "memory/site.md": { at: 2, hash: hashOf(big) } };
  assert.equal(pruneFocus(files, settled), undefined, "nothing changed since: settled");
  assert.equal(
    pruneFocus(new Map([...files, ["memory/ops.md", `${bigger}- 2026-12-01 新的一行\n`]]), settled)?.path,
    "memory/ops.md",
    "a file that changed is up again",
  );
  // …once it has rested a week: a file of lasting facts over the budget is not gone through every night it gets a note.
  const week = 7 * 86_400_000;
  const rested = { "memory/ops.md": { at: 1_000_000, hash: hashOf(bigger) }, "memory/site.md": { at: 1_000_000, hash: hashOf(big) } };
  const grown = new Map([...files, ["memory/ops.md", `${bigger}- 2026-12-01 新的一行\n`]]);
  assert.equal(pruneFocus(grown, rested, 1_000_000 + week - 1), undefined);
  assert.equal(pruneFocus(grown, rested, 1_000_000 + week)?.path, "memory/ops.md");
  // Many files, each within its budget, are left alone however much they are together: lasting facts, not a work log.
  const medium = (name: string) => [`memory/${name}.md`, `# ${name}\n\n${lines(220, "一条还算长的稳定事实，写得比较详细")}\n`] as const;
  const many = new Map(Array.from({ length: 12 }, (_, i) => medium(`topic-${i}`)));
  assert.ok([...many.values()].reduce((sum, text) => sum + text.length, 0) > 80_000 && [...many.values()].every((text) => text.length < 12_000));
  assert.equal(pruneFocus(many, {}), undefined);

  const at = (h: number) => new Date(2026, 11, 2, h).getTime();
  assert.equal(
    dreamDue(0, undefined, at(5), () => true),
    true,
    "a night pass only to prune",
  );
  assert.equal(
    dreamDue(0, at(4), at(17), () => true),
    false,
    "only at night, never as a backlog",
  );

  const work = scratch("dream-focus-files");
  write(work, "memory/site.md", big);
  write(work, "memory/preferences.md", small);
  const focused = dreamMessage(work, [], [], undefined, { path: "memory/site.md", chars: big.length });
  assert.match(focused, /<new-notes>\n\(none this time\)\n<\/new-notes>/);
  assert.match(focused, /<prune-focus>\nmemory\/site\.md has grown to [\d,]+ characters; a topic file should stay under 12,000\./);
  assert.match(focused, /go through memory\/site\.md from its first line to its last/);
  assert.match(focused, /with a line that settled something also the earlier lines that were still waiting for it/);
  assert.doesNotMatch(dreamMessage(work, ["- 2026-12-03 x"], ["- 2026-12-03 x"]), /prune-focus/);
  const index = memoryFilesBlock(work, 20, "memory/site.md");
  assert.match(
    index,
    /read the files a note could belong to[\s\S]*<file path="memory\/site\.md">\n# 站点/,
    "past the limit the file to prune is still shown whole",
  );
  assert.doesNotMatch(index, /回复要简短/);

  const jobs: DreamJob[] = [];
  const ctx = dreamSetup("dream-prune", async (job) => {
    jobs.push(job);
    // The first night it prunes; later it finds nothing more to take out.
    if (jobs.length === 1) write(job.workDir, "memory/site.md", read(job.workDir, "memory/site.md").replace(/^- .* 3\n/m, ""));
    return { ok: true, reply: "folded 0, dropped 0, pruned 1, left 0 (site.md)" };
  });
  write(ctx.gooko, "memory/site.md", big);
  write(ctx.gooko, "memory/conversation-notes.md", "# N\n");
  const night = new Date();
  night.setDate(night.getDate() + 1);
  night.setHours(5, 0, 0, 0);
  const day = 86_400_000;
  for (const n of [0, 1, 2]) {
    ctx.runner.tick(night.getTime() + n * day);
    await ctx.runner.whenIdle();
  }
  assert.equal(jobs.length, 2, "pruned the first night, found nothing more the second, settled the third");
  assert.ok(!existsSync(join(ctx.gooko, "memory/.notes-seen")), "no notes: no ledger of them written");
  assert.deepEqual(jobs[0]?.focus, { path: "memory/site.md", chars: big.length });
  assert.match(jobs[0]?.message ?? "", /<prune-focus>\nmemory\/site\.md has grown/);
  assert.equal(read(ctx.gooko, "memory/site.md").split("\n").length, big.split("\n").length - 1);
  assert.equal(git(ctx.gooko, "log", "-1", "--format=%s"), "gooko: dream: 0 notes, 1 files — folded 0, dropped 0, pruned 1, left 0 (site.md)");
  assert.equal(ctx.reports.length + ctx.notes.length, 0, "silent, like any automatic pass");
  // Asked for by hand with nothing new: there is still nothing to do.
  assert.match(ctx.runner.start(ctx.store.conversation(TEST_MAIN)!), /没有需要整理的记忆笔记/);
  // The conversation writes to the file: it rests a week from the pass that settled it, then is up again.
  write(ctx.gooko, "memory/site.md", `${read(ctx.gooko, "memory/site.md")}- 2026-12-03 又合并了一个 PR\n`);
  for (const n of [3, 7]) {
    ctx.runner.tick(night.getTime() + n * day);
    await ctx.runner.whenIdle();
  }
  assert.equal(jobs.length, 2, "resting");
  ctx.runner.tick(night.getTime() + 8 * day);
  await ctx.runner.whenIdle();
  assert.equal(jobs.length, 3);
  assert.equal(jobs[2]?.focus?.path, "memory/site.md");
  ctx.store.close();

  // Asked for by hand, a pass prunes without any notes, whatever the time; a refused one moves the turn on.
  const asked: DreamJob[] = [];
  const errors = mock.method(console, "error", () => undefined);
  try {
    const hand = dreamSetup("dream-prune-asked", async (job) => {
      asked.push(job);
      // The first one cuts the file too far and is refused.
      if (asked.length === 1) write(job.workDir, job.focus?.path ?? "", "# 运维\n");
      return { ok: true };
    });
    write(hand.gooko, "memory/site.md", big);
    write(hand.gooko, "memory/ops.md", bigger);
    write(hand.gooko, "memory/conversation-notes.md", "# N\n");
    for (const expected of ["memory/ops.md", "memory/site.md"]) {
      assert.match(hand.runner.start(hand.store.conversation(TEST_MAIN)!), /开始整理/);
      await hand.runner.whenIdle();
      assert.equal(asked.at(-1)?.focus?.path, expected);
    }
    assert.match(hand.reports[0] ?? "", /没有采用这次整理：memory\/ops\.md 从 500 行删到了 0 行/);
    assert.equal(hand.reports[1], "记忆整理完成：处理了 0 条笔记");
    assert.equal(read(hand.gooko, "memory/ops.md"), bigger);
    hand.store.close();
  } finally {
    errors.mock.restore();
  }

  // Late in the morning the first pass of the day only folds: the conversation is likely at work on those files.
  const late: DreamJob[] = [];
  const morning = dreamSetup("dream-prune-late", async (job) => {
    late.push(job);
    return { ok: true };
  });
  write(morning.gooko, "memory/site.md", big);
  morning.runner.tick(night.getTime() + 5 * 3_600_000);
  await morning.runner.whenIdle();
  assert.equal(late.length, 1, "it has notes to fold");
  assert.equal(late[0]?.focus, undefined);
  write(morning.gooko, "memory/conversation-notes.md", "# N\n");
  morning.runner.tick(night.getTime() + day + 5 * 3_600_000);
  await morning.runner.whenIdle();
  assert.equal(late.length, 1, "and without notes there is no pass at 10:00");
  morning.store.close();

  // A backlog of notes by day is only folded: pruning takes minutes, and the conversation writes to that file by day.
  const byDay: DreamJob[] = [];
  const day2 = dreamSetup("dream-prune-day", async (job) => {
    byDay.push(job);
    return { ok: true };
  });
  write(day2.gooko, "memory/site.md", big);
  write(day2.gooko, "memory/conversation-notes.md", `# N\n${lines(30, "白天放下的笔记")}\n`);
  day2.store.kvSet(`dream:at:${TEST_MAIN}`, String(night.getTime() - 30 * 60_000));
  day2.runner.tick(night.getTime() + 12 * 3_600_000);
  await day2.runner.whenIdle();
  assert.equal(byDay.length, 1);
  assert.equal(byDay[0]?.focus, undefined);
  assert.doesNotMatch(byDay[0]?.message ?? "", /prune-focus/);
  day2.store.close();
});

test("a pass's file tools stay in its copy", () => {
  const cwd = scratch("dream-guard");
  for (const path of ["memory/a.md", "./memory", undefined, "@memory/a.md", join(cwd, "memory/a.md")]) assert.equal(insideCwd(cwd, path), true, String(path));
  for (const path of ["../x.md", "/etc/hosts", "~/x.md", "memory/../../x.md", join(cwd, "..", "x")]) assert.equal(insideCwd(cwd, path), false, path);
  type Handler = (event: { toolName: string; input: unknown }, ctx: { cwd: string }) => unknown;
  let handler: Handler | undefined;
  confineToCwd({ on: (_: string, h: Handler) => (handler = h) } as never);
  assert.equal(handler!({ toolName: "write", input: { path: "memory/a.md" } }, { cwd }), undefined);
  assert.deepEqual(Object.keys(handler!({ toolName: "write", input: { path: "/tmp/x" } }, { cwd }) as object), ["block", "reason"]);
  assert.ok(handler!({ toolName: "bash", input: { command: "ls" } }, { cwd }), "any other tool is refused");
});

test("a linked memory/ is not searched, and reports wait in the store until shown", () => {
  const { root, store, gooko, home } = setup("memory-link");
  write(join(root, "elsewhere"), "memory/secret.md", "# 别人的\n\n- 备份脚本在共享盘里\n");
  mkdirSync(gooko, { recursive: true });
  symlinkSync(join(root, "elsewhere", "memory"), join(gooko, "memory"));
  assert.equal(recallHistory(store, store.conversation(TEST_MAIN)!, { query: "共享盘" }).memories.length, 0);

  let asked = 0;
  const runner = new DreamRunner({
    home,
    store,
    host: { isBusy: () => false, command: async () => ({ t: "ack", key: "", status: "accepted" }), retire: async () => true },
    noteTo: () => undefined,
    report: () => asked++,
  });
  store.kvSet(`dream:reports:${TEST_MAIN}`, JSON.stringify(["记忆整理完了：处理了 1 条笔记。"]));
  runner.setHold(true);
  runner.setHold(false);
  assert.equal(asked, 1, "asked again after an update's hold");
  assert.deepEqual(runner.takeReports(TEST_MAIN), ["记忆整理完了：处理了 1 条笔记。"]);
  assert.deepEqual(runner.takeReports(TEST_MAIN), []);
  store.kvSet(`dream:reports:${TEST_MAIN}`, JSON.stringify(["记忆这次没有整理：中途停了。笔记都还在。"]));
  runner.tick();
  assert.equal(asked, 2, "and every few minutes, in case a retiring child dropped the ask");
  store.close();
});

test("a pass waits for the commit after the conversation's turn, and a pass that changes nothing commits nothing", async () => {
  // The turn that just ended queued its `git add -A`; the pass's files must not end up in that commit.
  let passes = 0;
  const { gooko, runner, reports, store } = dreamSetup("dream-commit", async (job) => {
    if (passes++ > 0) return { ok: true };
    write(job.workDir, "memory/preferences.md", "# 偏好\n\n- 2026-11-01 回复要简短\n- 2026-12-01 偏好深色主题\n");
    write(gooko, "USER.md", "# 用户\n");
    void commitAssistantHome(gooko, "conversation");
    return { ok: true };
  });
  git(gooko, "add", "-A");
  git(gooko, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  runner.start(store.conversation(TEST_MAIN)!);
  await runner.whenIdle();
  assert.equal(git(gooko, "log", "-1", "--format=%s", "--", "USER.md"), "gooko: conversation");
  assert.match(git(gooko, "log", "-1", "--format=%s", "--", "memory/preferences.md"), /^gooko: dream: /);
  assert.match(reports[0]!, /^记忆整理完成/);

  // Again: every note seen, the model leaves them all, nothing to write. Another change in the home stays uncommitted.
  write(gooko, "SOUL.md", "# 我\n");
  const head = git(gooko, "rev-parse", "HEAD");
  runner.start(store.conversation(TEST_MAIN)!);
  await runner.whenIdle();
  assert.equal(reports[1], "记忆整理完成：处理了 0 条笔记，保留 3 条");
  assert.equal(git(gooko, "rev-parse", "HEAD"), head);
  assert.match(git(gooko, "status", "--porcelain"), /SOUL\.md/);
  assert.equal(store.kvGet(`dream:failures:${TEST_MAIN}`), "0");
  store.close();
});

test("a deleted assistant's memory leaves the index", () => {
  const { root, store, helper, helperId } = setup("memory-forget");
  write(helper, "memory/budget.md", "# 团队预算\n\n- 每月云服务预算上限 3000 元\n");
  const helperRow = store.conversation(helperId)!;
  assert.equal(recallHistory(store, helperRow, { query: "预算" }).memories.length, 1);
  store.memory.forget(helperId);
  const db = new DatabaseSync(join(root, "app.sqlite"));
  const count = (table: string) => (db.prepare(`SELECT count(*) AS n FROM ${table} WHERE conversation_id = ?`).get(helperId) as { n: number }).n;
  assert.deepEqual([count("memory_files"), count("memory_chunks")], [0, 0]);
  db.close();
  store.close();
});

test("too few chunks with every word: the ones with most of the same pairs follow, marked partial", () => {
  const { root, store, gooko } = setup("memory-loose");
  write(
    gooko,
    "memory/misc.md",
    "# 杂事\n\n- 证书 2027-03 到期\n\n- 域名下个月到期，有过期风险\n\n- 下周迁移数据库\n\n- 证书和续费都办好了\n\n- ＡＰＩ 额度 ２０２７ 年\n",
  );
  const row = store.conversation(TEST_MAIN)!;
  const recall = (query: string) => recallHistory(store, row, { query }).memories;
  // `证书到期` asks for the pair 书到, which the note does not have; two of its three pairs are enough, one is not.
  assert.deepEqual(
    recall("证书到期").map((m) => [m.text, m.partial ?? false]),
    [["- 证书 2027-03 到期", true]],
  );
  // Ones with every word first.
  assert.deepEqual(
    recall("证书，续费").map((m) => [m.text, m.partial ?? false]),
    [
      ["- 证书和续费都办好了", false],
      ["- 证书 2027-03 到期", true],
    ],
  );
  assert.equal(recall("api 2027")[0]?.text, "- ＡＰＩ 额度 ２０２７ 年");
  store.close();

  // An index built with older tokens is emptied once and rebuilt from the files.
  const db = new DatabaseSync(join(root, "app.sqlite"));
  db.prepare("UPDATE kv SET v = '1' WHERE k = 'memory_index_version'").run();
  db.close();
  const again = testStore(join(root, "app.sqlite"));
  const check = new DatabaseSync(join(root, "app.sqlite"));
  assert.equal((check.prepare("SELECT count(*) AS n FROM memory_chunks").get() as { n: number }).n, 0);
  check.close();
  assert.equal(recallHistory(again, again.conversation(TEST_MAIN)!, { query: "续费" }).memories.length, 1);
  again.close();
});

test("a source mark is not part of a note's words: dedupe, the seen ledger and tracing a rewritten note ignore it", () => {
  assert.equal(noteKey("- 2026-12-14 周报页同步已停 [#815]"), noteKey("- 2026-12-14 周报页同步已停"));
  assert.notEqual(noteKey("- 2026-12-14 PR (#815) merged"), noteKey("- 2026-12-14 PR merged"));
  const root = scratch("dream-mark-keys");
  assert.equal(saveRemembered(root, ["- 2026-12-14 周报页同步已停 [#815]", "- 2026-12-14 周报页同步已停 [#820]"], "2026-12-14"), 1);
  assert.equal(saveRemembered(root, ["- 2026-12-14 周报页同步已停"], "2026-12-14"), 0, "a compaction's unmarked copy is not added again");

  const before =
    "# N\n\n## 2026-12-14\n\n- 2026-12-14 两天后和 Alice 一起复盘灰度发布的数据 [#8638, #8646]\n- 2026-12-14 别忘了周五下午发周报 [#8638, #8646]\n";
  // The pass converted a date in the first note it left: it is still traced to that note alone, not refused.
  const left = takenNotes(before, "# N\n\n## 2026-12-14\n\n- 2026-12-14 2026-12-16 和 Alice 一起复盘灰度发布的数据 [#8638, #8646]\n");
  assert.ok(!("en" in left));
  assert.equal(left.left, 1);
  assert.deepEqual([...left.taken], [noteKey("- 2026-12-14 别忘了周五下午发周报")]);
});

test("a pass is shown the messages its new notes cite", async () => {
  let sawMessage = "";
  const { gooko, runner, store } = dreamSetup("dream-sources-run", async (job) => {
    sawMessage = job.message;
    return { ok: true, reply: "left all" };
  });
  const said = {
    id: "u1",
    type: "message",
    timestamp: new Date(Date.now() - 3600_000).toISOString(),
    message: { role: "user", content: [{ type: "text", text: "每月底轮换密钥，别忘了" }] },
  };
  store.appendEntries(TEST_MAIN, [said]);
  const seq = store.entries(TEST_MAIN, 5).at(-1)!.seq;
  saveRemembered(gooko, [`- 2026-12-01 每月底轮换密钥 [#${seq}]`], "2026-12-01");
  runner.start(store.conversation(TEST_MAIN)!);
  await runner.whenIdle();
  assert.match(sawMessage, new RegExp(`<sources>\\n[^\\n]*\\n#${seq} \\d{4}-\\d{2}-\\d{2} person: 每月底轮换密钥，别忘了\\n</sources>`));
});
