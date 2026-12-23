// What the server tidies up by itself: a task nothing moved on for a week is finished, a finished one's folder is put away
// a day after, a follow-up about a task writes what it found on it, and the app icon's count follows the
// tasks stopped on their person.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import type { ConversationInfo } from "../src/protocol.ts";
import type { PushNotifyEvent } from "../src/push/routing.ts";
import { handleRoutineDialog } from "../src/routines/dialog.ts";
import { saveRoutineSchedule, watchExpiredNote } from "../src/routines/run.ts";
import { validateScheduleInput } from "../src/routines/scheduler.ts";
import { prBadgeOf } from "../src/shared/pr-tone.ts";
import { FOLDER_KEEP_MS, folderCleanup, WEEK_OLD_MS, weekOld } from "../src/tasks/cleanup.ts";
import { taskInfoOf } from "../src/tasks/requests.ts";
import { DONE_BY_SERVER, type TaskStatus } from "../src/tasks/state.ts";
import { TaskWatch } from "../src/tasks/watch.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";
import { makeTask } from "./task-rows.ts";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 17, 6);

const status = (attention: TaskStatus["attention"], reason: TaskStatus["reason"]) => ({ attention, reason }) as TaskStatus;
const open = (place: TaskStatus, extra: Partial<{ updatedAt: number; doneAt: number; waitingOn: string }> = {}) => ({
  doneAt: null,
  waitingOn: null,
  updatedAt: NOW - 8 * DAY,
  status: place,
  ...extra,
});

test("a week without news: a quiet or ready task is finished, one that waits on someone is asked about", () => {
  const still = { prOpen: false, lastActivity: NOW - 8 * DAY };
  assert.equal(weekOld(open(status("quiet", "idle")), still, NOW), "finish");
  assert.equal(weekOld(open(status("yours", "ready")), still, NOW), "finish");
  assert.equal(weekOld(open(status("quiet", "idle"), { updatedAt: NOW - WEEK_OLD_MS }), { prOpen: false }, NOW), "finish", "exactly a week");
  // It waits on someone: never finished for its person, a pull request open or not.
  const waits = open(status("quiet", "idle"), { waitingOn: "等 Dana" });
  assert.equal(weekOld(waits, still, NOW), "ask");
  assert.equal(weekOld(waits, { ...still, prOpen: true }, NOW), "ask");
  // Its last reply was never opened in the session (its person read it in their assistant's words): asked all the same.
  assert.equal(weekOld(open(status("news", "reply"), { waitingOn: "等 Dana" }), still, NOW), "ask");
  assert.equal(weekOld(open(status("news", "reply")), still, NOW), undefined);
  // Something moved within the week: the task, or its session.
  assert.equal(weekOld(open(status("quiet", "idle"), { updatedAt: NOW - 6 * DAY }), still, NOW), undefined);
  assert.equal(weekOld(open(status("quiet", "idle")), { prOpen: false, lastActivity: NOW - DAY }, NOW), undefined);
  // Its pull request is still open, or a follow-up still looks for something.
  assert.equal(weekOld(open(status("yours", "ready")), { ...still, prOpen: true }, NOW), undefined);
  for (const task of [waits, open(status("quiet", "idle"))]) assert.equal(weekOld(task, { ...still, followedUp: true }, NOW), undefined);
  // Not open any more.
  assert.equal(weekOld(open(status("done", "done"), { doneAt: NOW - 9 * DAY }), still, NOW), undefined);
  // Never what needs its person or could still move: an unread reply, parked, a to-do, a park whose time came, stopped on them, running.
  for (const [attention, reason] of [
    ["parked", "parked"],
    ["yours", "todo"],
    ["yours", "woke"],
    ["blocked", "question"],
    ["blocked", "failed"],
    ["running", "running"],
  ] as const)
    assert.equal(weekOld(open(status(attention, reason), { waitingOn: "等 Dana" }), still, NOW), undefined, `${attention}/${reason}`);
});

