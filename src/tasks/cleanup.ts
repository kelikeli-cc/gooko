// What the server tidies up by itself: an assistant's task
// that nothing moved on for a week is finished for its person (finishing deletes nothing, and 「恢复」 takes it back),
// and a session that belongs to no open task is archived a day after its pull request is merged, or once nobody wrote in
// it for 30 days; never while a pull request of it is open. The rules are pure functions here; src/tasks/watch.ts acts on them when it looks, and
// spikes/task-cleanup-preview.ts prints what they would do to a copy of someone's data.

import type { ConversationPrSummary } from "../protocol.ts";
import { followsAnother } from "../sessions/pr-follow-state.ts";
import type { ConversationRow, Store } from "../store.ts";
import type { TaskStatus } from "./state.ts";
import type { TaskRow } from "./store.ts";
import type { Tasks, TaskView } from "./tasks.ts";

const DAY = 86_400_000;
/** An assistant's task nothing moved on for this long is finished by the server (D7). */
export const AUTO_DONE_AFTER_MS = 7 * DAY;
/** A session of no open task that nobody wrote in for this long is archived (D6). */
export const SESSION_SILENT_MS = 30 * DAY;
/**
 * After a merge: a task left ready to close by it (its session had left a to-do) is finished this long after, and a
 * session stays this long after its last word and its task's end, to go on in it.
 */
export const MERGED_KEEP_MS = DAY;

/** A pull request still waiting on review or merge (an open or a draft one). */
export const prOpen = (pr: Pick<ConversationPrSummary, "state"> | undefined): boolean => pr?.state === "OPEN" || pr?.state === "DRAFT";

/** When anyone last wrote in a session (its person, its assistant, itself): its newest entry, or when it was made. */
export const sessionLastActivity = (row: Pick<ConversationRow, "lastActivityAt" | "createdAt">): number => row.lastActivityAt ?? row.createdAt;

/** What auto-completing a task looks at beyond the task itself: its session, while it has one that is not archived. */
export interface AutoDoneSession {
  /** Its pull request waits on review or merge. */
  readonly prOpen: boolean;
  /** When anyone last wrote in it. */
  readonly lastActivity?: number;
}

/** When something last moved on a task: the task itself (`updatedAt`, which 「恢复」 also bumps) or its session. */
export const lastMoved = (task: Pick<TaskRow, "updatedAt">, session: AutoDoneSession): number => Math.max(task.updatedAt, session.lastActivity ?? 0);

/**
 * Whether the server finishes a task by itself (D7): an assistant's task, open, standing at quiet (idle, or no session)
 * or ready to finish, with no pull request still open, and nothing moved on it or in its session for 7 days (a day,
 * when it is a merged pull request that made it ready). Never
 * one with a reply nobody read (news), set aside, with a to-do, back from a park, stopped on its person, running, or
 * the person's own.
 */
export function autoDone(
  task: Pick<TaskRow, "owner" | "doneAt" | "archivedAt" | "updatedAt"> &
    Partial<Pick<TaskRow, "markedBy" | "autoDonePr">> & { readonly status: Pick<TaskStatus, "attention" | "reason"> },
  session: AutoDoneSession,
  now: number,
): boolean {
  if (task.owner !== "assistant" || task.doneAt || task.archivedAt) return false;
  const { attention, reason } = task.status;
  const settled = (attention === "quiet" && (reason === "idle" || reason === "no_session")) || (attention === "yours" && reason === "ready");
  const byMerge = reason === "ready" && task.markedBy === "server" && Boolean(task.autoDonePr);
  return settled && !session.prOpen && now - lastMoved(task, session) >= (byMerge ? MERGED_KEEP_MS : AUTO_DONE_AFTER_MS);
}

/** Why a session is archived by the server: its pull request was merged a day ago, or nobody wrote in it for 30 days. */
export type CleanupReason = "merged" | "silent";

/**
 * The one cleanup rule (D6): a session that belongs to no open task (it is not the session of a task that is neither
 * finished nor removed) and has no pull request open is archived a day after its pull request was merged and it was
 * done with (`lastMoved`), or once nobody wrote in it for 30 days. It covers the sessions of finished tasks, the ones an
 * assistant opened with `task: "none"`, and the ones from before tasks.
 * Undefined: it stays. Whether it can be archived now (nothing runs in it) is the caller's to wait for.
 */
export function sessionCleanup(
  session: { readonly ofOpenTask: boolean; readonly prs: SessionPrs; readonly lastActivity: number; readonly lastMoved?: number },
  now: number,
): CleanupReason | undefined {
  if (session.ofOpenTask || session.prs.open) return undefined;
  if (session.prs.merged && now - Math.max(session.lastActivity, session.lastMoved ?? 0) >= MERGED_KEEP_MS) return "merged";
  return now - session.lastActivity >= SESSION_SILENT_MS ? "silent" : undefined;
}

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
    const row = task.sessionId ? store.conversation(task.sessionId) : undefined;
    const live = row && row.status !== "archived" ? row : undefined;
    const session: AutoDoneSession = live
      ? { prOpen: sessionPrs(store, live.id, prOf(live.id)).open, lastActivity: sessionLastActivity(live) }
      : { prOpen: false };
    return autoDone(task, session, now) ? [{ task, lastMoved: lastMoved(task, session) }] : [];
  });
}

/** The sessions (everyone's) the server would archive now, each with why and when anyone last wrote in it. */
export function cleanupCandidates(store: Store, prOf: PrOf, now: number): { session: ConversationRow; reason: CleanupReason; lastActivity: number }[] {
  return store.listActiveConversations().flatMap((session) => {
    if (session.kind !== "session") return [];
    const task = store.tasks.ofSession(session.id);
    const lastActivity = sessionLastActivity(session);
    const prs = sessionPrs(store, session.id, prOf(session.id));
    const reason = sessionCleanup({ ofOpenTask: Boolean(task && !task.doneAt), prs, lastActivity, lastMoved: task?.doneAt ?? undefined }, now);
    return reason ? [{ session, reason, lastActivity }] : [];
  });
}
