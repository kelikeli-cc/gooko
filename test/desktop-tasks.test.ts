// The task views' layout rules (apps/desktop/src/views/tasks/): the sidebar's map by project, the "For you" list, the
// counts, the Dock badge, the times "Later" offers and the words a row says. Where a task stands (`attention`,
// `reason`) is the server's; these only order, count and say it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { countDockBadge } from "../apps/desktop/electron/notifications.ts";
import type { Translate } from "../apps/desktop/src/i18n.ts";
import { formatMessage } from "../apps/desktop/src/i18nFormat.ts";
import en from "../apps/desktop/src/locales/en.json" with { type: "json" };
import zhCN from "../apps/desktop/src/locales/zh-CN.json" with { type: "json" };
import { folderMark, markOf, NO_PROJECT_FOLDER, tasksByProject, waitingCounts } from "../apps/desktop/src/views/tasks/sidebarTasks.ts";
import { dueState, linkLabel, localDay, nextWeekStart, offsetDay, taskLists, titleAndSummary } from "../apps/desktop/src/views/tasks/taskGroups.ts";
import {
  canPark,
  daysParked,
  doneTasks,
  filterCounts,
  parkedTasks,
  parkTimes,
  pickedTime,
  runningTasks,
  SUGGESTIONS_SHOWN,
  TASK_FILTERS,
  waitingSections,
} from "../apps/desktop/src/views/tasks/taskList.ts";
import { cardText, REASON_KEY, reasonText, reasonWord } from "../apps/desktop/src/views/tasks/taskReasons.ts";
import type { TaskAttention, TaskInfo, TaskReason } from "../src/protocol.ts";

let n = 0;
/** A task where the server put it: `reason` defaults to the zone's usual one. */
const task = (attention: TaskAttention, extra: Partial<TaskInfo> = {}): TaskInfo => ({
  id: `task_${++n}`,
  userId: "u1",
  list: "main_u1",
  title: `T${n}`,
  owner: "assistant",
  attention,
  reason: (
    { blocked: "question", yours: "todo", news: "reply", running: "running", parked: "parked", quiet: "idle", done: "done" } as const satisfies Record<
      TaskAttention,
      TaskReason
    >
  )[attention],
  priority: "medium",
  createdAt: n,
  updatedAt: n,
  ...extra,
});

const t = ((key: string, params?: Record<string, string | number>) => formatMessage(en, en, key, params)) as Translate;
const say = { when: (at: number) => `@${at}`, listName: (list: string) => (list === "assistant_u1_a1" ? "Pip" : "Gooko") };

test("inside a folder: by zone (stuck on you, your turn, new reply, running, quiet), then what is marked high, then the newest", () => {
  const tasks = [
    task("quiet", { id: "quiet", project: "app", updatedAt: 99 }),
    task("news", { id: "news", project: "app", updatedAt: 98 }),
    task("running", { id: "run", project: "app", updatedAt: 1 }),
    task("yours", { id: "yours-old", project: "app", updatedAt: 10 }),
    task("yours", { id: "yours-new", project: "app", updatedAt: 20 }),
    task("yours", { id: "yours-high", project: "app", updatedAt: 5, priority: "high" }),
    task("blocked", { id: "blocked", project: "app", updatedAt: 2, reason: "failed" }),
    task("done", { id: "done", project: "app", updatedAt: 100 }),
  ];
  assert.deepEqual(
    tasksByProject(tasks, ["app"])[0]?.tasks.map((x) => x.id),
    ["blocked", "yours-high", "yours-new", "yours-old", "news", "run", "quiet"],
  );
  // A low priority is not pushed down: only what is marked high is lifted.
  const low = task("quiet", { project: "app", priority: "low", updatedAt: 50 });
  const medium = task("quiet", { project: "app", updatedAt: 40 });
  assert.deepEqual(
    tasksByProject([medium, low], ["app"])[0]?.tasks.map((x) => x.id),
    [low.id, medium.id],
  );
});

