// How a person's tasks are listed: their order, what each row says and the numbers beside them. One set of rules for
// every app, worked out as the server sends the tasks (src/tasks/requests.ts); an app filters, words the keys and writes
// the times. The desktop app does it itself only for a server from before it was sent (olderServer.ts).

import type { TaskAttention, TaskCounts, TaskInfo, TaskRowText, TaskWord } from "../protocol.ts";

/** A task before its row is worked out. */
export type TaskFacts = Omit<TaskInfo, "word" | "row">;

/** Whether a task waits on its person: stopped on them, or their turn. To them it is one thing; its row says which. */
export const waitsOnPerson = (task: Pick<TaskInfo, "attention">): boolean => task.attention === "blocked" || task.attention === "yours";

/** The most urgent first; what is set aside, then what is done, come last. */
const RANK: Record<TaskAttention, number> = { blocked: 0, yours: 1, news: 2, running: 3, quiet: 4, parked: 5, done: 6 };

/** What a task is sorted by among the ones that stand where it does: when it was set aside, done, or last moved. */
const momentOf = (task: TaskFacts): number =>
  (task.attention === "parked" ? task.parkedAt : task.attention === "done" ? task.doneAt : undefined) ?? task.updatedAt;

/** By where they stand, then the latest first. */
export const byPlace = (a: TaskFacts, b: TaskFacts): number =>
  RANK[a.attention] - RANK[b.attention] || momentOf(b) - momentOf(a) || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);

/**
 * The numbers beside "For you" (the sidebar, the inbox, the tab): `waiting` is the one in color. Only what cannot go on
 * without the person is counted there; their turn (`yours`: a to-do, a result to look at) is listed and marked, not counted.
 */
export function taskCountsOf(tasks: readonly TaskFacts[]): TaskCounts {
  return { waiting: tasks.filter((task) => task.attention === "blocked").length, news: tasks.filter((task) => task.attention === "news").length };
}

/** Its reason, or what keeps a running one busy, or that a quiet one waits for its checks. */
function wordOf(task: TaskFacts): TaskWord {
  return (task.reason === "running" || task.reason === "idle") && task.activity ? task.activity : task.reason;
}

/**
 * The row's line. What was said says it best (the question, what went wrong, the to-do, the reply); the word stands in
 * when nothing was, and leads the line where that alone would not say why ("Time’s up: waiting on the invoice").
 */
function rowOf(task: TaskFacts, word: TaskWord): TaskRowText {
  const said = (line: string | undefined): TaskRowText => (line ? { line } : {});
  const either = (line: string | undefined): TaskRowText => (line ? { line } : { word });
  switch (task.reason) {
    case "ready":
    case "woke":
      return { word, ...said(task.line) };
    case "parked": {
      const line = task.parkNote || task.line;
      return task.parkUntil ? { ...said(line), until: task.parkUntil } : either(line);
    }
    // Its mark says that it runs: the line says at what. Not at work itself (waiting its turn, a command left running,
    // handing its result back): that says more than what the task is about.
    case "running":
      return word === "running" ? either(task.summary) : { word };
    case "idle":
      return word === "idle" ? said(task.line || task.summary) : { word };
    case "done":
      return said(task.doneNote || task.summary);
    case "reply":
      return either(task.line || task.summary);
    default:
      return either(task.line);
  }
}

export function taskView(task: TaskFacts): TaskInfo {
  const word = wordOf(task);
  return { ...task, word, row: rowOf(task, word) };
}
