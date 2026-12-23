// Tasks: where one stands is worked out from
// its session's facts, its marks, its park and the time (src/tasks/state.ts), and the marks and parks follow a few rules
// when they are written (src/tasks/tasks.ts).

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import type { TaskAttention, TaskReason } from "../src/protocol.ts";
import { attentionOf, DONE_BY_SERVER, type SessionFacts, type SessionPhase, sessionFacts, type TaskMarks } from "../src/tasks/state.ts";
import { DONE_VISIBLE_MS, Tasks } from "../src/tasks/tasks.ts";
import { scratch, testStore } from "./helpers.ts";
import { makeTask, type TaskInput } from "./task-rows.ts";

test("a session is in one phase; a question counts only while it is not running", () => {
  assert.deepEqual(sessionFacts({ exists: false, running: true }), { phase: "none" });
  // Its person answered and it runs again: the question's card may not be closed yet.
  assert.deepEqual(sessionFacts({ exists: true, running: true, pendingQuestions: ["Which one?"] }), {
    phase: "running",
    activity: "running",
  });
  assert.deepEqual(sessionFacts({ exists: true, running: false, queued: true, pendingQuestions: ["Which one?"] }), { phase: "running", activity: "queued" });
  assert.deepEqual(sessionFacts({ exists: true, running: false, preparing: true }), { phase: "running", activity: "preparing" });
  assert.deepEqual(sessionFacts({ exists: true, running: false, runningJobs: 1, lastError: "boom" }), { phase: "running", activity: "jobs" });
  assert.deepEqual(sessionFacts({ exists: true, running: false, pendingQuestions: ["Which one?"], lastError: "boom" }), {
    phase: "asking",
    question: "Which one?",
  });
  assert.deepEqual(sessionFacts({ exists: true, running: false, lastError: "boom", unread: true }), {
    phase: "failed",
    error: "boom",
    unread: true,
  });
  assert.deepEqual(sessionFacts({ exists: true, running: false, lastError: "boom" }), { phase: "failed", error: "boom" });
  assert.deepEqual(sessionFacts({ exists: true, running: false, setupFailed: true }), { phase: "failed", error: "setup failed" });
  assert.deepEqual(sessionFacts({ exists: true, running: false, unread: true, checksPending: true, handingBack: true }), {
    phase: "idle",
    unread: true,
    checksPending: true,
    handingBack: true,
  });
});

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

const factsOf = (phase: SessionPhase, extra: Partial<SessionFacts> = {}): SessionFacts => ({
  phase,
  ...(phase === "running" ? { activity: "running" as const } : {}),
  ...(phase === "asking" ? { question: "Q?" } : {}),
  ...(phase === "failed" ? { error: "E" } : {}),
  ...extra,
});

/** The order of `attentionOf` (src/tasks/state.ts), spelled out again, for the tests to hold it to. */
function expectedPlace(task: TaskMarks, facts: SessionFacts, now: number): [TaskAttention, TaskReason] {
  if (task.doneAt) return ["done", "done"];
  if (facts.phase === "asking" || task.needsKind === "input") return ["blocked", "question"];
  if (facts.phase === "failed") return ["blocked", "failed"];
  const timeCame = task.parkUntil != null && task.parkUntil <= now;
  if (task.parkedAt && !timeCame) return ["parked", "parked"];
  if (task.needsKind === "review") return ["yours", "todo"];
  if (task.proposedDone) return ["yours", "ready"];
  if (task.wokeAt || (task.parkedAt && timeCame)) return ["yours", "woke"];
  if (facts.phase === "running" || facts.handingBack) return ["running", "running"];
  return facts.unread ? ["news", "reply"] : ["quiet", "idle"];
}

/** Which reasons each place has (src/protocol.ts `TaskReason`). */
const REASONS: Record<TaskAttention, readonly TaskReason[]> = {
  done: ["done"],
  blocked: ["question", "failed"],
  parked: ["parked"],
  yours: ["todo", "ready", "woke"],
  running: ["running"],
  news: ["reply"],
  quiet: ["idle"],
};

