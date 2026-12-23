// What the server tidies up by itself: an assistant's
// task nothing moved on for a week is finished, a session of no open task is archived once its pull request is merged
// for a day, or after 30 silent days, a follow-up about a task writes what it found on it, and the app icon's count follows the
// tasks stopped on their person.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import type { ConversationInfo } from "../src/protocol.ts";
import type { PushNotifyEvent } from "../src/push/routing.ts";
import { handleRoutineDialog } from "../src/routines/dialog.ts";
import { saveRoutineSchedule, watchExpiredNote } from "../src/routines/run.ts";
import { AUTO_DONE_AFTER_MS, autoDone, MERGED_KEEP_MS, SESSION_SILENT_MS, sessionCleanup } from "../src/tasks/cleanup.ts";
import { taskInfoOf } from "../src/tasks/requests.ts";
import { DONE_BY_SERVER, localDay, type TaskStatus } from "../src/tasks/state.ts";
import { TaskWatch } from "../src/tasks/watch.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 17, 6);

const status = (attention: TaskStatus["attention"], reason: TaskStatus["reason"]) => ({ attention, reason }) as TaskStatus;
const open = (place: TaskStatus, extra: Partial<{ owner: "assistant" | "person"; updatedAt: number; doneAt: number; archivedAt: number }> = {}) => ({
  owner: "assistant" as const,
  doneAt: null,
  archivedAt: null,
  updatedAt: NOW - 8 * DAY,
  status: place,
  ...extra,
});

test("auto-complete: an assistant's quiet or ready task after 7 days; never with an open PR, the person's own, or one that needs them", () => {
  const still = { prOpen: false, lastActivity: NOW - 8 * DAY };
  // Quiet (idle, or no session) and ready to finish: finished once nothing moved for a week.
  assert.equal(autoDone(open(status("quiet", "idle")), still, NOW), true);
  assert.equal(autoDone(open(status("quiet", "no_session")), { prOpen: false }, NOW), true);
  assert.equal(autoDone(open(status("yours", "ready")), still, NOW), true);
  assert.equal(autoDone(open(status("quiet", "idle"), { updatedAt: NOW - AUTO_DONE_AFTER_MS }), { prOpen: false }, NOW), true, "exactly a week");
  // Something moved within the week: the task, or its session.
  assert.equal(autoDone(open(status("quiet", "idle"), { updatedAt: NOW - 6 * DAY }), still, NOW), false);
  assert.equal(autoDone(open(status("quiet", "idle")), { prOpen: false, lastActivity: NOW - DAY }, NOW), false);
  // Its pull request is still open (or a draft).
  assert.equal(autoDone(open(status("yours", "ready")), { ...still, prOpen: true }, NOW), false);
  // The person's own, or not open any more.
  assert.equal(autoDone(open(status("quiet", "mine"), { owner: "person" }), still, NOW), false);
  assert.equal(autoDone(open(status("quiet", "idle"), { owner: "person" }), still, NOW), false);
  assert.equal(autoDone(open(status("done", "done"), { doneAt: NOW - 9 * DAY }), still, NOW), false);
  assert.equal(autoDone(open(status("quiet", "idle"), { archivedAt: NOW - 9 * DAY }), still, NOW), false);
  // Never what needs its person or could still move: an unread reply, parked, a to-do, a park whose time came, stopped on them, running.
  for (const [attention, reason] of [
    ["news", "reply"],
    ["parked", "parked"],
    ["yours", "todo"],
    ["yours", "woke"],
    ["yours", "due"],
    ["blocked", "question"],
    ["blocked", "failed"],
    ["running", "running"],
  ] as const)
    assert.equal(autoDone(open(status(attention, reason)), still, NOW), false, `${attention}/${reason}`);
});

