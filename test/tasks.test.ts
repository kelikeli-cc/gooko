// Tasks: where one stands is worked out from
// its session's facts, its marks, its park and the time (src/tasks/state.ts), and the marks and parks follow a few rules
// when they are written (src/tasks/tasks.ts).

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import type { TaskAttention, TaskReason } from "../src/protocol.ts";
import { attentionOf, DONE_BY_SERVER, localDay, type SessionFacts, type SessionPhase, sessionFacts, type TaskMarks } from "../src/tasks/state.ts";
import { TaskStore } from "../src/tasks/store.ts";
import { DONE_VISIBLE_MS, Tasks } from "../src/tasks/tasks.ts";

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
const TODAY = localDay(NOW);
const YESTERDAY = localDay(NOW - DAY);
const TOMORROW = localDay(NOW + DAY);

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
  const assistant = task.owner === "assistant";
  if (assistant && (facts.phase === "asking" || task.needsKind === "input")) return ["blocked", "question"];
  if (assistant && facts.phase === "failed") return ["blocked", "failed"];
  const timeCame = task.parkUntil != null && task.parkUntil <= now;
  if (task.parkedAt && !timeCame) return ["parked", "parked"];
  if (assistant && task.needsKind === "review") return ["yours", "todo"];
  if (assistant && task.proposedDone) return ["yours", "ready"];
  if (task.wokeAt || (task.parkedAt && timeCame)) return ["yours", "woke"];
  if (!assistant) return task.dueOn && task.dueOn <= localDay(now) ? ["yours", "due"] : ["quiet", "mine"];
  if (facts.phase === "running" || facts.handingBack) return ["running", "running"];
  if (facts.phase === "idle") return facts.unread ? ["news", "reply"] : ["quiet", "idle"];
  return ["quiet", "no_session"];
}

/** Which reasons each place has (src/protocol.ts `TaskReason`). */
const REASONS: Record<TaskAttention, readonly TaskReason[]> = {
  done: ["done"],
  blocked: ["question", "failed"],
  parked: ["parked"],
  yours: ["todo", "ready", "woke", "due"],
  running: ["running"],
  news: ["reply"],
  quiet: ["idle", "no_session", "mine"],
};

test("a task's place is the first row that holds, whatever marks, parks and facts pile up", () => {
  const phases: SessionPhase[] = ["running", "asking", "failed", "idle", "none"];
  let checked = 0;
  for (const owner of ["assistant", "person"] as const)
    for (const doneAt of [null, 5])
      for (const needsKind of [null, "input", "review"] as const)
        for (const proposedDone of [false, true])
          for (const park of ["none", "open", "later", "came"] as const)
            for (const wokeAt of [null, NOW - 1])
              for (const dueOn of [null, YESTERDAY, TOMORROW])
                for (const phase of phases)
                  for (const unread of [false, true]) {
                    const task: TaskMarks = {
                      owner,
                      doneAt,
                      needsKind,
                      needsText: "N",
                      proposedDone,
                      doneNote: "done",
                      dueOn,
                      ...(park === "none" ? {} : { parkedAt: NOW - DAY, parkNote: "P" }),
                      ...(park === "later" ? { parkUntil: NOW + DAY } : park === "came" ? { parkUntil: NOW - 1 } : {}),
                      wokeAt,
                    };
                    const facts = factsOf(phase, phase === "idle" ? { unread } : {});
                    const { attention, reason } = attentionOf(task, facts, NOW);
                    assert.deepEqual([attention, reason], expectedPlace(task, facts, NOW), JSON.stringify({ task, facts }));
                    checked++;
                  }
  assert.equal(checked, 5760);
});