test("a task's place is the first row that holds, whatever marks, parks and facts pile up", () => {
  const phases: SessionPhase[] = ["running", "asking", "failed", "idle", "none"];
  let checked = 0;
  for (const doneAt of [null, 5])
    for (const needsKind of [null, "input", "review"] as const)
      for (const proposedDone of [false, true])
        for (const park of ["none", "open", "later", "came"] as const)
          for (const wokeAt of [null, NOW - 1])
            for (const phase of phases)
              for (const unread of [false, true]) {
                const task: TaskMarks = {
                  doneAt,
                  needsKind,
                  needsText: "N",
                  proposedDone,
                  doneNote: "done",
                  ...(park === "none" ? {} : { parkedAt: NOW - DAY, parkNote: "P" }),
                  ...(park === "later" ? { parkUntil: NOW + DAY } : park === "came" ? { parkUntil: NOW - 1 } : {}),
                  wokeAt,
                };
                const facts = factsOf(phase, phase === "idle" ? { unread } : {});
                const { attention, reason } = attentionOf(task, facts, NOW);
                assert.deepEqual([attention, reason], expectedPlace(task, facts, NOW), JSON.stringify({ task, facts }));
                checked++;
              }
  assert.equal(checked, 960);
});

test("the order, row by row: what each place says on its row", () => {
  const mine: TaskMarks = {};
  const at = (task: TaskMarks, facts: SessionFacts = { phase: "idle" }) => attentionOf(task, facts, NOW);
  // done.
  assert.deepEqual(at({ ...mine, doneAt: 1, doneNote: "PR #7 merged", needsKind: "input" }, factsOf("asking")), {
    attention: "done",
    reason: "done",
    line: "PR #7 merged",
  });
  // blocked: a question on the session's card, one its assistant wrote on the task, a failure. Before a park.
  const parked = { parkedAt: NOW - DAY, parkNote: "下周再说" };
  assert.deepEqual(at({ ...mine, ...parked }, { phase: "asking", question: "Which theme?" }), {
    attention: "blocked",
    reason: "question",
    line: "Which theme?",
  });
  assert.deepEqual(at({ ...mine, needsKind: "input", needsText: "Pick a date" }, { phase: "none" }), {
    attention: "blocked",
    reason: "question",
    line: "Pick a date",
  });
  // A failed session is blocked, ahead of a result or a to-do it had (they no longer win over it).
  assert.deepEqual(at({ ...mine, proposedDone: true, needsKind: "review" }, { phase: "failed", error: "The reply did not finish" }), {
    attention: "blocked",
    reason: "failed",
    line: "The reply did not finish",
  });
  // parked: before what is theirs to do, and before running; the to-do it was set aside with is its line.
  assert.deepEqual(at({ ...mine, ...parked, needsKind: "review", needsText: "看看方案" }, factsOf("running")), {
    attention: "parked",
    reason: "parked",
    line: "看看方案",
  });
  assert.deepEqual(at({ ...mine, ...parked, parkUntil: NOW + 1 }), { attention: "parked", reason: "parked" });
  // yours: a to-do, a result ready to finish, a park whose time came (its note).
  assert.deepEqual(at({ ...mine, needsKind: "review", needsText: "合并 PR" }, factsOf("running")), { attention: "yours", reason: "todo", line: "合并 PR" });
  assert.deepEqual(at({ ...mine, proposedDone: true, doneNote: "PR #7 merged" }), { attention: "yours", reason: "ready", line: "PR #7 merged" });
  assert.deepEqual(at({ ...mine, ...parked, parkUntil: NOW }), { attention: "yours", reason: "woke", line: "下周再说" });
  assert.deepEqual(at({ ...mine, wokeAt: NOW - 5, parkNote: "等财务确认" }, factsOf("running")), { attention: "yours", reason: "woke", line: "等财务确认" });
  // The time came with a to-do on it: the to-do is what comes back.
  assert.deepEqual(at({ ...mine, ...parked, parkUntil: NOW, needsKind: "review", needsText: "看看方案" }), {
    attention: "yours",
    reason: "todo",
    line: "看看方案",
  });
  // running: its session, a result on its way to the assistant; before a new reply.
  assert.deepEqual(at(mine, factsOf("running", { activity: "queued" })), { attention: "running", reason: "running", activity: "queued" });
  assert.deepEqual(at(mine, { phase: "idle", handingBack: true }), { attention: "running", reason: "running", activity: "handing_back" });
  // news, then quiet; its pull request's checks hide no reply and are only said.
  assert.deepEqual(at(mine, { phase: "idle", unread: true }), { attention: "news", reason: "reply" });
  assert.deepEqual(at(mine, { phase: "idle", unread: true, checksPending: true }), { attention: "news", reason: "reply" });
  assert.deepEqual(at(mine, { phase: "idle", checksPending: true }), { attention: "quiet", reason: "idle", activity: "checks" });
  assert.deepEqual(at(mine), { attention: "quiet", reason: "idle" });
});

