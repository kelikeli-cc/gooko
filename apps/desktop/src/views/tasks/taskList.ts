// The "For you" page is a list: across projects, only what waits on
// the person, then what is set aside, then what is done; and the times "Later" offers. No React: tested from Node
// (test/desktop-tasks.test.ts).
import type { TaskInfo } from "../../../../../src/protocol.ts";
import { byPriorityThenNewest } from "./sidebarTasks.ts";
import { daysToWeekStart } from "./taskGroups.ts";

/** The page's filters. */
export const TASK_FILTERS = ["waiting", "parked", "done"] as const;
export type TaskFilter = (typeof TASK_FILTERS)[number];

/** The sections of the "For you" filter, top to bottom. */
export const WAITING_ZONES = ["blocked", "yours", "news"] as const;
export type WaitingZone = (typeof WAITING_ZONES)[number];

/**
 * Whether "Later" is offered: on an open task that is neither stuck on the person (a park would end at once, and the
 * server refuses it) nor set aside already ("Look now" is offered there instead).
 */
export const canPark = (task: Pick<TaskInfo, "attention">): boolean => task.attention !== "blocked" && task.attention !== "parked" && task.attention !== "done";

/** Suggestions shown before "N more suggestions". */
export const SUGGESTIONS_SHOWN = 3;

/** The sections that have tasks, in order, each newest first (what is marked high before). */
export function waitingSections(tasks: readonly TaskInfo[]): { readonly zone: WaitingZone; readonly tasks: readonly TaskInfo[] }[] {
  return WAITING_ZONES.map((zone) => ({ zone, tasks: tasks.filter((task) => task.attention === zone).sort(byPriorityThenNewest) })).filter(
    (section) => section.tasks.length > 0,
  );
}

/** What runs now, for the one line at the top of the "For you" filter. */
export const runningTasks = (tasks: readonly TaskInfo[]): TaskInfo[] => tasks.filter((task) => task.attention === "running").sort(byPriorityThenNewest);

/** What is set aside, the latest set aside first. */
export const parkedTasks = (tasks: readonly TaskInfo[]): TaskInfo[] =>
  tasks.filter((task) => task.attention === "parked").sort((a, b) => (b.parkedAt ?? 0) - (a.parkedAt ?? 0) || byPriorityThenNewest(a, b));

/** What is done, the latest done first. */
export const doneTasks = (tasks: readonly TaskInfo[]): TaskInfo[] =>
  tasks.filter((task) => task.attention === "done").sort((a, b) => (b.doneAt ?? b.updatedAt) - (a.doneAt ?? a.updatedAt) || a.id.localeCompare(b.id));

/** The counts on the filters: "For you" counts its rows (not the suggestions), "Set aside" its own. */
export function filterCounts(tasks: readonly TaskInfo[]): { readonly waiting: number; readonly parked: number } {
  return {
    waiting: tasks.filter((task) => task.attention === "blocked" || task.attention === "yours" || task.attention === "news").length,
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