test("a finished task's folder goes a day after its end and its last word; an open one's never", () => {
  assert.equal(folderCleanup({ doneAt: NOW - FOLDER_KEEP_MS, lastActivity: NOW - 3 * DAY }, NOW), true);
  assert.equal(folderCleanup({ doneAt: NOW - DAY + 1, lastActivity: NOW - 3 * DAY }, NOW), false);
  assert.equal(folderCleanup({ doneAt: NOW - 3 * DAY, lastActivity: NOW - DAY + 1 }, NOW), false);
  assert.equal(folderCleanup({ doneAt: null, lastActivity: NOW - 90 * DAY }, NOW), false);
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
    async (id, options) => {
      if (!options.still?.()) return undefined;
      archived.push({ id, deleteBranch: options.deleteBranch === true });
      store.setStatus(id, "archived");
      return { note: "Put away" };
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
  const untouched = (id: string, ago: number) => store.tasks.update(id, { title: store.tasks.get(id)!.title }, Date.now() - ago);
  const settle = () => new Promise((done) => setImmediate(done));
  return { home, store, running, info, watch, tasks: watch.tasks, archived, sent, badge, session, untouched, settle };
}

test("the watch finishes a week-old quiet or ready task by itself, says nothing, marks it automatic, and a restored one stays", async () => {
  const { store, watch, tasks, info, running, sent, session, untouched, settle } = setup("cleanup-auto");
  const quiet = tasks.get(session("s-quiet", 8 * DAY))!;
  const ready = tasks.get(session("s-ready", 8 * DAY))!;
  tasks.update(ready.id, { proposedDone: true, doneNote: "查完了" });
  const withPr = tasks.get(session("s-pr", 8 * DAY))!;
  info.set("s-pr", { pr: prBadgeOf({ number: 5, url: "https://example.com/pr/5", state: "OPEN", draft: false }) });
  const busy = tasks.get(session("s-busy", 8 * DAY))!;
  running.add("s-busy");
  const fresh = tasks.get(session("s-fresh", 2 * DAY))!;
  const todo = tasks.get(session("s-todo", 8 * DAY))!;
  tasks.update(todo.id, { needsKind: "review", needsText: "看看结论" });
  const parked = tasks.get(session("s-parked", 8 * DAY))!;
  tasks.park(parked.id, Date.now() + DAY, "下周再说");
  const unread = tasks.get(session("s-unread", 8 * DAY))!;
  store.setUnread("s-unread", true);
  for (const task of [quiet, ready, withPr, busy, fresh, todo, parked, unread]) untouched(task.id, 8 * DAY);
  untouched(fresh.id, 2 * DAY);
  watch.sync();
  const doneBy = (id: string) => tasks.get(id)?.doneBy ?? null;
  assert.deepEqual(
    [quiet, ready, withPr, busy, fresh, todo, parked, unread].map((task) => doneBy(task.id)),
    [DONE_BY_SERVER, DONE_BY_SERVER, null, null, null, null, null, null],
  );
  assert.equal(taskInfoOf(tasks.get(quiet.id)!).auto, true);
  assert.equal(sent.length, 0, "finishing for its person tells them nothing");
  // Taken up again: it counts its week from there, so the next look leaves it.
  tasks.reopen(quiet.id);
  watch.sync();
  assert.equal(tasks.get(quiet.id)?.doneAt, null);
  // The ready one's folder stays a day after it: the cleanup rule, below.
  await settle();
  assert.equal(store.conversation("s-ready")?.status, "ready");
  store.tasks.update(ready.id, { doneAt: Date.now() - DAY });
  watch.sync();
  await settle();
  assert.equal(store.conversation("s-ready")?.status, "archived");
  watch.stop();
  store.close();
});

test("a week after its last word, a task that waits on someone comes back to its person once, unless a follow-up looks after it", () => {
  const { store, watch, tasks, sent, session, untouched } = setup("cleanup-waits");
  // One reported to its assistant when it stopped: that was a week ago, and does not keep the question quiet.
  session("s-waits", 8 * DAY, { followUp: true });
  watch.listChanged([{ id: "s-waits", kind: "session", running: true }]);
  store.addNote(TEST_MAIN, "session finished", "s-waits", "action");
  watch.listChanged([{ id: "s-waits", kind: "session", running: false }]);
  store.markNotesDelivered(store.claimNotes(TEST_MAIN).map((note) => note.id));
  session("s-watched", 8 * DAY);
  watch.sync();
  for (const id of ["s-waits", "s-watched"]) {
    tasks.update(id, { waitingOn: "等 Dana 核实数字" }, "session");
    untouched(id, 8 * DAY);
  }
  const followUp = validateScheduleInput({
    userId: TEST_USER,
    id: "sch-1",
    name: "Dana",
    kind: "watch",
    runAt: Date.now() + DAY,
    prompt: "Look for her answer",
  });
  store.upsertSchedule({ ...followUp, userId: TEST_USER });
  store.setScheduleTask("sch-1", "s-watched");
  watch.sync();
  watch.sync();
  const asked = tasks.get("s-waits")!;
  assert.deepEqual([asked.status.attention, asked.status.line, sent.length], ["yours", "A week without news: 等 Dana 核实数字", 1]);
  assert.equal(tasks.get("s-watched")?.status.attention, "quiet");
  // Looked after no more: it is asked about too.
  store.disableTaskSchedules("s-watched");
  watch.sync();
  assert.equal(tasks.get("s-watched")?.status.attention, "yours");
  assert.equal(sent.length, 2);
  watch.stop();
  store.close();
});

test("cleanup: finished tasks' folders go, the branch only with a merged PR; an open task's never; one running or taken up again stays", async () => {
  const { store, watch, tasks, info, running, archived, session, settle } = setup("cleanup-sessions");
  const pr = (id: string, number: number, state: "MERGED" | "OPEN") =>
    info.set(id, { pr: prBadgeOf({ number, url: `https://github.com/acme/app/pull/${number}`, state, draft: false }) });
  const finish = (id: string, ago = DAY) => {
    tasks.close(id, "person");
    store.tasks.update(id, { doneAt: Date.now() - ago });
  };
  for (const id of ["s-merged", "s-none", "s-pr-open", "s-busy", "s-another", "s-just", "s-open"]) session(id, 20 * DAY);
  pr("s-merged", 7, "MERGED");
  pr("s-pr-open", 8, "OPEN");
  pr("s-busy", 9, "MERGED");
  running.add("s-busy");
  // Its own is merged, another pull request it follows is not: the branch is kept.
  pr("s-another", 10, "MERGED");
  store.kvSet("pr-follow:s-another", JSON.stringify({ on: true, approved: ["https://github.com/acme/app/pull/11"], prs: {}, wakes: [] }));
  // Open, however long nobody wrote (it waits on its person).
  tasks.update("s-open", { needsKind: "review", needsText: "合并后看一眼线上" });
  for (const id of ["s-merged", "s-none", "s-pr-open", "s-busy", "s-another"]) finish(id);
  finish("s-just", DAY - 60_000);
  watch.sync();
  await settle();
  assert.deepEqual(
    archived.sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: "s-another", deleteBranch: false },
      { id: "s-merged", deleteBranch: true },
      { id: "s-none", deleteBranch: false },
      { id: "s-pr-open", deleteBranch: false },
    ],
  );
  // Its folder gone, it is a finished task all the same.
  assert.equal(tasks.finished(TEST_USER, 10).tasks.length, 6);
  running.delete("s-busy");
  // Its other worktrees are asked about first; written in again meanwhile, it stays.
  let answer: (open: boolean) => void = () => undefined;
  watch.hasOpenPr = () => new Promise((resolve) => (answer = resolve));
  watch.sync();
  tasks.reopen("s-busy");
  answer(false);
  await settle();
  assert.deepEqual([store.conversation("s-busy")?.status, archived.length], ["ready", 4]);
  // One of them has a pull request open: its folder goes, its branch stays.
  finish("s-busy");
  watch.hasOpenPr = async () => true;
  watch.sync();
  await settle();
  await settle();
  assert.deepEqual(archived.at(-1), { id: "s-busy", deleteBranch: false });
  watch.stop();
  store.close();
});