propTest(
  "any marks, session, park and time give exactly one place and one reason, in the order",
  property(
    gen.bool(),
    gen.constantFrom<"input" | "review" | null>(null, "input", "review"),
    gen.bool(),
    gen.constantFrom<SessionPhase>("running", "asking", "failed", "idle", "none"),
    gen.bool(),
    gen.bool(),
    gen.bool(),
    gen.option(gen.int(-3 * DAY, 3 * DAY)),
    gen.option(gen.int(-3 * DAY, 3 * DAY)),
    gen.bool(),
    (done, needsKind, proposedDone, phase, unread, checksPending, handingBack, parkedAgo, untilIn, woke) => {
      const task: TaskMarks = {
        doneAt: done ? NOW - DAY : null,
        needsKind,
        proposedDone,
        ...(parkedAgo == null ? {} : { parkedAt: NOW - Math.abs(parkedAgo) - 1, parkNote: "note" }),
        ...(untilIn == null ? {} : { parkUntil: NOW + untilIn }),
        wokeAt: woke ? NOW - 1 : null,
      };
      const facts = factsOf(phase, phase === "idle" || phase === "asking" || phase === "failed" ? { unread, checksPending, handingBack } : {});
      const status = attentionOf(task, facts, NOW);
      assert.ok(REASONS[status.attention].includes(status.reason), JSON.stringify(status));
      assert.deepEqual([status.attention, status.reason], expectedPlace(task, facts, NOW));
      // Only what is running says what keeps it busy, and what is idle that checks run; nothing done or parked shows the session's line.
      assert.equal(status.activity !== undefined, status.attention === "running" || (status.reason === "idle" && facts.checksPending === true));
      if (status.attention === "parked") assert.ok(!status.line || status.line === task.needsText);
    },
  ),
);

/** Tasks over a fresh database; `phase` says what each session is doing. */
function setup() {
  const phase = new Map<string, SessionFacts>();
  let now = 1_000_000_000_000;
  const store = testStore(join(scratch("tasks"), "app.sqlite"));
  const tasks = new Tasks({ store: store.tasks, facts: (id) => phase.get(id) ?? { phase: "idle" }, now: () => now });
  const create = (input: TaskInput) => makeTask(store, tasks, input);
  return { tasks, store, create, phase, tick: (ms: number) => (now += ms), at: () => now };
}

const place = (task: { status: { attention: string; reason: string } } | undefined) => (task ? `${task.status.attention}:${task.status.reason}` : "gone");

