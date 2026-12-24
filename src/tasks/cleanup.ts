// What the server tidies up by itself: a task that nothing moved on for a week is finished for its person (finishing
// deletes nothing, and writing in it takes it up again), and a finished task's folder is put away a day after it was
// done with. Its conversation stays, and so do a folder with uncommitted changes and a branch that was not merged
// (src/sessions/revive.ts makes the folder again). The rules are pure functions here; src/tasks/watch.ts acts on them.

import type { ConversationPrSummary } from "../protocol.ts";
import { followsAnother } from "../sessions/pr-follow-state.ts";
import type { ConversationRow, Store } from "../store.ts";
import type { TaskStatus } from "./state.ts";
import type { TaskRow } from "./store.ts";
import type { Tasks, TaskView } from "./tasks.ts";

const DAY = 86_400_000;
/** A task nothing moved on for this long is finished by the server, or asked about. */
export const WEEK_OLD_MS = 7 * DAY;
/** A finished task's folder stays this long after its end and its last word, to go on in it as it is. */
export const FOLDER_KEEP_MS = DAY;

/** A pull request still waiting on review or merge (an open or a draft one). */
export const prOpen = (pr: Pick<ConversationPrSummary, "state"> | undefined): boolean => pr?.state === "OPEN" || pr?.state === "DRAFT";

/** When anyone last wrote in a session (its person, its assistant, itself): its newest entry, or when it was made. */
export const sessionLastActivity = (row: Pick<ConversationRow, "lastActivityAt" | "createdAt">): number => row.lastActivityAt ?? row.createdAt;

/** What auto-completing a task looks at beyond the task's own marks. */
export interface AutoDoneSession {
  /** Its pull request waits on review or merge. */
  readonly prOpen: boolean;
  /** A follow-up about it still looks for something. */
  readonly followedUp?: boolean;
  /** When anyone last wrote in it. */
  readonly lastActivity?: number;
}

/** When something last moved on a task: its marks (`updatedAt`, which taking it up again also bumps) or what is said in it. */
export const lastMoved = (task: Pick<TaskRow, "updatedAt">, session: Pick<AutoDoneSession, "lastActivity">): number =>
  Math.max(task.updatedAt, session.lastActivity ?? 0);

/**
 * What the server does with an open task nothing moved on for a week: `finish` it, or `ask` its person about the one
 * whose work waits on someone. Only one standing at quiet or ready to finish (never one set aside, with a to-do, back
 * from a park, stopped on its person, or running), and none a follow-up still looks after. One with a reply nobody read
 * is not finished, but asked about all the same: its person may have read the result in their assistant's words. One with
 * a pull request open is not finished.
 */
export function weekOld(
  task: Pick<TaskRow, "doneAt" | "updatedAt" | "waitingOn"> & { readonly status: Pick<TaskStatus, "attention" | "reason"> },
  session: AutoDoneSession,
  now: number,
): "finish" | "ask" | undefined {
  if (task.doneAt || session.followedUp || now - lastMoved(task, session) < WEEK_OLD_MS) return undefined;
  const { attention, reason } = task.status;
  if (attention === "news") return task.waitingOn ? "ask" : undefined;
  if (attention !== "quiet" && !(attention === "yours" && reason === "ready")) return undefined;
  if (task.waitingOn) return "ask";
  return session.prOpen ? undefined : "finish";
}

/** Whether a finished task's folder is put away now. Whether it can be (nothing runs in it) is the caller's to wait for. */
export const folderCleanup = (task: { readonly doneAt: number | null; readonly lastActivity: number }, now: number): boolean =>
  task.doneAt !== null && now - Math.max(task.doneAt, task.lastActivity) >= FOLDER_KEEP_MS;

/** A session's pull request as last seen. */
export type PrOf = (sessionId: string) => Pick<ConversationPrSummary, "state" | "url"> | undefined;

/** Where a session's pull requests stand together: its own one (`badge`), and any other of it that is followed. */
export interface SessionPrs {
  /** One of them still waits on review or merge. */
  readonly open: boolean;
  /** Its own one is merged, and no other is open. */
  readonly merged: boolean;
}

export function sessionPrs(store: Store, sessionId: string, badge: ReturnType<PrOf>): SessionPrs {
  const another = followsAnother(store, sessionId, badge?.url);
  return { open: prOpen(badge) || another, merged: badge?.state === "MERGED" && !another };
}

/** A person's tasks nothing moved on for a week, and what the server does with each now. */
export function weekOldTasks(store: Store, tasks: Tasks, userId: string, prOf: PrOf, now: number): { task: TaskView; does: "finish" | "ask" }[] {
  return store.tasks.list(userId).flatMap((row) => {
    const session = store.conversation(row.id);
    if (!session) return [];
    const lastActivity = sessionLastActivity(session);
    // Most moved within the week: where each of those stands need not be worked out.
    if (now - lastMoved(row, { lastActivity }) < WEEK_OLD_MS) return [];
    const task = tasks.view(row);
    const does = weekOld(task, { prOpen: sessionPrs(store, task.id, prOf(task.id)).open, followedUp: store.tasks.followedUp(task.id), lastActivity }, now);
    return does ? [{ task, does }] : [];
  });
}

/** Whether something unsent is written in a conversation: putting its folder away would take that with it. */
export const hasDraft = (store: Store, id: string, now?: number): boolean =>
  Object.hasOwn(
    store.listDrafts(now, (one) => one === id),
    id,
  );

/** The finished sessions (everyone's) whose folder the server would put away now, and whether their pull request was merged. */
export function cleanupCandidates(store: Store, prOf: PrOf, now: number): { session: ConversationRow; merged: boolean }[] {
  return store
    .listActiveConversations()
    .filter((session) => session.kind === "session" && folderCleanup({ doneAt: session.doneAt, lastActivity: sessionLastActivity(session) }, now))
    .filter((session) => !hasDraft(store, session.id, now))
    .map((session) => ({ session, merged: sessionPrs(store, session.id, prOf(session.id)).merged }));
}