test("cleanup: a finished task with something unsent in it stays, also when that was typed while its pull requests were asked about", async () => {
  const { store, watch, tasks, info, archived, session, settle } = setup("cleanup-drafts");
  const finish = (id: string) => {
    tasks.close(session(id, 20 * DAY), "person");
    store.tasks.update(id, { doneAt: Date.now() - DAY });
  };
  finish("s-old");
  store.setDraft("s-old", "one more thing", Date.now() - 1000);
  // Many newer ones elsewhere do not crowd it out.
  for (let i = 0; i < 60; i++) store.setDraft(session(`other-${i}`), "hi", Date.now());
  finish("s-typing");
  info.set("s-typing", { pr: prBadgeOf({ number: 7, url: "https://github.com/acme/app/pull/7", state: "MERGED", draft: false }) });
  watch.hasOpenPr = async () => {
    store.setDraft("s-typing", "wait");
    return false;
  };
  watch.sync();
  await settle();
  await settle();
  assert.deepEqual(archived, []);
  watch.stop();
  store.close();
});

test("a task closed in its own turn: what that turn goes on to start is stopped when it ends", () => {
  const { store, watch, tasks, session } = setup("cleanup-closing-turn");
  const stopped: string[] = [];
  tasks.close(session("s-1"), "s-1");
  watch.stopWork = (id) => stopped.push(id);
  watch.turnEnded("s-1");
  assert.deepEqual([stopped, tasks.finishedOf("s-1")?.id], [["s-1"], "s-1"]);
  watch.stop();
  store.close();
});