test("the one cleanup rule: a session of no open task goes a day after its pull request is merged or after 30 silent days", () => {
  const none = { open: false, merged: false };
  const merged = { open: false, merged: true };
  assert.equal(sessionCleanup({ ofOpenTask: false, prs: merged, lastActivity: NOW - MERGED_KEEP_MS }, NOW), "merged");
  // Its last word, or its task's end, is less than a day ago: its person may still go on in it.
  assert.equal(sessionCleanup({ ofOpenTask: false, prs: merged, lastActivity: NOW - DAY + 1 }, NOW), undefined);
  assert.equal(sessionCleanup({ ofOpenTask: false, prs: merged, lastActivity: NOW - 5 * DAY, lastMoved: NOW - DAY + 1 }, NOW), undefined);
  assert.equal(sessionCleanup({ ofOpenTask: false, prs: none, lastActivity: NOW - SESSION_SILENT_MS }, NOW), "silent");
  assert.equal(sessionCleanup({ ofOpenTask: false, prs: none, lastActivity: NOW - 29 * DAY }, NOW), undefined);
  // One with a pull request open is never archived by it, however long nobody wrote.
  assert.equal(sessionCleanup({ ofOpenTask: false, prs: { open: true, merged: false }, lastActivity: NOW - 90 * DAY }, NOW), undefined);
  // A session an open task stands on is never archived by it, merged or silent.
  assert.equal(sessionCleanup({ ofOpenTask: true, prs: merged, lastActivity: NOW - 90 * DAY }, NOW), undefined);
});

/** A store, a host whose facts the test sets, and a watch that archives by setting the status (and records how). */
function setup(name: string) {
  const root = scratch(name);
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const running = new Set<string>();
  const info = new Map<string, Partial<ConversationInfo>>();
  const host = { isRunning: (id: string) => running.has(id), conversationInfo: (id: string) => info.get(id), watchList: () => () => undefined };
  const archived: { id: string; deleteBranch: boolean }[] = [];
  const sent: PushNotifyEvent[] = [];
  const badge: string[] = [];
  const watch = new TaskWatch(
    home,
    store,
    host as never,
    (event) => sent.push(event),
    async (id: string, options?: { readonly deleteBranch?: boolean }) => {
      archived.push({ id, deleteBranch: options?.deleteBranch === true });
      store.setStatus(id, "archived");
    },
    { countBlockedTasks: () => undefined, syncBadge: (userId) => badge.push(userId) },
  );
  let seq = 0;
  /** A session, written in last `ago` ago (by its assistant). */
  const session = (id: string, ago = 0, options: { followUp?: boolean } = {}) => {
    store.upsertConversation({ id, kind: "session", cwd: root, title: id, userId: TEST_USER, origin: "gooko", ownerConversation: TEST_MAIN, ...options });
    const timestamp = new Date(Date.now() - ago).toISOString();
    const entry: { id: string } & Record<string, unknown> = {
      id: `e${++seq}`,
      type: "message",
      timestamp,
      message: { role: "assistant", content: [{ type: "text", text: "done" }] },
    };
    store.appendEntries(id, [entry]);
    return id;
  };
  /** Nothing moved on a task since `ago` ago. */
  const untouched = (id: string, ago: number) => store.tasks.update(id, { priority: store.tasks.get(id)!.priority }, Date.now() - ago);
  const settle = () => new Promise((done) => setImmediate(done));
  return { home, store, running, info, watch, tasks: watch.tasks, archived, sent, badge, session, untouched, settle };
}

