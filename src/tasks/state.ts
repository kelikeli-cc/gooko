// Where a task stands for its person: the one place it is listed in
// (`attention`) and why (`reason`). Nobody sets it: it is worked out, when read, from the facts of its session (running,
// stopped on a question, failed, idle), the marks of its last stop (needs the person, ready to close), whether it is set
// aside (parked) and the time. A session's to-do line is one of those marks: it is written as "needs the person, to look
// at" when the turn ends (src/tasks/tasks.ts turnEnded, D29), so whoever writes after it replaces it like any other. The
// order in `attentionOf` is the whole rule: the first row that holds wins. The apps only draw the result.

import type { TaskAttention, TaskReason } from "../protocol.ts";

export type SessionPhase = "running" | "asking" | "failed" | "idle" | "none";

/** What the server knows about a task's session, reduced to one phase and what a card shows beside it. */
export interface SessionFacts {
  readonly phase: SessionPhase;
  /** `running`: what keeps it busy. */
  readonly activity?: "running" | "queued" | "preparing" | "jobs";
  /** `asking`: the first question of its card. */
  readonly question?: string;
  /** `failed`: what went wrong. */
  readonly error?: string;
  /** A reply its person has not looked at. */
  readonly unread?: boolean;
  /** Its pull request's checks are still running. */
  readonly checksPending?: boolean;
  /** Finished, and its result is on its way to the assistant that opened it (waits for the turn's other sessions). */
  readonly handingBack?: boolean;
}

/** The facts of one session, before they are reduced. */
export interface SessionSignals {
  readonly exists: boolean;
  readonly running: boolean;
  readonly queued?: boolean;
  readonly preparing?: boolean;
  readonly setupFailed?: boolean;
  readonly runningJobs?: number;
  /** The last turn ended in an error, or was cut off. */
  readonly lastError?: string;
  /** Questions of an `ask_user` card nobody answered yet. */
  readonly pendingQuestions?: readonly string[];
  readonly unread?: boolean;
  readonly checksPending?: boolean;
  readonly handingBack?: boolean;
}

/**
 * One phase for a session. A question counts only while the session is not running: once its person answered and it
 * runs again, its card may not be closed yet.
 */
export function sessionFacts(s: SessionSignals): SessionFacts {
  if (!s.exists) return { phase: "none" };
  const notes = {
    ...(s.unread ? { unread: true } : {}),
    ...(s.checksPending ? { checksPending: true } : {}),
    ...(s.handingBack ? { handingBack: true } : {}),
  };
  if (s.running) return { phase: "running", activity: "running" };
  if (s.queued) return { phase: "running", activity: "queued" };
  if (s.preparing) return { phase: "running", activity: "preparing" };
  if ((s.runningJobs ?? 0) > 0) return { phase: "running", activity: "jobs" };
  if (s.pendingQuestions?.length) return { phase: "asking", question: s.pendingQuestions[0]!, ...notes };
  if (s.setupFailed || s.lastError) return { phase: "failed", error: s.lastError ?? "setup failed", ...notes };
  return { phase: "idle", ...notes };
}

/** `done_by` of a task the server finished by itself (P2: a week nobody touched it); `TaskInfo.auto` says so. */
export const DONE_BY_SERVER = "auto";

/** The marks of a task that where it stands depends on. */
export interface TaskMarks {
  readonly owner: "assistant" | "person";
  readonly doneAt?: number | null;
  readonly needsKind?: "input" | "review" | null;
  readonly needsText?: string | null;
  readonly proposedDone?: boolean;
  readonly doneNote?: string | null;
  /** YYYY-MM-DD: a person's own task is theirs to do from that day. */
  readonly dueOn?: string | null;
  /** Set aside since (none: not set aside), */
  readonly parkedAt?: number | null;
  /** until (none: no time set), */
  readonly parkUntil?: number | null;
  /** with this one line. */
  readonly parkNote?: string | null;
  /** Its park's time came with nothing else on it for its person: back on their list until they act on it. */
  readonly wokeAt?: number | null;
}

export interface TaskStatus {
  readonly attention: TaskAttention;
  readonly reason: TaskReason;
  /** The one line its row shows for its reason: the question, what went wrong, the to-do, the result, the park's note. */
  readonly line?: string;
  /** `running`: what keeps it busy. `idle`: `checks` while its pull request's checks run. */
  readonly activity?: "running" | "queued" | "preparing" | "jobs" | "checks" | "handing_back";
}

/** The day a moment falls on where the server runs, YYYY-MM-DD (the day a person's own task is due on is theirs). */
export const localDay = (at: number): string => new Date(at).toLocaleDateString("en-CA");

/** Set aside and still so at `now`: a park whose time came no longer holds, whether or not that was written down yet. */
export const parkHolds = (task: Pick<TaskMarks, "parkedAt" | "parkUntil">, now: number): boolean =>
  Boolean(task.parkedAt) && !(task.parkUntil != null && task.parkUntil <= now);

/** Set aside until a time that came (src/tasks/watch.ts ends it, and tells its person, once its session is not running). */
export const parkDue = (task: Pick<TaskMarks, "parkedAt" | "parkUntil">, now: number): boolean =>
  Boolean(task.parkedAt) && task.parkUntil != null && task.parkUntil <= now;

const withLine = (line: string | null | undefined) => (line ? { line } : {});

/**
 * Where a task stands at `now`: the first row that holds. done; blocked (a question waits on its person, or it
 * failed); parked; yours (a to-do, ready to finish, a park whose time came, the person's own task that is due); running
 * (including a result on its way to the assistant); news (a reply nobody read); quiet. Its pull request's checks are
 * GitHub at work, not the assistant: they keep nothing running and hide no reply, a quiet task only says it waits.
 * A person's own task never looks at a session: it is parked, due or theirs (`mine`).
 */
export function attentionOf(task: TaskMarks, facts: SessionFacts, now: number): TaskStatus {
  if (task.doneAt) return { attention: "done", reason: "done", ...withLine(task.doneNote) };
  const assistant = task.owner === "assistant";
  if (assistant) {
    if (facts.phase === "asking") return { attention: "blocked", reason: "question", ...withLine(facts.question) };
    if (task.needsKind === "input") return { attention: "blocked", reason: "question", ...withLine(task.needsText) };
    if (facts.phase === "failed") return { attention: "blocked", reason: "failed", ...withLine(facts.error) };
  }
  // Set aside with a to-do on it: the to-do stays, and comes back with it.
  const todo = assistant && task.needsKind === "review";
  if (parkHolds(task, now)) return { attention: "parked", reason: "parked", ...withLine(todo ? task.needsText : undefined) };
  if (todo) return { attention: "yours", reason: "todo", ...withLine(task.needsText) };
  if (assistant && task.proposedDone) return { attention: "yours", reason: "ready", ...withLine(task.doneNote) };
  if (task.wokeAt || parkDue(task, now)) return { attention: "yours", reason: "woke", ...withLine(task.parkNote) };
  if (!assistant) return task.dueOn && task.dueOn <= localDay(now) ? { attention: "yours", reason: "due" } : { attention: "quiet", reason: "mine" };
  if (facts.phase === "running") return { attention: "running", reason: "running", activity: facts.activity ?? "running" };
  if (facts.handingBack) return { attention: "running", reason: "running", activity: "handing_back" };
  if (facts.phase === "idle") {
    if (facts.unread) return { attention: "news", reason: "reply" };
    return { attention: "quiet", reason: "idle", ...(facts.checksPending ? { activity: "checks" as const } : {}) };
  }
  return { attention: "quiet", reason: "no_session" };
}