test("finishing a task stops what it left running, whoever finishes it", () => {
  const { store, watch, tasks, session } = setup("cleanup-stops");
  const stopped: string[] = [];
  watch.stopWork = (id) => stopped.push(id);
  tasks.close(session("s-1"), "person");
  tasks.close(session("s-2"), DONE_BY_SERVER);
  assert.deepEqual(stopped, ["s-1", "s-2"]);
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

  const task = tasks.get(session("s-wait"))!;
  tasks.update(task.id, { waitingOn: "Dana: the numbers" });
  watch.sync();
  const saved = await save({ task: task.id });
  assert.deepEqual([saved.task, store.scheduleTask(saved.schedule.id)], [task.id, task.id]);
  // Its result: the task's to-do, instead of what it waited on, without a second notification (the follow-up's note was the one).
  watch.followUpCame({ id: saved.schedule.id, userId: TEST_USER }, "Dana replied — the numbers are in the sheet");
  watch.sync();
  const back = tasks.get(task.id)!;
  assert.deepEqual(
    [back.status.attention, back.status.reason, back.status.line, back.waitingOn, back.markedBy],
    ["yours", "todo", "Dana replied — the numbers are in the sheet", null, "server"],
  );
  assert.equal(sent.length, 0);
  // Its person set it aside again; a follow-up that ran out says so, in its own words, and brings it back.
  tasks.park(task.id, Date.now() + DAY, "等财务");
  const late = await save({ name: "Finance", task: task.id });
  const expired = watchExpiredNote("zh-CN");
  watch.followUpCame({ id: late.schedule.id, userId: TEST_USER }, expired);
  assert.deepEqual([tasks.get(task.id)?.status.reason, tasks.get(task.id)?.status.line, tasks.get(task.id)?.parkedAt], ["todo", expired, null]);
  // A follow-up about no task, or one about another person's, writes nothing.
  const loose = await save({ name: "Release" });
  watch.followUpCame({ id: loose.schedule.id, userId: TEST_USER }, "it is out");
  watch.followUpCame({ id: late.schedule.id, userId: "u-someone-else" }, "it is out");
  assert.equal(tasks.get(task.id)?.status.line, expired);

  // Finishing the task turns its follow-ups off.
  const third = await save({ name: "Review", task: task.id });
  assert.equal(store.getSchedule(third.schedule.id)?.enabled, true);
  tasks.close(task.id, "person");
  assert.deepEqual([store.getSchedule(third.schedule.id)?.enabled, store.getSchedule(third.schedule.id)?.nextRunAt], [false, null]);
  assert.equal(store.getSchedule(loose.schedule.id)?.enabled, true, "one about no task goes on");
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
  const theirs = makeTask(store, tasks, { userId: "u-someone-else", list: "main_u-someone-else" });
  await assert.rejects(() => save({ task: theirs.id }), zhError(/没有这个任务/));
  await assert.rejects(() => save({ task: `task_${randomBytes(6).toString("hex")}` }), zhError(/没有这个任务/));
  const done = makeTask(store, tasks, { userId: TEST_USER, list: TEST_MAIN, title: "做完了" });
  tasks.close(done.id, "person");
  await assert.rejects(() => save({ task: done.id }), /finished/);
  const mine = makeTask(store, tasks, { userId: TEST_USER, list: TEST_MAIN, title: "我的事" });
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
  const asking = tasks.get(session("s-ask"))!;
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