test("the watch finishes a week-old quiet or ready task by itself, says nothing, marks it automatic, and a restored one stays", async () => {
  const { store, watch, tasks, info, running, sent, session, untouched, settle } = setup("cleanup-auto");
  const quiet = tasks.forSession(store.conversation(session("s-quiet", 8 * DAY))!);
  const ready = tasks.forSession(store.conversation(session("s-ready", 8 * DAY))!);
  tasks.turnEnded("s-ready", "合并 PR");
  info.set("s-ready", { pr: { number: 4, url: "https://example.com/pr/4", state: "MERGED", draft: false } });
  watch.sync();
  assert.equal(tasks.get(ready.id)?.status.reason, "ready");
  const withPr = tasks.forSession(store.conversation(session("s-pr", 8 * DAY))!);
  info.set("s-pr", { pr: { number: 5, url: "https://example.com/pr/5", state: "OPEN", draft: false } });
  const busy = tasks.forSession(store.conversation(session("s-busy", 8 * DAY))!);
  running.add("s-busy");
  const fresh = tasks.forSession(store.conversation(session("s-fresh", 2 * DAY))!);
  const todo = tasks.forSession(store.conversation(session("s-todo", 8 * DAY))!);
  tasks.update(todo.id, { needsKind: "review", needsText: "看看结论" });
  const parked = tasks.forSession(store.conversation(session("s-parked", 8 * DAY))!);
  tasks.park(parked.id, undefined, "下周再说");
  const unread = tasks.forSession(store.conversation(session("s-unread", 8 * DAY))!);
  store.setUnread("s-unread", true);
  const mine = tasks.create({ userId: TEST_USER, list: TEST_MAIN, title: "续签域名", owner: "person" });
  for (const task of [quiet, ready, withPr, busy, fresh, todo, parked, unread, mine]) untouched(task.id, 8 * DAY);
  untouched(fresh.id, 2 * DAY);
  // Ready by a merge: a day is enough.
  untouched(ready.id, DAY);
  watch.sync();
  const doneBy = (id: string) => tasks.get(id)?.doneBy ?? null;
  assert.deepEqual(
    [quiet, ready, withPr, busy, fresh, todo, parked, unread, mine].map((task) => doneBy(task.id)),
    [DONE_BY_SERVER, DONE_BY_SERVER, null, null, null, null, null, null, null],
  );
  assert.equal(taskInfoOf(tasks.get(quiet.id)!).auto, true);
  assert.equal(sent.length, 0, "finishing for its person tells them nothing");
  // Restored (「恢复」): it counts its week from there, so the next look leaves it.
  tasks.reopen(quiet.id);
  watch.sync();
  assert.equal(tasks.get(quiet.id)?.doneAt, null);
  // The ready one's session stays a day after it (its pull request was merged): the cleanup rule, below.
  await settle();
  assert.equal(store.conversation("s-ready")?.status, "ready");
  store.tasks.update(ready.id, { doneAt: Date.now() - DAY });
  watch.sync();
  await settle();
  assert.equal(store.conversation("s-ready")?.status, "archived");
  watch.stop();
  store.close();
});

test("cleanup: a finished task's session goes with its merged PR (branch too) or after 30 silent days; an open task's never; one running waits", async () => {
  const { store, watch, tasks, info, running, archived, session, settle } = setup("cleanup-sessions");
  const merged = tasks.forSession(store.conversation(session("s-merged", 2 * DAY))!);
  info.set("s-merged", { pr: { number: 7, url: "https://example.com/pr/7", state: "MERGED", draft: false } });
  const silent = tasks.forSession(store.conversation(session("s-silent", 31 * DAY))!);
  const recent = tasks.forSession(store.conversation(session("s-recent", 20 * DAY))!);
  // Open tasks: merged or silent, their sessions stay.
  const openMerged = tasks.forSession(store.conversation(session("s-open-merged", 40 * DAY))!);
  tasks.update(openMerged.id, { needsKind: "review", needsText: "合并后看一眼线上" });
  info.set("s-open-merged", { pr: { number: 8, url: "https://example.com/pr/8", state: "MERGED", draft: false } });
  // An assistant's look around (task "none") and a session from before tasks: no task at all, the same rule.
  session("s-none", 31 * DAY, { followUp: true });
  session("s-old", 45 * DAY);
  session("s-none-new", DAY, { followUp: true });
  // Finished, merged, but a turn still runs in it: it waits for the turn.
  const busy = tasks.forSession(store.conversation(session("s-busy", 2 * DAY))!);
  info.set("s-busy", { pr: { number: 9, url: "https://example.com/pr/9", state: "MERGED", draft: false } });
  running.add("s-busy");
  // Merged, but another pull request it follows is still open: its task is not finished, and once it is, it stays.
  const another = tasks.forSession(store.conversation(session("s-another", 2 * DAY))!);
  info.set("s-another", { pr: { number: 10, url: "https://github.com/acme/app/pull/10", state: "MERGED", draft: false } });
  const follows = { on: true, approved: ["https://github.com/acme/app/pull/11"], prs: {}, wakes: [] };
  store.kvSet("pr-follow:s-another", JSON.stringify(follows));
  watch.sync();
  assert.equal(tasks.get(another.id)?.status.attention, "quiet");
  for (const task of [merged, silent, recent, busy, another]) {
    tasks.close(task.id, "person");
    store.tasks.update(task.id, { doneAt: Date.now() - DAY });
  }
  watch.sync();
  await settle();
  assert.deepEqual(
    archived.sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: "s-merged", deleteBranch: true },
      { id: "s-none", deleteBranch: false },
      { id: "s-old", deleteBranch: false },
      { id: "s-silent", deleteBranch: false },
    ],
  );
  assert.deepEqual(
    ["s-recent", "s-open-merged", "s-none-new", "s-busy", "s-another"].map((id) => store.conversation(id)?.status),
    ["ready", "ready", "ready", "ready", "ready"],
  );
  // Its task lets go of an archived session (it stays finished).
  assert.deepEqual([tasks.get(merged.id)?.sessionId, tasks.get(merged.id)?.pastSessions, tasks.get(merged.id)?.doneBy], [null, ["s-merged"], "person"]);
  running.delete("s-busy");
  // Asked whether another worktree's pull request is open: one is, so it stays.
  watch.hasOpenPr = async (id) => id === "s-second";
  const second = tasks.forSession(store.conversation(session("s-second", 2 * DAY))!);
  info.set("s-second", { pr: { number: 12, url: "https://github.com/acme/app/pull/12", state: "MERGED", draft: false } });
  tasks.close(second.id, "person");
  store.tasks.update(second.id, { doneAt: Date.now() - DAY });
  watch.sync();
  await settle();
  assert.deepEqual(archived.at(-1), { id: "s-busy", deleteBranch: true });
  assert.deepEqual([store.conversation("s-second")?.status, tasks.get(second.id)?.sessionId], ["ready", "s-second"]);
  watch.stop();
  store.close();
});

