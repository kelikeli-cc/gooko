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
import { isReadOnly } from "../apps/desktop/src/views/conversation/readOnly.ts";
import { folderMark, markOf, NO_PROJECT_FOLDER, tasksByProject, waitingCounts } from "../apps/desktop/src/views/tasks/sidebarTasks.ts";
import { linkLabel } from "../apps/desktop/src/views/tasks/taskGroups.ts";
import {
  canPark,
  daysParked,
  doneGroups,
  filterCounts,
  parkedTasks,
  parkTimes,
  pickedTime,
  runningTasks,
  SUGGESTIONS_SHOWN,
  TASK_FILTERS,
  waitingSections,
} from "../apps/desktop/src/views/tasks/taskList.ts";
import { REASON_KEY, reasonText } from "../apps/desktop/src/views/tasks/taskReasons.ts";
import type { TaskAttention, TaskInfo, TaskReason } from "../src/protocol.ts";

let n = 0;
/** A task where the server put it: `reason` defaults to the zone's usual one. */
const task = (attention: TaskAttention, extra: Partial<TaskInfo> = {}): TaskInfo => ({
  id: `task_${++n}`,
  userId: "u1",
  list: "main_u1",
  title: `T${n}`,
  attention,
  reason: (
    { blocked: "question", yours: "todo", news: "reply", running: "running", parked: "parked", quiet: "idle", done: "done" } as const satisfies Record<
      TaskAttention,
      TaskReason
    >
  )[attention],
  createdAt: n,
  updatedAt: n,
  ...extra,
});

const t = ((key: string, params?: Record<string, string | number>) => formatMessage(en, en, key, params)) as Translate;
const say = { when: (at: number) => `@${at}`, listName: (list: string) => (list === "assistant_u1_a1" ? "Pip" : "Gooko") };

test("inside a folder: what waits on you (stopped on you before your turn), new reply, running, quiet, each newest first", () => {
  const tasks = [
    task("quiet", { id: "quiet", project: "app", updatedAt: 99 }),
    task("news", { id: "news", project: "app", updatedAt: 98 }),
    task("running", { id: "run", project: "app", updatedAt: 1 }),
    task("yours", { id: "yours-old", project: "app", updatedAt: 10 }),
    task("yours", { id: "yours-new", project: "app", updatedAt: 20 }),
    task("blocked", { id: "blocked", project: "app", updatedAt: 2, reason: "failed" }),
    task("done", { id: "done", project: "app", updatedAt: 100 }),
  ];
  assert.deepEqual(
    tasksByProject(tasks, ["app"])[0]?.tasks.map((x) => x.id),
    ["blocked", "yours-new", "yours-old", "news", "run", "quiet"],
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
    task("quiet", { id: "loose" }),
    task("quiet", { id: "gone-project", project: "deleted" }),
    task("done", { id: "done", project: "app" }),
  ];
  assert.deepEqual(
    tasksByProject(tasks, ["app", "site", "empty"]).map((folder) => [folder.kind, folder.id, folder.tasks.map((x) => x.id)]),
    [
      ["project", "app", ["err", "ready", "new", "run"]],
      ["project", "site", ["ask"]],
      ["project", "empty", []],
      ["none", NO_PROJECT_FOLDER, ["gone-project", "loose"]],
    ],
  );
  assert.deepEqual(
    tasksByProject([task("quiet", { id: "filed", project: "app" })], ["app"]).map((folder) => folder.id),
    ["app"],
  );
  // The marks: one red dot for all that waits on the person, small dot, spinner, none; a folded folder's is its first row's.
  assert.deepEqual(
    (["blocked", "yours", "running", "news", "quiet", "parked", "done"] as const).map((attention) => markOf({ attention })),
    ["waiting", "waiting", "running", "news", "none", "none", "done"],
  );
  assert.equal(folderMark(tasks.filter((x) => x.project === "app")), "waiting");
  assert.equal(folderMark([task("running"), task("news")]), "news");
  assert.equal(folderMark([task("quiet"), task("running")]), "running");
  assert.equal(folderMark([]), "none");
});

test("the For you row counts what waits on the person (red) apart from new replies (grey)", () => {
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
  assert.deepEqual(waitingCounts(tasks), { waiting: 4, news: 1 });
  assert.deepEqual(waitingCounts([]), { waiting: 0, news: 0 });
  // The page's filters: For you counts the same five rows, Set aside its own; there is no "All" any more.
  assert.deepEqual(filterCounts(tasks), { waiting: 5, parked: 1 });
  assert.deepEqual([...TASK_FILTERS], ["waiting", "parked", "done"]);
});

test("the For you list: running in one line, then what waits on you (stopped on you first), new replies, each newest first; set aside and done apart", () => {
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
    task("done", { id: "done", doneAt: 5 }),
  ];
  assert.deepEqual(
    waitingSections(tasks).map((section) => [section.zone, section.tasks.map((x) => x.id)]),
    [
      ["waiting", ["blocked", "yours-new", "yours-old"]],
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
  const reasons: TaskReason[] = ["question", "failed", "todo", "ready", "woke", "reply", "running", "parked", "idle", "done"];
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
  assert.equal(line({ attention: "done", reason: "done", auto: true, summary: "Fix the export" }), "Fix the export");
  assert.equal(line({ attention: "done", reason: "done", doneNote: "Shipped" }), "Shipped");
});

test("what is done, by when: older pages and the last days' live list as one, without what was opened again", () => {
  const now = new Date(2026, 11, 17, 10);
  const done = (id: string, daysAgo: number, hour = 9) => task("done", { id, doneAt: new Date(2026, 11, 17 - daysAgo, hour).getTime() });
  const pages = [done("yesterday", 1), done("reopened", 2), done("six-days", 6), done("seven-days", 7), done("months", 100)];
  const live = [done("late-today", 0, 9), done("early-today", 0, 0), done("yesterday", 1), task("quiet", { id: "reopened" })];
  assert.deepEqual(
    doneGroups(pages, live, now).map((group) => [group.span, group.tasks.map((x) => x.id)]),
    [
      ["today", ["late-today", "early-today"]],
      ["yesterday", ["yesterday"]],
      ["week", ["six-days"]],
      ["month", ["seven-days"]],
      ["earlier", ["months"]],
    ],
  );
});

test("a finished task can be written in; a routine's run and a removed assistant are only looked at", () => {
  assert.equal(isReadOnly("t1", { kind: "session", setup: "archived" }), false);
  assert.equal(isReadOnly("t1", undefined), false);
  assert.equal(isReadOnly("run-r1", undefined), true);
  assert.equal(isReadOnly("a1", { kind: "assistant", setup: "archived" }), true);
  assert.equal(isReadOnly("a1", { kind: "assistant", setup: "ready" }), false);
});