test("the marks of a stop are cleared by the next turn and take each other off; a park its assistant wrote is one of them", () => {
  const { tasks, create, phase, tick } = setup();
  phase.set("s1", { phase: "idle" });
  const made = create({ list: "main_u1", title: "询价", id: "s1" });
  assert.equal(place(made), "quiet:idle");

  // The session says what it waits on, in one sentence: set aside, by it, since now.
  let task = tasks.update(made.id, { waitingOn: "Dana: 报价" }, "session");
  assert.deepEqual([place(task), task.parkNote, task.parkedBy, task.parkUntil], ["parked:parked", "Dana: 报价", "session", null]);
  const since = task.parkedAt;
  tick(2 * DAY + 5);
  assert.equal(place(tasks.get(made.id)), "parked:parked");

  // Ready to close takes the park off, and the other way round.
  task = tasks.update(made.id, { proposedDone: true, doneNote: "Dana 回了，报价已记下" });
  assert.deepEqual([place(task), task.parkedAt, task.parkNote], ["yours:ready", null, null]);
  task = tasks.update(made.id, { waitingOn: "没有文档权限" });
  assert.deepEqual([place(task), task.proposedDone, task.doneNote, task.parkedBy], ["parked:parked", false, null, "assistant"]);
  // One reason at a time: needing the person takes the park off, and a park takes that off again.
  task = tasks.update(made.id, { needsKind: "review", needsText: "看一下草稿" });
  assert.deepEqual([place(task), task.status.line, task.parkedAt], ["yours:todo", "看一下草稿", null]);
  task = tasks.update(made.id, { waitingOn: "卡在权限", until: 5 + tasks.get(made.id)!.updatedAt });
  assert.deepEqual([place(task), task.needsKind, task.parkUntil !== null], ["parked:parked", null, true]);
  // `until` goes with a park only.
  assert.throws(() => tasks.update(made.id, { needsKind: "review", until: 1 }), /until goes with waiting_on/);
  // Taking a mark off says nothing new: the rest stays.
  assert.equal(tasks.update(made.id, { proposedDone: false }).parkNote, "卡在权限");
  task = tasks.update(made.id, { waitingOn: null });
  assert.deepEqual([place(task), task.parkedAt, task.markedBy], ["quiet:idle", null, null]);

  // A new turn: its person said "don't wait, do B". Nothing of the last stop stands while it runs or after.
  task = tasks.update(made.id, { waitingOn: "Dana: 报价" });
  const parkedAt = task.parkedAt;
  tick(DAY);
  tasks.turnStarted("s1");
  phase.set("s1", { phase: "running", activity: "running" });
  assert.equal(place(tasks.get(made.id)), "running:running");
  phase.set("s1", { phase: "idle", unread: true });
  task = tasks.get(made.id)!;
  assert.deepEqual([place(task), task.parkedAt], ["news:reply", null]);
  // It only answered "any news?" and still waits on the same: the days go on counting.
  task = tasks.update(made.id, { waitingOn: "Dana: 报价" });
  assert.equal(task.parkedAt, parkedAt);
  assert.notEqual(since, parkedAt);

  assert.throws(() => tasks.update("task_nope", { title: "x" }), /no such task/);
});

test("the to-do line a turn ends on is the task's mark, and whatever is written after it replaces it", () => {
  const { tasks, create, phase } = setup();
  phase.set("s1", { phase: "idle", unread: true });
  const made = create({ list: "main_u1", title: "改按钮", id: "s1" });
  // The session asked its person to get an approve: theirs to look at.
  tasks.turnEnded("s1", "找人 approve");
  let task = tasks.get(made.id)!;
  assert.deepEqual([place(task), task.status.line, task.markedBy], ["yours:todo", "找人 approve", "session"]);
  // Its assistant found the PR waits on reviewers: set aside, and its own earlier line is out of date.
  task = tasks.update(made.id, { waitingOn: "Reviewers: approve PR #42" });
  assert.deepEqual(task.status, { attention: "parked", reason: "parked" });
  assert.deepEqual([task.needsKind, task.needsText, task.markedBy, task.parkedBy], [null, null, "assistant", "assistant"]);
  // A to-do written after the park ends it.
  tasks.turnEnded("s1", "找人 approve");
  task = tasks.get(made.id)!;
  assert.deepEqual([place(task), task.parkedAt], ["yours:todo", null]);
  // The person did it elsewhere: its assistant takes the line off.
  task = tasks.update(made.id, { needsKind: null });
  assert.deepEqual([task.status, task.markedBy], [{ attention: "news", reason: "reply" }, null]);

  // The session set itself aside earlier in the turn, then ended on a line: the line is its last word.
  tasks.turnStarted("s1");
  tasks.update(made.id, { waitingOn: "needs the admin password" }, "session");
  tasks.turnEnded("s1", "填一下管理员密码", "session_person");
  task = tasks.get(made.id)!;
  assert.deepEqual([place(task), task.status.line, task.parkedAt, task.markedBy], ["yours:todo", "填一下管理员密码", null, "session_person"]);
  // A turn that ends on no line leaves what it marked; the next turn clears the line.
  tasks.turnStarted("s1");
  assert.equal(tasks.get(made.id)?.needsKind, null);
  tasks.update(made.id, { waitingOn: "Dana" }, "session");
  tasks.turnEnded("s1", undefined);
  assert.deepEqual([place(tasks.get(made.id)), tasks.get(made.id)?.parkNote], ["parked:parked", "Dana"]);
  // A question still comes first; running comes after a to-do.
  tasks.turnEnded("s1", "看看");
  phase.set("s1", { phase: "running", activity: "running" });
  assert.equal(place(tasks.get(made.id)), "yours:todo");
  phase.set("s1", { phase: "asking", question: "Which one?" });
  assert.equal(place(tasks.get(made.id)), "blocked:question");
  // A finished task takes no line.
  tasks.close(made.id, "person");
  tasks.turnEnded("s1", "再看看");
  assert.equal(tasks.get(made.id)?.needsKind, null);
});

