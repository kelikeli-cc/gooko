// How a person's tasks are listed on every app (src/shared/task-view.ts): their order, what a row says and the numbers
// beside "For you". The apps show this as it comes (test/desktop-tasks.test.ts, apps/ios/GookoTests/TaskTests.swift).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TaskAttention, TaskReason } from "../src/protocol.ts";
import { prToneOf } from "../src/shared/pr-tone.ts";
import { byPlace, type TaskFacts, taskCountsOf, taskView } from "../src/shared/task-view.ts";

const task = (attention: TaskAttention, reason: TaskReason, extra: Partial<TaskFacts> = {}): TaskFacts => ({
  id: "t",
  userId: "u1",
  list: "main_u1",
  title: "T",
  attention,
  reason,
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

test("tasks come by where they stand, then the latest first: by when it was set aside, or done, for those", () => {
  const tasks = [
    task("done", "done", { id: "done-early", doneAt: 5, updatedAt: 90 }),
    task("done", "done", { id: "done-late", doneAt: 6, updatedAt: 6 }),
    // Written to after it was set aside: it keeps its place.
    task("parked", "parked", { id: "parked-early", parkedAt: 10, updatedAt: 99 }),
    task("parked", "parked", { id: "parked-late", parkedAt: 20, updatedAt: 20 }),
    task("quiet", "idle", { id: "quiet", updatedAt: 98 }),
    task("running", "running", { id: "running", updatedAt: 1 }),
    task("news", "reply", { id: "news", updatedAt: 97 }),
    task("yours", "todo", { id: "yours-b", updatedAt: 3 }),
    task("yours", "ready", { id: "yours-a", updatedAt: 3 }),
    task("yours", "woke", { id: "yours-late", updatedAt: 4 }),
    task("blocked", "failed", { id: "blocked", updatedAt: 2 }),
  ];
  assert.deepEqual(
    tasks.sort(byPlace).map((x) => x.id),
    ["blocked", "yours-late", "yours-a", "yours-b", "news", "running", "quiet", "parked-late", "parked-early", "done-late", "done-early"],
  );
});

test("what waits on the person, stopped on them or their turn, is counted apart from new replies; nothing else is", () => {
  const tasks = [
    task("blocked", "question"),
    task("blocked", "failed"),
    task("yours", "todo"),
    task("yours", "woke"),
    task("news", "reply"),
    task("running", "running"),
    task("parked", "parked"),
    task("quiet", "idle"),
    task("done", "done"),
  ];
  assert.deepEqual(taskCountsOf(tasks), { waiting: 4, news: 1 });
  assert.deepEqual(taskCountsOf([]), { waiting: 0, news: 0 });
});

test("a row says what was said; its word stands in when nothing was, and leads where the line alone would not say why", () => {
  const row = (...args: Parameters<typeof task>) => taskView(task(...args)).row;
  assert.deepEqual(row("blocked", "question", { line: "Which timeout?" }), { line: "Which timeout?" });
  assert.deepEqual(row("blocked", "question"), { word: "question" });
  assert.deepEqual(row("blocked", "failed", { line: "Setup failed" }), { line: "Setup failed" });
  assert.deepEqual(row("yours", "todo", { line: "Look at the draft" }), { line: "Look at the draft" });
  assert.deepEqual(row("yours", "ready", { line: "PR #12 merged" }), { word: "ready", line: "PR #12 merged" });
  assert.deepEqual(row("yours", "woke"), { word: "woke" });
  assert.deepEqual(row("news", "reply", { line: "The comparison is done", summary: "Compare" }), { line: "The comparison is done" });
  assert.deepEqual(row("news", "reply", { summary: "Compare" }), { line: "Compare" });
  // Its mark says that it runs: the row says at what, unless something else keeps it busy.
  assert.deepEqual(row("running", "running", { activity: "running", summary: "Fix the export" }), { line: "Fix the export" });
  assert.deepEqual(row("running", "running", { activity: "running" }), { word: "running" });
  assert.deepEqual(row("running", "running", { activity: "jobs", summary: "Fix the export" }), { word: "jobs" });
  assert.deepEqual(row("running", "running", { activity: "handing_back", summary: "Fix the export" }), { word: "handing_back" });
  assert.deepEqual(row("quiet", "idle", { activity: "checks", summary: "Fix the export" }), { word: "checks" });
  assert.deepEqual(row("quiet", "idle", { line: "Waiting for Dana", summary: "Fix the export" }), { line: "Waiting for Dana" });
  assert.deepEqual(row("quiet", "idle"), {});
  assert.deepEqual(row("parked", "parked", { parkNote: "after lunch", line: "Look at it", parkUntil: 9 }), { line: "after lunch", until: 9 });
  assert.deepEqual(row("parked", "parked", { parkUntil: 9 }), { until: 9 });
  assert.deepEqual(row("parked", "parked"), { word: "parked" });
  assert.deepEqual(row("done", "done", { doneNote: "Shipped", summary: "Fix the export" }), { line: "Shipped" });
  assert.deepEqual(row("done", "done"), {});
});

test("a task's few words say what it is busy with or waits for, not only that it runs", () => {
  assert.equal(taskView(task("running", "running", { activity: "queued" })).word, "queued");
  assert.equal(taskView(task("quiet", "idle", { activity: "checks" })).word, "checks");
  assert.equal(taskView(task("quiet", "idle")).word, "idle");
  assert.equal(taskView(task("blocked", "question")).word, "question");
});

test("a pull request shows one state: merged or closed first, then its checks, then draft", () => {
  assert.equal(prToneOf({ state: "OPEN", draft: false }), "open");
  assert.equal(prToneOf({ state: "OPEN", draft: false, checks: "pass" }), "open");
  assert.equal(prToneOf({ state: "OPEN", draft: true }), "draft");
  assert.equal(prToneOf({ state: "OPEN", draft: true, checks: "fail" }), "failed");
  assert.equal(prToneOf({ state: "OPEN", draft: false, checks: "pending" }), "pending");
  assert.equal(prToneOf({ state: "CLOSED", draft: false, checks: "fail" }), "closed");
  assert.equal(prToneOf({ state: "merged", draft: false, checks: "pending" }), "merged");
  // As the search index keeps it.
  assert.equal(prToneOf({ state: "DRAFT" }), "draft");
});