test("set-aside tasks are collected at the end of their folder, the newest first, and do not set its mark", () => {
  const tasks = [
    task("parked", { id: "p-old", project: "app", updatedAt: 1 }),
    task("quiet", { id: "q", project: "app", updatedAt: 2 }),
    task("parked", { id: "p-new", project: "app", updatedAt: 3 }),
    task("parked", { id: "p-loose", updatedAt: 4 }),
  ];
  const [app, loose] = tasksByProject(tasks, ["app"]);
  assert.deepEqual([app?.tasks.map((x) => x.id), app?.parked.map((x) => x.id)], [["q"], ["p-new", "p-old"]]);
  assert.deepEqual([loose?.id, loose?.tasks.length, loose?.parked.map((x) => x.id)], [NO_PROJECT_FOLDER, 0, ["p-loose"]]);
  // A folded folder shows the most urgent mark of what is not set aside; set aside alone, none.
  assert.equal(folderMark([...(app?.tasks ?? []), ...(app?.parked ?? [])]), "none");
  assert.equal(folderMark(loose?.parked ?? []), "none");
});

test("a list filter keeps the lists in use in the sidebar's order", () => {
  const tasks = [task("blocked"), task("yours", { list: "assistant_u1_a1" }), task("quiet")];
  // The lists in use, in the sidebar's order; one whose assistant is gone still shows, last.
  assert.deepEqual(taskLists([...tasks, task("running", { list: "assistant_u1_gone" })], ["main_u1", "assistant_u1_a0", "assistant_u1_a1"]), [
    "main_u1",
    "assistant_u1_a1",
    "assistant_u1_gone",
  ]);
});