test("a merged pull request finishes a task, or makes it ready to close, only when nothing says otherwise", () => {
  const { tasks, create, phase } = setup();
  const task = create({ list: "main_u1", title: "修登录", id: "s1" });
  phase.set("s1", { phase: "running", activity: "running" });
  assert.equal(tasks.prMerged("s1", 12), undefined, "its session is still at work");
  phase.set("s1", { phase: "asking", question: "合并吗？" });
  assert.equal(tasks.prMerged("s1", 12), undefined, "a question waits on its person");
  phase.set("s1", { phase: "failed", error: "boom" });
  assert.equal(tasks.prMerged("s1", 12), undefined, "it stopped on an error");
  phase.set("s1", { phase: "idle" });
  tasks.update(task.id, { waitingOn: "Dana" });
  assert.equal(tasks.prMerged("s1", 12), undefined, "it is set aside, waiting on someone");
  tasks.unpark(task.id);
  tasks.park(task.id);
  assert.equal(tasks.prMerged("s1", 12), undefined, "its person set it aside");
  tasks.unpark(task.id);
  tasks.update(task.id, { needsKind: "review", needsText: "看下发布说明" });
  assert.equal(tasks.prMerged("s1", 12), undefined, "its assistant gave its person something to look at");
  // Stopped on its session's to-do line, most often the very ask to merge: ready, not finished, as it may name more.
  tasks.turnEnded("s1", "合并 PR");
  const merged = tasks.prMerged("s1", 12);
  assert.deepEqual([place(merged), merged?.status.line, merged?.markedBy], ["yours:ready", "PR #12 merged", "server"]);
  // It replaces the line, as any later mark does: taking ready off does not bring the line back.
  assert.deepEqual([merged?.needsKind, merged?.needsText], [null, null]);
  assert.equal(tasks.prMerged("s1", 12), undefined, "once");
  // Its person asks for one more thing after the merge: the same merge does not make it ready again; a new one does.
  tasks.turnStarted("s1");
  phase.set("s1", { phase: "running", activity: "running" });
  assert.equal(place(tasks.get(task.id)), "running:running");
  phase.set("s1", { phase: "idle" });
  assert.equal(tasks.prMerged("s1", 12), undefined);
  // No to-do left: finished, by the server.
  const finished = tasks.prMerged("s1", 13);
  assert.deepEqual([place(finished), finished?.status.line, finished?.doneBy], ["done:done", "PR #13 merged", DONE_BY_SERVER]);
  // More work in it (its assistant sent some) opens it again, and the same merge does not finish it twice.
  tasks.turnStarted("s1");
  assert.deepEqual([place(tasks.get(task.id)), tasks.prMerged("s1", 13)], ["quiet:idle", undefined]);
  // Marked ready before the merge, by its assistant: finished by it, keeping the line it was given.
  tasks.update(task.id, { proposedDone: true, doneNote: "登录修好了" });
  const ready = tasks.prMerged("s1", 14);
  assert.deepEqual([place(ready), ready?.status.line], ["done:done", "登录修好了"]);
  assert.equal(tasks.prMerged("s-unknown", 1), undefined);
});

