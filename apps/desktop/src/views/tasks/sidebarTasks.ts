// The sidebar is a map: tasks by project, each in a place of its own
// whose mark changes with where it stands. Where a task stands (`attention`) and the order they come in are the
// server's; this only files them. No React: tested from Node (test/desktop-tasks.test.ts).
import type { ConversationInfo, TaskInfo } from "../../../../../src/protocol.ts";
import { waitsOnPerson } from "../../../../../src/shared/task-view.ts";

/**
 * The mark before a task's title: a dot (it has stopped on the person; there is something to look at; done), a spinner,
 * or none. `waiting` is the one in color, so it is kept for the tasks the number beside "For you" counts (`taskCountsOf`).
 */
export type TaskMarkKind = "waiting" | "running" | "news" | "none" | "done";

const MARK: Record<TaskInfo["attention"], TaskMarkKind> = {
  blocked: "waiting",
  yours: "news",
  news: "news",
  running: "running",
  quiet: "none",
  parked: "none",
  done: "done",
};

export const markOf = (task: Pick<TaskInfo, "attention">): TaskMarkKind => MARK[task.attention];

/** The mark of a session in search: its task's, as in the sidebar, and what only the session knows (its setup, a message not sent). */
export function sessionMark(
  info: Pick<ConversationInfo, "running" | "setup" | "unsentMessage" | "unsentFiles" | "unread"> | undefined,
  task: Pick<TaskInfo, "attention"> | undefined,
): TaskMarkKind {
  if (task && waitsOnPerson(task)) return markOf(task);
  if (info?.running || info?.setup === "preparing") return "running";
  if (info?.setup === "failed") return "waiting";
  // The first message was not delivered after setup; the composer waits for a resend.
  if (info?.setup === "ready" && (info.unsentMessage || info.unsentFiles?.length)) return "waiting";
  return info?.unread ? "news" : "none";
}

export const isOpen = (task: Pick<TaskInfo, "attention">): boolean => task.attention !== "done";

export interface TaskFolder {
  /** A project's id, or `NO_PROJECT_FOLDER` for the tasks that are in none. */
  readonly id: string;
  readonly kind: "project" | "none";
  /** Its open tasks that are not set aside, the most urgent first. */
  readonly tasks: readonly TaskInfo[];
  /** Its tasks set aside, collected in one row at the end of the folder. */
  readonly parked: readonly TaskInfo[];
}

/** The folder of tasks in no project; not a valid project id (those are directory names). */
export const NO_PROJECT_FOLDER = ":none";

/**
 * Open tasks by project: every project in the given order (an empty one is still where a session is started), then
 * one folder for the tasks in no project (or in one that is gone), whichever assistant's list they are on.
 */
export function tasksByProject(tasks: readonly TaskInfo[], projects: readonly string[]): TaskFolder[] {
  const open = tasks.filter(isOpen);
  const known = new Set(projects);
  const folder = (id: string, kind: TaskFolder["kind"], rows: readonly TaskInfo[]): TaskFolder => ({
    id,
    kind,
    tasks: rows.filter((task) => task.attention !== "parked"),
    parked: rows.filter((task) => task.attention === "parked"),
  });
  const loose = open.filter((task) => !task.project || !known.has(task.project));
  return [
    ...projects.map((id) =>
      folder(
        id,
        "project",
        open.filter((task) => task.project === id),
      ),
    ),
    ...(loose.length > 0 ? [folder(NO_PROJECT_FOLDER, "none", loose)] : []),
  ];
}

/** The mark a folded folder shows: its first task's, the most urgent. */
export const folderMark = (tasks: readonly TaskInfo[]): TaskMarkKind => (tasks[0] ? markOf(tasks[0]) : "none");