test("the order, row by row: what each place says on its row", () => {
  const mine: TaskMarks = { owner: "assistant" };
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
  // yours: a to-do, a result ready to finish, a park whose time came (its note), the person's own due today.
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
  assert.deepEqual(at({ owner: "person", dueOn: TODAY }), { attention: "yours", reason: "due" });
  assert.deepEqual(at({ owner: "person", dueOn: YESTERDAY }), { attention: "yours", reason: "due" });
  // running: its session, a result on its way to the assistant; before a new reply.
  assert.deepEqual(at(mine, factsOf("running", { activity: "queued" })), { attention: "running", reason: "running", activity: "queued" });
  assert.deepEqual(at(mine, { phase: "idle", handingBack: true }), { attention: "running", reason: "running", activity: "handing_back" });
  // news, then quiet; its pull request's checks hide no reply and are only said.
  assert.deepEqual(at(mine, { phase: "idle", unread: true }), { attention: "news", reason: "reply" });
  assert.deepEqual(at(mine, { phase: "idle", unread: true, checksPending: true }), { attention: "news", reason: "reply" });
  assert.deepEqual(at(mine, { phase: "idle", checksPending: true }), { attention: "quiet", reason: "idle", activity: "checks" });
  assert.deepEqual(at(mine), { attention: "quiet", reason: "idle" });
  assert.deepEqual(at(mine, { phase: "none" }), { attention: "quiet", reason: "no_session" });
  assert.deepEqual(at({ owner: "person", dueOn: TOMORROW }), { attention: "quiet", reason: "mine" });
  // A person can set their own to-do aside: parked, whatever its date.
  assert.deepEqual(at({ owner: "person", dueOn: YESTERDAY, ...parked }), { attention: "parked", reason: "parked" });
});