test("finished while it is set aside: done, and the park says nothing any more; taken up again it stands where its session does", () => {
  const { tasks, create, phase } = setup();
  const task = create({ list: "main_u1", title: "订会议室", id: "s1" });
  phase.set("s1", { phase: "failed", error: "boom" });
  assert.equal(place(tasks.get(task.id)), "blocked:failed");
  phase.set("s1", { phase: "idle" });
  tasks.update(task.id, { waitingOn: "Dana" }, "session");
  assert.equal(tasks.get(task.id)?.markedBy, "session");
  const done = tasks.close(task.id, "person");
  assert.deepEqual([place(done), done.doneBy, done.parkedAt, done.parkNote], ["done:done", "person", null, null]);
  // Finished once: nothing after it says otherwise.
  assert.equal(tasks.close(task.id, DONE_BY_SERVER).doneBy, "person");
  assert.equal(place(tasks.reopen(task.id)), "quiet:idle");
});

test("whatever starts working in a finished task puts it back on the list", () => {
  const { tasks, create } = setup();
  for (const by of ["person", "main_u1", DONE_BY_SERVER]) {
    const { id } = create({ list: "main_u1" });
    tasks.close(id, by);
    tasks.turnStarted(id);
    assert.equal(tasks.get(id)?.doneAt, null, by);
  }
});

test("whose list a task is on stays when another assistant is the one it reports to", () => {
  const { tasks, store, create } = setup();
  const { id } = create({ list: "assistant_u1_work" });
  store.setOwnerConversation(id, "main_u1");
  assert.equal(tasks.get(id)?.list, "assistant_u1_work");
  tasks.moveList("u1", "assistant_u1_work", "main_u1");
  assert.equal(tasks.get(id)?.list, "main_u1");
});

test("lists keep a finished task for three days; after that it is among the finished ones, a page at a time", () => {
  const { tasks, store, create, tick, at } = setup();
  const a = create({ list: "main_u1", title: "  Prime   周报 ", sourceKey: "jira:OK-1" });
  const b = create({ list: "assistant_u1_work", title: "别的事" });
  create({ userId: "u2", list: "main_u2", title: "Prime 周报" });
  const ids = (list: readonly { id: string }[]) => list.map((t) => t.id);
  assert.deepEqual(ids(tasks.list("u1")).sort(), [a.id, b.id].sort());
  assert.deepEqual(ids(tasks.list("u1", { list: "assistant_u1_work" })), [b.id]);
  tasks.close(a.id, "person");
  assert.equal(store.tasks.ofSource("u1", "jira:OK-1", at() - 1), a.id, "just finished: not started again");
  assert.equal(store.tasks.ofSource("u2", "jira:OK-1", 0), undefined, "never across people");
  tick(DONE_VISIBLE_MS - 1000);
  assert.equal(tasks.list("u1").length, 2);
  tick(2000);
  assert.deepEqual(ids(tasks.list("u1")), [b.id]);

  // Two finished in the same millisecond, over the edge of a page.
  const c = create({ list: "main_u1" });
  tasks.close(b.id, "person");
  tasks.close(c.id, "person");
  const all: string[] = [];
  for (let page = tasks.finished("u1", 1); ; page = tasks.finished("u1", 1, { id: all.at(-1)!, doneAt: tasks.get(all.at(-1)!)!.doneAt! })) {
    all.push(...ids(page.tasks));
    if (!page.more) break;
  }
  assert.deepEqual([...all].sort(), [a.id, b.id, c.id].sort());
  assert.equal(all.at(-1), a.id, "the last finished first");
});

