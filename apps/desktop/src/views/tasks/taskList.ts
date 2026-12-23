// The "For you" page is a list: across projects, only what waits on
// the person, then what is set aside, then what is done; and the times "Later" offers. No React: tested from Node
// (test/desktop-tasks.test.ts).
import type { TaskInfo } from "../../../../../src/protocol.ts";
import { byNewest, byZone, waitsOnPerson } from "./sidebarTasks.ts";
import { daysToWeekStart } from "./taskGroups.ts";

/** The page's filters. */
export const TASK_FILTERS = ["waiting", "parked", "done"] as const;
export type TaskFilter = (typeof TASK_FILTERS)[number];

/** The sections of the "For you" filter, top to bottom. */
export type WaitingZone = "waiting" | "news";

/**
 * Whether "Later" is offered: on an open task that is neither stopped on the person (a park would end at once, and the
 * server refuses it) nor set aside already ("Look now" is offered there instead).
 */
export const canPark = (task: Pick<TaskInfo, "attention">): boolean => task.attention !== "blocked" && task.attention !== "parked" && task.attention !== "done";

/** Suggestions shown before "N more suggestions". */
export const SUGGESTIONS_SHOWN = 3;

/** The sections that have tasks: what waits on the person (what is stopped on them first), then new replies, each newest first. */
export function waitingSections(tasks: readonly TaskInfo[]): { readonly zone: WaitingZone; readonly tasks: readonly TaskInfo[] }[] {
  const sections = [
    { zone: "waiting" as const, tasks: tasks.filter(waitsOnPerson).sort(byZone) },
    { zone: "news" as const, tasks: tasks.filter((task) => task.attention === "news").sort(byNewest) },
  ];
  return sections.filter((section) => section.tasks.length > 0);
}

/** What runs now, for the one line at the top of the "For you" filter. */
export const runningTasks = (tasks: readonly TaskInfo[]): TaskInfo[] => tasks.filter((task) => task.attention === "running").sort(byNewest);

/** What is set aside, the latest set aside first. */
export const parkedTasks = (tasks: readonly TaskInfo[]): TaskInfo[] =>
  tasks.filter((task) => task.attention === "parked").sort((a, b) => (b.parkedAt ?? 0) - (a.parkedAt ?? 0) || byNewest(a, b));

/** What is done, the latest done first. */
export const doneTasks = (tasks: readonly TaskInfo[]): TaskInfo[] =>
  tasks.filter((task) => task.attention === "done").sort((a, b) => (b.doneAt ?? b.updatedAt) - (a.doneAt ?? a.updatedAt) || a.id.localeCompare(b.id));

/** The stretches of time finished tasks are shown by, the latest first. */
export const DONE_SPANS = ["today", "yesterday", "week", "month", "earlier"] as const;
export type DoneSpan = (typeof DONE_SPANS)[number];

/**
 * What is done, by when: the pages asked for so far, put right by the live list (which has the last days', and what was
 * opened again since). `week` and `month` are the last 7 and 30 days, today among them.
 */
export function doneGroups(
  pages: readonly TaskInfo[],
  live: readonly TaskInfo[],
  now = new Date(),
): { readonly span: DoneSpan; readonly tasks: readonly TaskInfo[] }[] {
  const all = doneTasks([...new Map([...pages, ...live].map((task) => [task.id, task])).values()]);
  const midnight = (daysAgo: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo).getTime();
  const from = { today: midnight(0), yesterday: midnight(1), week: midnight(6), month: midnight(29), earlier: 0 } satisfies Record<DoneSpan, number>;
  const spanOf = (task: TaskInfo) => DONE_SPANS.find((span) => (task.doneAt ?? task.updatedAt) >= from[span]) ?? "earlier";
  return DONE_SPANS.map((span) => ({ span, tasks: all.filter((task) => spanOf(task) === span) })).filter((group) => group.tasks.length > 0);
}

/** The counts on the filters: "For you" counts its rows (not the suggestions), "Set aside" its own. */
export function filterCounts(tasks: readonly TaskInfo[]): { readonly waiting: number; readonly parked: number } {
  return {
    waiting: tasks.filter((task) => waitsOnPerson(task) || task.attention === "news").length,
    parked: tasks.filter((task) => task.attention === "parked").length,
  };
}

const DAY = 86_400_000;

/** Whole days since a task was set aside (0 the same day). */
export const daysParked = (parkedAt: number | undefined, now = Date.now()): number => (parkedAt ? Math.max(0, Math.floor((now - parkedAt) / DAY)) : 0);

/** Hour of the day from which "later today" is not offered: by then it would be the same as tomorrow morning. */
const EVENING = 17;

/**
 * The times "Later" offers, as epoch ms: later today at 18:00 (none from 17:00 on, when "tomorrow morning" is the
 * next sensible time), tomorrow at 9:00, and 9:00 on the day next week starts (`weekStart`, Sunday 0: Monday unless
 * the region's weekend says otherwise; a week ahead on that day itself).
 */
export function parkTimes(now = new Date(), weekStart = 1): { readonly later?: number; readonly tomorrow: number; readonly nextWeek: number } {
  const at = (days: number, hour: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour).getTime();
  return {
    ...(now.getHours() < EVENING ? { later: at(0, 18) } : {}),
    tomorrow: at(1, 9),
    nextWeek: at(daysToWeekStart(now, weekStart), 9),
  };
}

/** A time picked by hand (an `<input type="datetime-local">` value), as epoch ms; none when empty or not ahead of `now`. */
export function pickedTime(value: string, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const at = new Date(value).getTime();
  return Number.isFinite(at) && at > now ? at : undefined;
}
