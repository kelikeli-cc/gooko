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
/** A task nothing moved on for this long is finished by the server. */
export const AUTO_DONE_AFTER_MS = 7 * DAY;
/** A task a merge left ready to close (its session had left a to-do) is finished this long after. */
export const MERGED_DONE_AFTER_MS = DAY;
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
  /** When anyone last wrote in it. */
  readonly lastActivity?: number;
}

/** When something last moved on a task: its marks (`updatedAt`, which taking it up again also bumps) or what is said in it. */
export const lastMoved = (task: Pick<TaskRow, "updatedAt">, session: AutoDoneSession): number => Math.max(task.updatedAt, session.lastActivity ?? 0);

/**
 * Whether the server finishes a task by itself: open, standing at quiet or ready to finish, with no pull request still
 * open, and nothing moved on it for 7 days (a day, when it is a merged pull request that made it ready). Never one with
 * a reply nobody read (news), set aside, with a to-do, back from a park, stopped on its person, or running.
 */
export function autoDone(
  task: Pick<TaskRow, "doneAt" | "updatedAt"> &
    Partial<Pick<TaskRow, "markedBy" | "autoDonePr">> & { readonly status: Pick<TaskStatus, "attention" | "reason"> },
  session: AutoDoneSession,
  now: number,
): boolean {
  if (task.doneAt) return false;
  const { attention, reason } = task.status;
  const settled = attention === "quiet" || (attention === "yours" && reason === "ready");
  const byMerge = reason === "ready" && task.markedBy === "server" && Boolean(task.autoDonePr);
  return settled && !session.prOpen && now - lastMoved(task, session) >= (byMerge ? MERGED_DONE_AFTER_MS : AUTO_DONE_AFTER_MS);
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

/** A person's tasks the server would finish now, each with when it last moved. */
export function autoDoneCandidates(store: Store, tasks: Tasks, userId: string, prOf: PrOf, now: number): { task: TaskView; lastMoved: number }[] {
  return tasks.list(userId).flatMap((task) => {
    const row = store.conversation(task.id);
    if (!row) return [];
    const session: AutoDoneSession = { prOpen: sessionPrs(store, task.id, prOf(task.id)).open, lastActivity: sessionLastActivity(row) };
    return autoDone(task, session, now) ? [{ task, lastMoved: lastMoved(task, session) }] : [];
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