test("what changed since last looked at: the first look only takes stock; what the person did is theirs", () => {
  const { tasks, create, phase } = setup();
  const task = create({ list: "main_u1", title: "查日志", id: "s1" });
  phase.set("s1", { phase: "running", activity: "running" });
  let seen = tasks.changes("u1");
  assert.deepEqual([seen.changed, seen.transitions.length, seen.tasks.length], [true, 0, 1]);
  seen = tasks.changes("u1");
  assert.deepEqual([seen.changed, seen.transitions.length], [false, 0]);

  phase.set("s1", { phase: "idle" });
  tasks.turnEnded("s1", "看看结果");
  seen = tasks.changes("u1");
  assert.equal(seen.changed, true);
  assert.deepEqual(
    seen.transitions.map((t) => [t.task.id, t.from, place(t.task), t.byPerson]),
    [[task.id, { attention: "running", reason: "running" }, "yours:todo", undefined]],
  );
  // Something a row shows changed, its place did not.
  tasks.turnEnded("s1", "看看新的结果");
  seen = tasks.changes("u1");
  assert.deepEqual([seen.changed, seen.transitions.length], [true, 0]);
  // Set aside by its person, and taken back: changes of place, theirs.
  tasks.park(task.id, undefined, "明天看");
  seen = tasks.changes("u1");
  assert.deepEqual(
    seen.transitions.map((t) => [place(t.task), t.byPerson]),
    [["parked:parked", true]],
  );
  tasks.unpark(task.id);
  seen = tasks.changes("u1");
  assert.deepEqual(
    seen.transitions.map((t) => [place(t.task), t.byPerson]),
    [["yours:todo", true]],
  );
  // A new task is a transition from nothing.
  const other = create({ list: "main_u1", title: "另一件" });
  seen = tasks.changes("u1");
  assert.deepEqual(
    seen.transitions.map((t) => [t.task.id, t.from, place(t.task)]),
    [[other.id, undefined, "quiet:idle"]],
  );
  assert.deepEqual(tasks.owners(), ["u1"]);
});

test("a result on its way keeps a stopped task running, its pull request's checks do not; a question or a to-do still comes first", () => {
  const review = attentionOf(
    { needsKind: "review", needsText: "Merge PR" },
    sessionFacts({ exists: true, running: false, unread: true, checksPending: true, handingBack: true }),
    NOW,
  );
  assert.deepEqual(review, { attention: "yours", reason: "todo", line: "Merge PR" });

  const asking = attentionOf({}, sessionFacts({ exists: true, running: false, pendingQuestions: ["Ship it?"], unread: true, checksPending: true }), NOW);
  assert.deepEqual(asking, { attention: "blocked", reason: "question", line: "Ship it?" });

  const ready = attentionOf({ proposedDone: true, doneNote: "PR merged" }, sessionFacts({ exists: true, running: false, unread: true }), NOW);
  assert.deepEqual(ready, { attention: "yours", reason: "ready", line: "PR merged" });

  const checks = attentionOf({}, sessionFacts({ exists: true, running: false, unread: true, checksPending: true }), NOW);
  assert.deepEqual(checks, { attention: "news", reason: "reply" });
});

test("a park ends: its person takes it back, writes in its session, or its time comes; one more reply does not end it", () => {
  const { tasks, create, phase, tick, at } = setup();
  phase.set("s1", { phase: "idle" });
  const made = create({ list: "main_u1", title: "看方案", id: "s1" });
  tasks.turnEnded("s1", "看看方案");
  // The person sets it aside until tomorrow: the to-do stays, and is its row's line.
  let task = tasks.park(made.id, at() + DAY, "明天上午");
  assert.deepEqual(
    [place(task), task.status.line, task.parkedBy, task.parkNote, task.needsKind],
    ["parked:parked", "看看方案", "person", "明天上午", "review"],
  );
  // One more reply in its session (a turn its assistant started, ending on no line) does not end it.
  phase.set("s1", { phase: "idle", unread: true });
  tasks.turnStarted("s1");
  tasks.turnEnded("s1", undefined);
  assert.deepEqual([place(tasks.get(made.id)), tasks.get(made.id)?.parkedBy], ["parked:parked", "person"]);
  // The new turn cleared its to-do; its person's park stays.
  assert.equal(tasks.get(made.id)?.needsKind, null);
  // (5) Taken back: where it stands without the park.
  assert.equal(place(tasks.unpark(made.id)), "news:reply");
  // (2) Its person writes in its session.
  tasks.park(made.id);
  tasks.personWrote(made.id);
  assert.deepEqual([place(tasks.get(made.id)), tasks.get(made.id)?.parkedAt], ["news:reply", null]);
  // (3) Its time comes with nothing else on it: back as itself, its note the line, until its person acts.
  phase.set("s1", { phase: "idle" });
  tasks.park(made.id, at() + DAY, "等财务确认金额");
  assert.equal(tasks.parkTimeCame(made.id), undefined, "not yet");
  tick(DAY);
  task = tasks.parkTimeCame(made.id)!;
  assert.deepEqual([place(task), task.status.line, task.parkedAt, task.wokeAt], ["yours:woke", "等财务确认金额", null, at()]);
  assert.equal(tasks.parkTimeCame(made.id), undefined, "once");
  tick(DAY);
  assert.equal(place(tasks.get(made.id)), "yours:woke");
  // A turn its assistant starts there is not its person acting on it.
  tasks.turnStarted("s1");
  assert.deepEqual([place(tasks.get(made.id)), tasks.get(made.id)?.status.line], ["yours:woke", "等财务确认金额"]);
  tasks.personWrote(made.id);
  assert.deepEqual([place(tasks.get(made.id)), tasks.get(made.id)?.wokeAt], ["quiet:idle", null]);
  // ... or with a to-do on it: the to-do comes back, as it was.
  tasks.turnEnded("s1", "看看草稿");
  tasks.park(made.id, at() + 1);
  tick(1);
  task = tasks.parkTimeCame(made.id)!;
  assert.deepEqual([place(task), task.status.line, task.wokeAt], ["yours:todo", "看看草稿", null]);
  // Parked again after it woke: parked, and it no longer says it woke.
  tasks.update(made.id, { needsKind: null });
  tasks.park(made.id, at() + 1, "x");
  tick(1);
  tasks.parkTimeCame(made.id);
  assert.equal(place(tasks.park(made.id)), "parked:parked");
  assert.equal(tasks.get(made.id)?.wokeAt, null);
  // A finished task cannot be set aside.
  tasks.close(made.id, "person");
  assert.throws(() => tasks.park(made.id), /done/);
});