test("a task of the person's own coming due is silent", () => {
  const { store, watch, tasks, sent } = setup("cleanup-due");
  const own = tasks.create({ userId: TEST_USER, list: TEST_MAIN, title: "续签域名", owner: "person", dueOn: localDay(Date.now() + 2 * DAY) });
  watch.sync();
  assert.equal(tasks.get(own.id)?.status.reason, "mine");
  // Its day comes (as at the hourly look just after midnight): on the list, without a sound.
  tasks.update(own.id, { dueOn: localDay(Date.now()) });
  watch.sync();
  assert.deepEqual([tasks.get(own.id)?.status.attention, tasks.get(own.id)?.status.reason, sent.length], ["yours", "due", 0]);
  watch.stop();
  store.close();
});

test("a follow-up about a task: its result becomes the to-do and ends a park, its expiry says so, and the task ending turns it off", async () => {
  const { home, store, watch, tasks, sent, session } = setup("cleanup-follow-ups");
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: home.root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const row = store.conversation(TEST_MAIN)!;
  const ctx = {
    home,
    store,
    tasks,
    host: { broadcastDock: () => undefined },
    secrets: { knownPermanentNames: () => [] },
    saveSchedule: (input: Parameters<typeof saveRoutineSchedule>[1]) => saveRoutineSchedule({ home, store, project: () => assert.fail("no project") }, input),
  } as unknown as Parameters<typeof handleRoutineDialog>[0];
  const save = (input: Record<string, unknown>) =>
    handleRoutineDialog(ctx, row, undefined, "save_schedule", {
      name: "Dana's reply",
      kind: "watch",
      run_at: Date.now() + DAY,
      prompt: "Look for Dana's reply in the thread",
      ...input,
    }) as Promise<{ schedule: { id: string; enabled: boolean }; task?: string }>;

  const task = tasks.forSession(store.conversation(session("s-wait"))!);
  tasks.update(task.id, { waitingOn: "Dana: the numbers" });
  watch.sync();
  const saved = await save({ task: task.id });
  assert.deepEqual([saved.task, store.scheduleTask(saved.schedule.id)], [task.id, task.id]);
  // Its result: the task's to-do, its park over, without a second notification (the follow-up's note was the one).
  watch.followUpCame({ id: saved.schedule.id, userId: TEST_USER }, "Dana replied — the numbers are in the sheet");
  watch.sync();
  const back = tasks.get(task.id)!;
  assert.deepEqual(
    [back.status.attention, back.status.reason, back.status.line, back.parkedAt, back.markedBy],
    ["yours", "todo", "Dana replied — the numbers are in the sheet", null, "server"],
  );
  assert.equal(sent.length, 0);
  // Its person set it aside again; a follow-up that ran out says so, in its own words, and brings it back.
  tasks.park(task.id, undefined, "等财务");
  const late = await save({ name: "Finance", task: task.id });
  const expired = watchExpiredNote("zh-CN");
  watch.followUpCame({ id: late.schedule.id, userId: TEST_USER }, expired);
  assert.deepEqual([tasks.get(task.id)?.status.reason, tasks.get(task.id)?.status.line, tasks.get(task.id)?.parkedAt], ["todo", expired, null]);
  // A follow-up about no task, or one about another person's, writes nothing.
  const loose = await save({ name: "Release" });
  watch.followUpCame({ id: loose.schedule.id, userId: TEST_USER }, "it is out");
  watch.followUpCame({ id: late.schedule.id, userId: "u-someone-else" }, "it is out");
  assert.equal(tasks.get(task.id)?.status.line, expired);

  // Finishing the task turns its follow-ups off; removing one does too.
  const third = await save({ name: "Review", task: task.id });
  assert.equal(store.getSchedule(third.schedule.id)?.enabled, true);
  tasks.close(task.id, "person");
  assert.deepEqual([store.getSchedule(third.schedule.id)?.enabled, store.getSchedule(third.schedule.id)?.nextRunAt], [false, null]);
  assert.equal(store.getSchedule(loose.schedule.id)?.enabled, true, "one about no task goes on");
  const other = tasks.create({ userId: TEST_USER, list: TEST_MAIN, title: "等发版" });
  const fourth = await save({ name: "Ship", task: other.id });
  tasks.archive(other.id, true, "assistant");
  assert.equal(store.getSchedule(fourth.schedule.id)?.enabled, false);
  watch.stop();
  store.close();
});