propTest(
  "any marks, session, park and time give exactly one place and one reason, in the order",
  property(
    gen.constantFrom<"assistant" | "person">("assistant", "person"),
    gen.bool(),
    gen.constantFrom<"input" | "review" | null>(null, "input", "review"),
    gen.bool(),
    gen.constantFrom<SessionPhase>("running", "asking", "failed", "idle", "none"),
    gen.bool(),
    gen.bool(),
    gen.bool(),
    gen.option(gen.int(-3 * DAY, 3 * DAY)),
    gen.option(gen.int(-3 * DAY, 3 * DAY)),
    gen.option(gen.int(-3, 3)),
    gen.bool(),
    (owner, done, needsKind, proposedDone, phase, unread, checksPending, handingBack, parkedAgo, untilIn, dueIn, woke) => {
      const task: TaskMarks = {
        owner,
        doneAt: done ? NOW - DAY : null,
        needsKind,
        proposedDone,
        ...(parkedAgo == null ? {} : { parkedAt: NOW - Math.abs(parkedAgo) - 1, parkNote: "note" }),
        ...(untilIn == null ? {} : { parkUntil: NOW + untilIn }),
        ...(dueIn == null ? {} : { dueOn: localDay(NOW + dueIn * DAY) }),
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
  const tasks = new Tasks({ store: new TaskStore(new DatabaseSync(":memory:")), facts: (id) => phase.get(id) ?? { phase: "none" }, now: () => now });
  return { tasks, phase, tick: (ms: number) => (now += ms), at: () => now };
}

const place = (task: { status: { attention: string; reason: string } } | undefined) => (task ? `${task.status.attention}:${task.status.reason}` : "gone");

test("the marks of a stop are cleared by the next turn and take each other off; a park its assistant wrote is one of them", () => {
  const { tasks, phase, tick } = setup();
  phase.set("s1", { phase: "idle" });
  const made = tasks.create({ userId: "u1", list: "main_u1", title: "询价", sessionId: "s1" });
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
  const { tasks, phase } = setup();
  phase.set("s1", { phase: "idle", unread: true });
  const made = tasks.create({ userId: "u1", list: "main_u1", title: "改按钮", sessionId: "s1" });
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
  // A finished task and the person's own take no line.
  const own = tasks.create({ userId: "u1", list: "main_u1", title: "自己的", owner: "person", sessionId: "s2" });
  tasks.turnEnded("s2", "看看");
  assert.deepEqual([tasks.get(own.id)?.needsKind, place(tasks.get(own.id))], [null, "quiet:mine"]);
  tasks.close(made.id, "person");
  tasks.turnEnded("s1", "再看看");
  assert.equal(tasks.get(made.id)?.needsKind, null);
});

test("a merged pull request finishes a task, or makes it ready to close, only when nothing says otherwise", () => {
  const { tasks, phase } = setup();
  const task = tasks.create({ userId: "u1", list: "main_u1", title: "修登录", sessionId: "s1" });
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

test("taken back by the person a task is theirs whatever was on it; done, reopened, archived", () => {
  const { tasks, phase } = setup();
  const task = tasks.create({ userId: "u1", list: "main_u1", title: "订会议室", sessionId: "s1" });
  phase.set("s1", { phase: "failed", error: "boom" });
  tasks.update(task.id, { waitingOn: "卡住了" });
  assert.throws(() => tasks.update(tasks.update(task.id, { owner: "person" }).id, { waitingOn: "Dana" }), /the person's own/);
  let mine = tasks.get(task.id)!;
  assert.deepEqual([place(mine), mine.sessionId, mine.pastSessions, mine.parkedAt], ["quiet:mine", null, ["s1"], null]);
  // A person's own task is never made with a mark of an assistant's work, and a refused call leaves nothing behind.
  assert.throws(() => tasks.create({ userId: "u1", list: "main_u1", title: "自己的事", owner: "person", marks: { waitingOn: "Dana" } }), /the person's own/);
  assert.equal(tasks.list("u1").length, 1);
  // Handed back, in the same call that says what it waits on: the mark is the assistant's again.
  mine = tasks.update(task.id, { owner: "assistant", waitingOn: "Dana" });
  assert.deepEqual([mine.owner, place(mine), mine.parkNote], ["assistant", "parked:parked", "Dana"]);
  mine = tasks.update(task.id, { waitingOn: null });
  // A session worked on it before and none does now: nobody is on it.
  assert.equal(place(mine), "quiet:no_session");
  // A new session takes it up; the one before stays in its history.
  phase.set("s2", { phase: "running", activity: "running" });
  mine = tasks.attachSession(task.id, "s2");
  assert.deepEqual([mine.sessionId, mine.pastSessions, place(mine)], ["s2", ["s1"], "running:running"]);
  assert.equal(tasks.ofSession("s2")?.id, task.id);
  tasks.sessionGone("s2");
  assert.deepEqual([tasks.get(task.id)?.sessionId, tasks.get(task.id)?.pastSessions], [null, ["s1", "s2"]]);

  // Closed while it is set aside: done, and the park says nothing any more.
  tasks.update(task.id, { owner: "assistant", waitingOn: "Dana" }, "session");
  assert.equal(tasks.get(task.id)?.markedBy, "session");
  const done = tasks.close(task.id, "person");
  assert.deepEqual([place(done), done.doneBy, done.parkedAt, done.parkNote], ["done:done", "person", null, null]);
  assert.equal(place(tasks.reopen(task.id)), "quiet:no_session");
  tasks.archive(task.id);
  assert.deepEqual(tasks.list("u1"), []);
  assert.throws(() => tasks.update(task.id, { title: "x" }), /no such task/);
  assert.equal(place(tasks.archive(task.id, false)), "quiet:no_session");
});

test("lists keep a finished task for three days; the one already there is found by source or by title", () => {
  const { tasks, tick } = setup();
  const a = tasks.create({ userId: "u1", list: "main_u1", title: "  Prime   周报 ", sourceKey: "jira:OK-1" });
  const b = tasks.create({ userId: "u1", list: "assistant_u1_work", title: "别的事", owner: "person" });
  tasks.create({ userId: "u2", list: "main_u2", title: "Prime 周报" });
  assert.equal(a.title, "Prime 周报");
  assert.deepEqual(
    tasks
      .list("u1")
      .map((t) => t.id)
      .sort(),
    [a.id, b.id].sort(),
  );
  assert.deepEqual(
    tasks.list("u1", { list: "assistant_u1_work" }).map((t) => t.id),
    [b.id],
  );
  assert.equal(tasks.existing("u1", "main_u1", { title: "prime 周报" })?.id, a.id);
  assert.equal(tasks.existing("u1", "assistant_u1_work", { title: "prime 周报" }), undefined, "another list: not the same task by title alone");
  assert.equal(tasks.existing("u1", "assistant_u1_work", { title: "x", sourceKey: "jira:OK-1" })?.id, a.id, "the same source is the same thing anywhere");
  assert.equal(tasks.existing("u2", "main_u2", { sourceKey: "jira:OK-1" }), undefined, "never across people");

  tasks.close(a.id, "person");
  tick(DONE_VISIBLE_MS - 1000);
  assert.equal(tasks.existing("u1", "main_u1", { sourceKey: "jira:OK-1" })?.id, a.id, "just finished: not started again");
  tick(2000);
  assert.deepEqual(
    tasks.list("u1").map((t) => t.id),
    [b.id],
  );
});

test("what changed since last looked at: the first look only takes stock; what the person did is theirs", () => {
  const { tasks, phase } = setup();
  const task = tasks.create({ userId: "u1", list: "main_u1", title: "查日志", sessionId: "s1" });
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
  const other = tasks.create({ userId: "u1", list: "main_u1", title: "另一件", owner: "person" });
  seen = tasks.changes("u1");
  assert.deepEqual(
    seen.transitions.map((t) => [t.task.id, t.from, place(t.task)]),
    [[other.id, undefined, "quiet:mine"]],
  );
  assert.deepEqual(tasks.owners(), ["u1"]);
});

test("a result on its way keeps a stopped task running, its pull request's checks do not; a question or a to-do still comes first", () => {
  const review = attentionOf(
    { owner: "assistant", needsKind: "review", needsText: "Merge PR" },
    sessionFacts({ exists: true, running: false, unread: true, checksPending: true, handingBack: true }),
    NOW,
  );
  assert.deepEqual(review, { attention: "yours", reason: "todo", line: "Merge PR" });

  const asking = attentionOf(
    { owner: "assistant" },
    sessionFacts({ exists: true, running: false, pendingQuestions: ["Ship it?"], unread: true, checksPending: true }),
    NOW,
  );
  assert.deepEqual(asking, { attention: "blocked", reason: "question", line: "Ship it?" });

  const ready = attentionOf(
    { owner: "assistant", proposedDone: true, doneNote: "PR merged" },
    sessionFacts({ exists: true, running: false, unread: true }),
    NOW,
  );
  assert.deepEqual(ready, { attention: "yours", reason: "ready", line: "PR merged" });

  const checks = attentionOf({ owner: "assistant" }, sessionFacts({ exists: true, running: false, unread: true, checksPending: true }), NOW);
  assert.deepEqual(checks, { attention: "news", reason: "reply" });
});

test("a park ends: its person takes it back, writes in its session, or its time comes; one more reply does not end it", () => {
  const { tasks, phase, tick, at } = setup();
  phase.set("s1", { phase: "idle" });
  const made = tasks.create({ userId: "u1", list: "main_u1", title: "看方案", sessionId: "s1" });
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
  const { tasks, phase } = setup();
  phase.set("s1", { phase: "idle" });
  const a = tasks.create({ userId: "u1", list: "main_u1", title: "等 Dana", sessionId: "s1" });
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
  const { tasks, phase, tick, at } = setup();
  phase.set("s1", { phase: "idle" });
  const a = tasks.create({ userId: "u1", list: "main_u1", title: "发版", sessionId: "s1" });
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