test("a park its assistant or its session wrote ends with the session's next turn; its person's does not", () => {
  const { tasks, create, phase } = setup();
  phase.set("s1", { phase: "idle" });
  const a = create({ list: "main_u1", title: "等 Dana", id: "s1" });
  tasks.update(a.id, { waitingOn: "Dana 的报价" }, "session");
  tasks.turnStarted("s1");
  assert.deepEqual([place(tasks.get(a.id)), tasks.get(a.id)?.parkedAt], ["quiet:idle", null]);
  tasks.update(a.id, { waitingOn: "Dana 的报价" });
  tasks.turnStarted("s1");
  assert.equal(tasks.get(a.id)?.parkedAt, null);
  // Its person's park stays while the session goes on in the background, and an assistant cannot take it off.
  tasks.park(a.id, undefined, "先放着");
  tasks.turnStarted("s1");
  phase.set("s1", { phase: "running", activity: "running" });
  assert.deepEqual([place(tasks.get(a.id)), tasks.get(a.id)?.parkedBy], ["parked:parked", "person"]);
  tasks.update(a.id, { waitingOn: null });
  assert.equal(tasks.get(a.id)?.parkedBy, "person");
  // Something that needs its person ends it for good (the watch calls this when it finds the task blocked).
  phase.set("s1", { phase: "asking", question: "哪个？" });
  assert.equal(place(tasks.get(a.id)), "blocked:question");
  tasks.needsPerson(a.id);
  phase.set("s1", { phase: "idle" });
  assert.deepEqual([place(tasks.get(a.id)), tasks.get(a.id)?.parkedAt], ["quiet:idle", null]);
});

test("an assistant's park replaces its own to-do; its person's park keeps it, and it comes back with it", () => {
  const { tasks, create, phase, tick, at } = setup();
  phase.set("s1", { phase: "idle" });
  const a = create({ list: "main_u1", title: "发版", id: "s1" });
  tasks.turnEnded("s1", "需要你：看看方案");
  let task = tasks.update(a.id, { waitingOn: "等 CI 修好" });
  assert.deepEqual([place(task), task.needsKind, task.needsText, task.status.line], ["parked:parked", null, null, undefined]);
  tasks.update(a.id, { waitingOn: null });
  tasks.turnEnded("s1", "需要你：看看方案");
  task = tasks.park(a.id, at() + DAY);
  assert.deepEqual([place(task), task.needsText, task.status.line], ["parked:parked", "需要你：看看方案", "需要你：看看方案"]);
  tick(DAY);
  assert.deepEqual([place(tasks.get(a.id)), tasks.get(a.id)?.status.line], ["yours:todo", "需要你：看看方案"]);
});