test("a due date against today", () => {
  assert.deepEqual(
    ["2026-12-12", "2026-12-13", "2026-12-14", "2027-01-01"].map((day) => dueState(day, "2026-12-13")),
    ["overdue", "today", "later", "later"],
  );
  assert.equal(localDay(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
});

test("a link is shown as what it points at, not its whole address", () => {
  assert.deepEqual(
    [
      "https://github.com/acme/app/pull/12/files?diff=split#r1",
      "https://github.com/acme/app/issues/7",
      "https://acme.atlassian.net/browse/ops-481?focusedCommentId=7",
      "https://linear.app/acme/issue/ENG-77/fix-the-login-loop",
      "https://acme.slack.com/archives/C0AB12CD/p1765432100123456?thread_ts=1765432100.123456",
      "https://www.example.com/docs/a-very-long-page-name-that-goes-on-and-on-and-on",
      "https://example.com",
      "not a link",
    ].map(linkLabel),
    [
      "GitHub · acme/app#12",
      "GitHub · acme/app#7",
      "Jira · OPS-481",
      "Linear · ENG-77",
      "Slack · acme",
      "example.com · a-very-long-page-name-that-…",
      "example.com",
      "not a link",
    ],
  );
});

test("the sidebar is a map: every project, an empty one too, then the tasks in none; a folded folder shows its most urgent mark", () => {
  const tasks = [
    task("running", { id: "run", project: "app" }),
    task("yours", { id: "ready", project: "app", reason: "ready" }),
    task("blocked", { id: "ask", project: "site" }),
    task("news", { id: "new", project: "app" }),
    task("blocked", { id: "err", project: "app", reason: "failed" }),
    task("quiet", { id: "mine", owner: "person", reason: "mine" }),
    task("quiet", { id: "gone-project", project: "deleted" }),
    task("done", { id: "done", project: "app" }),
  ];
  assert.deepEqual(
    tasksByProject(tasks, ["app", "site", "empty"]).map((folder) => [folder.kind, folder.id, folder.tasks.map((x) => x.id)]),
    [
      ["project", "app", ["err", "ready", "new", "run"]],
      ["project", "site", ["ask"]],
      ["project", "empty", []],
      ["none", NO_PROJECT_FOLDER, ["gone-project", "mine"]],
    ],
  );
  assert.deepEqual(
    tasksByProject([task("quiet", { id: "filed", project: "app" })], ["app"]).map((folder) => folder.id),
    ["app"],
  );
  // The marks: red dot, hollow circle, small dot, spinner, none; a folded folder's is its first row's.
  assert.deepEqual(
    (["blocked", "yours", "running", "news", "quiet", "parked", "done"] as const).map((attention) => markOf({ attention })),
    ["blocked", "yours", "running", "news", "none", "none", "done"],
  );
  assert.equal(folderMark(tasks.filter((x) => x.project === "app")), "blocked");
  assert.equal(folderMark([task("running"), task("news")]), "news");
  assert.equal(folderMark([task("quiet"), task("running")]), "running");
  assert.equal(folderMark([]), "none");
});

test("the For you row counts what is stuck on the person (red) apart from what is their turn or new (grey)", () => {
  const tasks = [
    task("blocked"),
    task("blocked", { reason: "failed" }),
    task("yours"),
    task("yours", { reason: "woke" }),
    task("news"),
    task("running"),
    task("parked"),
    task("quiet"),
    task("done"),
  ];
  assert.deepEqual(waitingCounts(tasks), { blocked: 2, others: 3 });
  assert.deepEqual(waitingCounts([]), { blocked: 0, others: 0 });
  // The page's filters: For you counts the same five rows, Set aside its own; there is no "All" any more.
  assert.deepEqual(filterCounts(tasks), { waiting: 5, parked: 1 });
  assert.deepEqual([...TASK_FILTERS], ["waiting", "parked", "done"]);
});

test("the For you list: running in one line, then stuck on you, your turn, new replies, each newest first; set aside and done apart", () => {
  const tasks = [
    task("news", { id: "news", updatedAt: 9 }),
    task("yours", { id: "yours-old", updatedAt: 1 }),
    task("yours", { id: "yours-new", updatedAt: 8 }),
    task("blocked", { id: "blocked", updatedAt: 2 }),
    task("running", { id: "run-a", updatedAt: 3 }),
    task("running", { id: "run-b", updatedAt: 4 }),
    task("parked", { id: "parked-old", parkedAt: 10 }),
    task("parked", { id: "parked-new", parkedAt: 20 }),
    task("quiet", { id: "quiet" }),
    task("done", { id: "done-old", doneAt: 5 }),
    task("done", { id: "done-new", doneAt: 50, auto: true }),
  ];
  assert.deepEqual(
    waitingSections(tasks).map((section) => [section.zone, section.tasks.map((x) => x.id)]),
    [
      ["blocked", ["blocked"]],
      ["yours", ["yours-new", "yours-old"]],
      ["news", ["news"]],
    ],
  );
  // A section with nothing in it is not there.
  assert.deepEqual(
    waitingSections([task("news")]).map((section) => section.zone),
    ["news"],
  );
  assert.deepEqual(waitingSections([task("quiet"), task("running")]), []);
  assert.deepEqual(
    runningTasks(tasks).map((x) => x.id),
    ["run-b", "run-a"],
  );
  assert.deepEqual(
    parkedTasks(tasks).map((x) => x.id),
    ["parked-new", "parked-old"],
  );
  assert.deepEqual(
    doneTasks(tasks).map((x) => x.id),
    ["done-new", "done-old"],
  );
  assert.equal(SUGGESTIONS_SHOWN, 3);
});

test("Later is offered on an open task that is neither stuck on the person nor set aside already", () => {
  const all: TaskAttention[] = ["blocked", "yours", "news", "running", "parked", "quiet", "done"];
  assert.deepEqual(
    all.map((attention) => [attention, canPark({ attention })]),
    [
      ["blocked", false],
      ["yours", true],
      ["news", true],
      ["running", true],
      ["parked", false],
      ["quiet", true],
      ["done", false],
    ],
  );
});

test("the Dock badge counts, of the tasks, only what is stuck on the person", () => {
  assert.equal(countDockBadge([], [task("blocked"), task("blocked", { reason: "failed" }), task("yours"), task("news"), task("parked"), task("done")]), 2);
  assert.equal(countDockBadge([], []), 0);
  // What arrives is not assumed well-formed.
  assert.equal(countDockBadge([], [null, undefined, {}]), 0);
});

test("what is typed for a new task: its first line is the title, the rest says more", () => {
  assert.deepEqual(titleAndSummary("  续签域名 \n"), { title: "续签域名" });
  assert.deepEqual(titleAndSummary("修登录\n\nSafari 上会循环重定向\n先看 cookie"), { title: "修登录", summary: "Safari 上会循环重定向\n先看 cookie" });
  // A long single line stays whole in the summary; the title is its beginning.
  const long = "长".repeat(150);
  const clipped = titleAndSummary(long);
  assert.deepEqual([clipped.title.length, clipped.title.endsWith("…"), clipped.summary], [120, true, long]);
});

test("due-date presets compute local offset days and always advance to a future Monday", () => {
  // 2026-12-14 is a Monday; nextWeekStart must advance a full week to 2026-12-21.
  const mon = new Date(2026, 11, 14, 10, 0, 0);
  assert.equal(offsetDay(0, mon), "2026-12-14");
  assert.equal(offsetDay(1, mon), "2026-12-15");
  assert.equal(nextWeekStart(mon), "2026-12-21");
  // 2026-12-13 is a Sunday; nextWeekStart is the next day, 2026-12-14.
  const sun = new Date(2026, 11, 13, 22, 30, 0);
  assert.equal(nextWeekStart(sun), "2026-12-14");
  // Where the working week starts on Sunday (weekStart 0): from Monday, the coming Sunday; on a Sunday, a week ahead.
  assert.equal(nextWeekStart(mon, 0), "2026-12-20");
  assert.equal(nextWeekStart(sun, 0), "2026-12-20");
  // Saturday (6), from Thursday 2026-12-17.
  assert.equal(nextWeekStart(new Date(2026, 11, 17, 12), 6), "2026-12-19");
  // Month rollover.
  const endOfMonth = new Date(2026, 11, 31, 12, 0, 0);
  assert.equal(offsetDay(1, endOfMonth), "2027-01-01");
});

test("Later offers 18:00 today (not in the evening), 9:00 tomorrow and 9:00 next Monday; a picked time must be ahead", () => {
  const at = (month: number, day: number, hour: number, minute = 0) => new Date(2026, month, day, hour, minute).getTime();
  // Thursday 2026-12-17, mid-morning.
  assert.deepEqual(parkTimes(new Date(2026, 11, 17, 10, 30)), { later: at(11, 17, 18), tomorrow: at(11, 18, 9), nextWeek: at(11, 21, 9) });
  // In the evening "later today" would be tomorrow morning: it is not offered.
  assert.deepEqual(parkTimes(new Date(2026, 11, 17, 17, 0)), { tomorrow: at(11, 18, 9), nextWeek: at(11, 21, 9) });
  // On a Monday, next Monday is a week ahead; on a Sunday it is tomorrow; across the year's end.
  assert.equal(parkTimes(new Date(2026, 11, 14, 8, 0)).nextWeek, at(11, 21, 9));
  assert.equal(parkTimes(new Date(2026, 11, 13, 8, 0)).nextWeek, at(11, 14, 9));
  // Where the working week starts on Sunday: 9:00 the coming Sunday, a week ahead on a Sunday.
  assert.equal(parkTimes(new Date(2026, 11, 17, 10, 30), 0).nextWeek, at(11, 20, 9));
  assert.equal(parkTimes(new Date(2026, 11, 13, 8, 0), 0).nextWeek, at(11, 20, 9));
  assert.equal(parkTimes(new Date(2026, 11, 31, 20, 0)).tomorrow, new Date(2027, 0, 1, 9).getTime());
  // Picked by hand: an <input type="datetime-local"> value, read as local time.
  const now = at(11, 17, 10);
  assert.equal(pickedTime("2026-12-20T15:30", now), at(11, 20, 15, 30));
  assert.equal(pickedTime("2026-12-17T09:00", now), undefined);
  assert.equal(pickedTime("", now), undefined);
  assert.equal(pickedTime("not a time", now), undefined);
  // How long it has been set aside, in whole days.
  assert.deepEqual([daysParked(undefined, now), daysParked(now - 3_600_000, now), daysParked(now - 3 * 86_400_000 - 1, now)], [0, 0, 3]);
});

test("every reason has its words in both languages, and a row says the server's line, led by the reason where the line alone would not say why", () => {
  const reasons: TaskReason[] = ["question", "failed", "todo", "ready", "woke", "due", "reply", "running", "parked", "idle", "no_session", "mine", "done"];
  assert.deepEqual(Object.keys(REASON_KEY).sort(), [...reasons].sort());
  for (const key of Object.values(REASON_KEY)) {
    assert.ok(Object.hasOwn(en, key), `en: ${key}`);
    assert.ok(Object.hasOwn(zhCN, key), `zh-CN: ${key}`);
  }
  const now = new Date(2026, 11, 17, 10).getTime();
  const line = (extra: Partial<TaskInfo> & Pick<TaskInfo, "attention" | "reason">) => reasonText(task(extra.attention, extra), t, { ...say, now });
  assert.equal(line({ attention: "blocked", reason: "question", line: "Which timeout?" }), "Which timeout?");
  assert.equal(line({ attention: "blocked", reason: "question" }), "Needs your answer");
  assert.equal(line({ attention: "blocked", reason: "failed", line: "Setup failed" }), "Setup failed");
  assert.equal(line({ attention: "yours", reason: "todo", line: "Needs you: look at the draft" }), "Needs you: look at the draft");
  assert.equal(line({ attention: "yours", reason: "ready", line: "PR #12 merged" }), "Can be marked as done: PR #12 merged");
  assert.equal(line({ attention: "yours", reason: "woke", line: "waiting on the invoice" }), "Time’s up: waiting on the invoice");
  assert.equal(line({ attention: "yours", reason: "woke" }), "Time’s up");
  assert.equal(line({ attention: "news", reason: "reply", line: "The comparison is done" }), "The comparison is done");
  // A running task says what keeps it busy.
  assert.equal(line({ attention: "running", reason: "running", activity: "jobs" }), "Running a command");
  // An idle one whose pull request's checks run says so, before what it is about.
  assert.equal(line({ attention: "quiet", reason: "idle", activity: "checks", summary: "Fix the export" }), "Waiting for checks");
  assert.equal(line({ attention: "running", reason: "running", activity: "handing_back", list: "assistant_u1_a1" }), "Handing back to Pip");
  // Set aside: its note, how long, until when.
  assert.equal(
    line({ attention: "parked", reason: "parked", parkNote: "waiting on alice", parkedAt: now - 3 * 86_400_000, parkUntil: now + 1000 }),
    `waiting on alice · Set aside 3 days ago · Until @${now + 1000}`,
  );
  assert.equal(line({ attention: "parked", reason: "parked", parkedAt: now - 86_400_000 }), "Set aside 1 day ago");
  assert.equal(line({ attention: "parked", reason: "parked", parkedAt: now }), "Set aside");
  assert.equal(line({ attention: "quiet", reason: "idle", summary: "Migrate the orders table" }), "Migrate the orders table");
  assert.equal(line({ attention: "quiet", reason: "no_session" }), "Not started");
  assert.equal(line({ attention: "done", reason: "done", auto: true }), "Marked as done automatically");
  assert.equal(line({ attention: "done", reason: "done", doneNote: "Shipped" }), "Shipped");
  assert.equal(reasonWord(task("yours", { reason: "due" }), t, say), "Due");
});

test("a task card says where it stands once: the reason, then the row's line unless it already leads with the reason", () => {
  const now = new Date(2026, 11, 17, 10).getTime();
  const card = (extra: Partial<TaskInfo> & Pick<TaskInfo, "attention" | "reason">) => cardText(task(extra.attention, extra), t, { ...say, now });
  assert.equal(card({ attention: "yours", reason: "woke", line: "waiting on the invoice" }), "Time’s up: waiting on the invoice");
  assert.equal(card({ attention: "yours", reason: "woke" }), "Time’s up");
  assert.equal(card({ attention: "yours", reason: "ready", line: "PR #12 merged" }), "Can be marked as done: PR #12 merged");
  assert.equal(card({ attention: "parked", reason: "parked", parkedAt: now - 3 * 86_400_000 }), "Set aside 3 days ago");
  assert.equal(card({ attention: "parked", reason: "parked", parkNote: "waiting on alice", parkedAt: now }), "Set aside · waiting on alice");
  assert.equal(card({ attention: "blocked", reason: "question", line: "Which timeout?" }), "Needs your answer · Which timeout?");
  assert.equal(card({ attention: "blocked", reason: "question" }), "Needs your answer");
  // The summary is shown whole under the line: not a second time in it.
  assert.equal(card({ attention: "quiet", reason: "idle", summary: "Migrate the orders table" }), "Idle");
});