test("a follow-up is refused a task that is not there, not its person's, finished, or with another kind of routine", async () => {
  const { home, store, watch, tasks } = setup("cleanup-follow-up-refused");
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: home.root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const row = store.conversation(TEST_MAIN)!;
  const ctx = {
    home,
    store,
    tasks,
    host: { broadcastDock: () => undefined },
    secrets: { knownPermanentNames: () => [] },
    saveSchedule: (input: Parameters<typeof saveRoutineSchedule>[1]) => saveRoutineSchedule({ home, store, project: () => assert.fail("no project") }, input),
  } as unknown as Parameters<typeof handleRoutineDialog>[0];
  const save = (input: Record<string, unknown>) =>
    handleRoutineDialog(ctx, row, undefined, "save_schedule", { name: "Check", kind: "watch", run_at: Date.now() + DAY, prompt: "look", ...input });
  const theirs = tasks.create({ userId: "u-someone-else", list: "main_u-someone-else", title: "别人的事" });
  await assert.rejects(() => save({ task: theirs.id }), zhError(/没有这个任务/));
  await assert.rejects(() => save({ task: `task_${randomBytes(6).toString("hex")}` }), zhError(/没有这个任务/));
  const done = tasks.create({ userId: TEST_USER, list: TEST_MAIN, title: "做完了" });
  tasks.close(done.id, "person");
  await assert.rejects(() => save({ task: done.id }), /finished/);
  const mine = tasks.create({ userId: TEST_USER, list: TEST_MAIN, title: "我的事" });
  await assert.rejects(() => save({ kind: "cron", cron_expr: "0 9 * * *", task: mine.id }), /kind 'watch'/);
  assert.equal(store.listSchedules().length, 0, "nothing refused was saved");
  // "none" lets go of a task.
  const tied = (await save({ task: mine.id })) as { schedule: { id: string } };
  await save({ id: tied.schedule.id, task: "none" });
  assert.equal(store.scheduleTask(tied.schedule.id), undefined);
  watch.stop();
  store.close();
});

test("the watch says when the number of tasks stopped on their person moves (the app icon's count follows it), and only then", () => {
  const { store, watch, tasks, badge, session } = setup("cleanup-badge");
  watch.sync();
  const asking = tasks.forSession(store.conversation(session("s-ask"))!);
  watch.sync();
  assert.deepEqual([watch.blockedCount(TEST_USER), badge], [0, []], "the first look takes stock; a task that needs nobody sends nothing");
  tasks.update(asking.id, { needsKind: "input", needsText: "用哪个超时时间？" });
  watch.sync();
  assert.deepEqual([watch.blockedCount(TEST_USER), badge], [1, [TEST_USER]]);
  // A change that leaves the number as it was sends nothing; one that lowers it does.
  tasks.update(asking.id, { summary: "超时重试" });
  watch.sync();
  assert.equal(badge.length, 1);
  tasks.update(asking.id, { needsKind: null });
  watch.sync();
  assert.deepEqual([watch.blockedCount(TEST_USER), badge.length], [0, 2]);
  watch.stop();
  store.close();
});
