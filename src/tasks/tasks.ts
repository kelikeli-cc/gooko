// Tasks: what was handed to an assistant, or
// kept by the person as their own, each with where it stands worked out from its session's facts, a few marks and its
// park. This is everything that writes a task; who may call it (the bridge tools, the apps' requests, the hooks around a
// session's turns) is decided by its callers.
//
// The marks that say why work stopped (needs the person, ready to close, and a park its assistant or its session wrote:
// waits on someone, stuck) are the conclusion of the last stop. A new turn of the task's session clears them, and
// whoever stops next says again where it stands; writing one clears the ones it contradicts (D18). A session's to-do
// line is written as one of them when its turn ends (D29). A park its person wrote is theirs: only they, a time, or
// something that needs them ends it.

import type { TaskAttention, TaskReason } from "../protocol.ts";
import type { SessionFacts, TaskStatus } from "./state.ts";
import { attentionOf, DONE_BY_SERVER, parkDue } from "./state.ts";
import type { NewTask, TaskOwner, TaskPatch, TaskPriority, TaskResource, TaskRow, TaskStore } from "./store.ts";

/** Finished tasks stay on a list this long (the apps show them as recently done; an assistant reads them to not start one again). */
export const DONE_VISIBLE_MS = 3 * 24 * 3600_000;
const TITLE_MAX = 140;
const SUMMARY_MAX = 600;
const NOTE_MAX = 280;
const RESOURCES_MAX = 5;

const clip = (text: string, max: number) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

/** A task as it is read: its row and where it stands. */
export interface TaskView extends TaskRow {
  readonly status: TaskStatus;
}

/** Where a task stood, as a change of it is told. */
export interface TaskPlace {
  readonly attention: TaskAttention;
  readonly reason: TaskReason;
}

/** A task whose place changed since it was last looked at. */
export interface TaskTransition {
  readonly task: TaskView;
  readonly from?: TaskPlace;
  /** Its person moved it themselves (set it aside, took it back, finished it): nothing to tell them. */
  readonly byPerson?: boolean;
  /** What moved it told its person already (a follow-up's own note): nothing more to tell them. */
  readonly told?: boolean;
}

/** The marks an assistant or a task's session may write. `null` clears one. */
export interface TaskMarksInput {
  /** Sets the task aside: who or what it waits on, or why it is stuck, one sentence. `null` takes it off. */
  readonly waitingOn?: string | null;
  /** With `waitingOn`: when it comes back by itself (epoch ms). */
  readonly until?: number | null;
  readonly needsKind?: "input" | "review" | null;
  readonly needsText?: string | null;
  readonly proposedDone?: boolean;
  readonly doneNote?: string | null;
}

export interface TaskFieldsInput extends TaskMarksInput {
  readonly title?: string;
  readonly summary?: string;
  readonly owner?: TaskOwner;
  readonly parentId?: string | null;
  readonly resources?: readonly TaskResource[];
  readonly dueOn?: string | null;
  readonly priority?: TaskPriority;
  readonly list?: string;
}

export interface TasksDeps {
  readonly store: TaskStore;
  /** What the server knows about a session now (src/tasks/state.ts); `none` for one that is gone or archived. */
  readonly facts: (sessionId: string) => SessionFacts;
  readonly now?: () => number;
  /** A task was written: whoever keeps the apps and notifications in step looks again. */
  readonly changed?: () => void;
  /** A task was finished or removed: what looked on its behalf (its follow-ups) stops. */
  readonly ended?: (id: string) => void;
}

/**
 * An open task of a project that a new session there could carry on: not finished, not the person's own, filed under
 * the project or worked on in a session of it (a task whose session was archived keeps its project). `create_session`
 * refuses once over these when it is not told which task it is for, and `list_tasks` with a project lists them first.
 */
export function carriesOnInProject(task: TaskView, project: string, sessionProject: (sessionId: string) => string | undefined): boolean {
  return !task.doneAt && task.owner !== "person" && (task.projectId === project || (task.sessionId ? sessionProject(task.sessionId) === project : false));
}

/** A park off: nobody set it aside, and nothing came back from one. */
const PARK_OFF = { parkedBy: null, parkedAt: null, parkUntil: null, parkNote: null, wokeAt: null } satisfies TaskPatch;

export const titleKey = (title: string) => title.toLowerCase().replace(/\s+/g, " ").trim();

export class Tasks {
  readonly #store: TaskStore;
  readonly #facts: TasksDeps["facts"];
  readonly #now: () => number;
  readonly #changed: () => void;
  readonly #ended: (id: string) => void;
  /** Each person's tasks as last looked at (`changes`): id to what a card shows. */
  readonly #seen = new Map<string, Map<string, { place: TaskPlace; shown: string }>>();
  /** What a task's assistant or session set it aside with when its session's turn began, to keep counting the days when the same is written again. */
  readonly #waited = new Map<string, { on: string; since: number }>();
  /** Tasks their person moved since the last look (`changes`): the change is theirs, not news to them. */
  readonly #movedByPerson = new Set<string>();
  /** Tasks moved since the last look by something that told their person itself (`changes`). */
  readonly #told = new Set<string>();

  constructor(deps: TasksDeps) {
    this.#store = deps.store;
    this.#facts = deps.facts;
    this.#now = deps.now ?? Date.now;
    this.#changed = deps.changed ?? (() => undefined);
    this.#ended = deps.ended ?? (() => undefined);
  }

  view(row: TaskRow): TaskView {
    // A finished task and the person's own never look at a session.
    const watched = row.sessionId && !row.doneAt && row.owner === "assistant";
    return { ...row, status: attentionOf(row, watched ? this.#facts(row.sessionId!) : { phase: "none" }, this.#now()) };
  }

  get(id: string): TaskView | undefined {
    const row = this.#store.get(id);
    return row ? this.view(row) : undefined;
  }

  ofSession(sessionId: string): TaskView | undefined {
    const row = this.#store.ofSession(sessionId);
    return row ? this.view(row) : undefined;
  }

  /** A person's open tasks and the ones finished in the last days, on one list or on all of theirs. */
  list(userId: string, options: { readonly list?: string } = {}): TaskView[] {
    return this.#store.list(userId, { ...options, doneSince: this.#now() - DONE_VISIBLE_MS }).map((row) => this.view(row));
  }

  /**
   * The task already there for what is about to be made: the same source, or the same title on the same list. Open ones,
   * and ones finished in the last days (so nothing just done is started again).
   */
  existing(userId: string, list: string, look: { readonly title?: string; readonly sourceKey?: string }): TaskView | undefined {
    const title = look.title ? titleKey(look.title) : undefined;
    return this.list(userId).find(
      (task) => (look.sourceKey && task.sourceKey === look.sourceKey) || (title !== undefined && task.list === list && titleKey(task.title) === title),
    );
  }

  create(
    input: NewTask &
      Pick<TaskFieldsInput, "resources"> & {
        readonly marks?: TaskMarksInput;
        /** A task that stands for something older than itself: when that began and last moved. */
        readonly since?: { readonly createdAt: number; readonly updatedAt: number };
      },
  ): TaskView {
    // Checked before anything is written: a refused call leaves no row behind.
    const marks = input.marks ? this.#marks({ id: "", owner: input.owner ?? "assistant", parkedBy: null, parkedAt: null } as TaskRow, input.marks) : undefined;
    const row = this.#store.create(
      { ...input, title: clip(input.title, TITLE_MAX), ...(input.summary ? { summary: clip(input.summary, SUMMARY_MAX) } : {}) },
      input.since?.createdAt ?? this.#now(),
      input.since?.updatedAt,
    );
    const extra = { ...(input.resources?.length ? { resources: input.resources.slice(0, RESOURCES_MAX) } : {}), ...marks };
    this.#changed();
    return this.view(Object.keys(extra).length ? this.#store.update(row.id, extra, this.#now())! : row);
  }

  /** Puts a session to work on a task; the one before it, if any, goes to the task's earlier sessions. */
  attachSession(id: string, sessionId: string, projectId?: string): TaskView {
    const task = this.#need(id);
    const past = task.sessionId && task.sessionId !== sessionId ? [...task.pastSessions, task.sessionId] : task.pastSessions;
    this.#changed();
    // Its project is its first session's, unless it already has one.
    const project = projectId && !task.projectId ? { projectId } : {};
    return this.view(this.#store.update(id, { sessionId, pastSessions: past, ...project, ...this.#cleared(task) }, this.#now())!);
  }

  /** Changes a task's own fields and marks. The marks follow `#marks`. */
  update(id: string, input: TaskFieldsInput, by: "assistant" | "session" | "session_person" = "assistant"): TaskView {
    const task = this.#need(id);
    const patch: { -readonly [K in keyof TaskPatch]: TaskPatch[K] } = {};
    if (input.title !== undefined) patch.title = clip(input.title, TITLE_MAX);
    if (input.summary !== undefined) patch.summary = clip(input.summary, SUMMARY_MAX);
    if (input.parentId !== undefined) patch.parentId = input.parentId;
    if (input.resources !== undefined) patch.resources = input.resources.slice(0, RESOURCES_MAX);
    if (input.dueOn !== undefined) patch.dueOn = input.dueOn;
    if (input.priority !== undefined) patch.priority = input.priority;
    if (input.list !== undefined) patch.list = input.list;
    // A parent is a task on the same list: moved to another list without a new one, it has none.
    if (input.list !== undefined && input.list !== task.list && input.parentId === undefined) patch.parentId = null;
    const owner = input.owner ?? task.owner;
    Object.assign(patch, this.#marks(task, input, owner, by));
    let next = this.#store.update(id, patch, this.#now())!;
    if (owner !== next.owner) next = this.#hand(next, owner);
    this.#changed();
    return this.view(next);
  }

  /**
   * What writing these marks changes. A mark that says the assistant's work stopped (set aside, needs the person, ready
   * to close) belongs on an assistant's task only (`owner`: whose it will be once this call is done), and a task stops
   * for one reason: writing one takes the others off. A to-do or a result needs its person now, so it ends a park
   * whoever wrote it.
   */
  #marks(task: TaskRow, input: TaskMarksInput, owner: TaskOwner = task.owner, by: TaskRow["markedBy"] = "assistant"): TaskPatch {
    const reason = input.proposedDone === true ? "done" : input.waitingOn ? "park" : input.needsKind ? "needs" : undefined;
    if (reason && owner === "person") throw new Error("this task is the person's own: waiting and ready-to-close marks say an assistant's work stopped");
    if (input.until != null && reason !== "park") throw new Error("until goes with waiting_on: when what it waits on comes back by itself");
    if (reason !== "park" && reason !== undefined) this.#waited.delete(task.id);
    if (reason === "done") return { ...this.#cleared(), markedBy: by, proposedDone: true, doneNote: input.doneNote ? clip(input.doneNote, NOTE_MAX) : null };
    if (reason === "park") {
      const on = clip(input.waitingOn!, NOTE_MAX);
      const before = this.#waited.get(task.id);
      // The same wait said again (after a new turn cleared it): its days go on counting.
      const same = task.parkedAt && task.parkedBy !== "person" && task.parkNote === on;
      const since = same ? task.parkedAt! : before?.on === on ? before.since : this.#now();
      // Its own earlier to-do is out of date: what it waits on is what stands now.
      return {
        ...this.#cleared(),
        markedBy: by,
        parkedBy: by === "assistant" ? "assistant" : "session",
        parkedAt: since,
        parkUntil: input.until ?? null,
        parkNote: on,
        wokeAt: null,
      };
    }
    if (reason === "needs")
      return {
        ...this.#cleared(),
        markedBy: by,
        needsKind: input.needsKind!,
        needsText: input.needsText ? clip(input.needsText, NOTE_MAX) : null,
      };
    // Nothing new said: only what was explicitly taken off, and who wrote it once nothing is left. A park its person
    // wrote is theirs to take off.
    const off = {
      ...(input.proposedDone === false ? { proposedDone: false, doneNote: null } : {}),
      ...(input.waitingOn === null && task.parkedAt && task.parkedBy !== "person" ? PARK_OFF : {}),
      ...(input.needsKind === null ? { needsKind: null, needsText: null } : {}),
    };
    const left = { ...task, ...off };
    const stopped = left.proposedDone || (left.parkedAt && left.parkedBy !== "person") || left.needsKind;
    return Object.keys(off).length && task.markedBy && !stopped ? { ...off, markedBy: null } : off;
  }

  /**
   * Every mark that says why work stopped, off: the ones its assistant and its session write, and a park of theirs.
   * `task` given: a park its person wrote stays, and so does one whose time came (theirs to act on). None given: those
   * go too, as the caller writes a mark that replaces them.
   */
  #cleared(task?: Pick<TaskRow, "parkedBy" | "parkedAt">): TaskPatch {
    const park = !task ? PARK_OFF : task.parkedAt && task.parkedBy !== "person" ? { ...PARK_OFF, wokeAt: undefined } : {};
    return { needsKind: null, needsText: null, proposedDone: false, doneNote: null, markedBy: null, ...park };
  }

  /**
   * A new turn of the task's session began: what the last stop concluded no longer stands. That goes for a task the
   * server finished by itself too: work that goes on (its assistant sent more) is not finished.
   */
  turnStarted(sessionId: string): void {
    const task = this.#store.ofSession(sessionId);
    if (task?.doneAt && task.doneBy === DONE_BY_SERVER) this.reopen(task.id, false);
    if (!task || task.doneAt) return;
    // Its person's park is not the last stop's conclusion: it stays while the session goes on in the background.
    const theirs = task.parkedAt && task.parkedBy !== "person";
    if (theirs && task.parkNote) this.#waited.set(task.id, { on: task.parkNote, since: task.parkedAt! });
    else this.#waited.delete(task.id);
    const stopped = theirs || task.needsKind || task.proposedDone;
    if (stopped) this.#store.update(task.id, this.#cleared(task), this.#now());
  }

  /**
   * A turn of the task's session ended. The to-do line its last reply ended on is what it left its person: written as
   * "needs them, to look at", by the session, like a mark it wrote itself. Being its last word, it takes off what the
   * session marked earlier in the turn; whoever writes after it (its assistant finding the pull request waits on
   * reviewers, the server seeing it merged) replaces it in turn, and the next turn clears it.
   */
  turnEnded(sessionId: string, todo: string | undefined, by: "session" | "session_person" = "session", at = this.#now()): void {
    const task = this.#store.ofSession(sessionId);
    if (!todo || !task || task.doneAt || task.owner !== "assistant") return;
    this.#store.update(task.id, this.#marks(task, { needsKind: "review", needsText: todo }, task.owner, by), at);
    this.#changed();
  }

  /**
   * The pull request of the task's session is merged (and no other of it is open): finished, for its person, unless
   * something says otherwise (it is set aside, its assistant asked its person for something, or its session is doing
   * something). One whose session left its person a to-do is ready to close first, and finished a day later (autoDone):
   * the line is most often the ask to merge, but may name what comes after it. One already marked ready by its assistant or its session is finished, with
   * the line they gave it. Once for a pull request: when its person takes it back or asks for more, the same merge does
   * not settle it again.
   */
  prMerged(sessionId: string, pr: number, note = `PR #${pr} merged`): TaskView | undefined {
    const task = this.#store.ofSession(sessionId);
    if (!task || task.doneAt || task.owner !== "assistant" || task.autoDonePr === pr) return undefined;
    const marked = task.proposedDone && task.markedBy !== "server";
    if (task.proposedDone && !marked) return undefined;
    // Set aside: it waits on someone, or its person said later. Once that ends, the merge is seen again.
    if (task.parkedAt) return undefined;
    // Stopped with nothing open, or on its session's to-do line (most often the very ask to merge it).
    const sessionTodo = task.needsKind === "review" && (task.markedBy === "session" || task.markedBy === "session_person");
    if (task.needsKind && !sessionTodo) return undefined;
    if (this.#facts(sessionId).phase !== "idle") return undefined;
    const ready = this.#store.update(
      task.id,
      { ...this.#cleared(), proposedDone: true, doneNote: (marked && task.doneNote) || note, autoDonePr: pr, markedBy: "server" },
      this.#now(),
    )!;
    return sessionTodo ? this.view(ready) : this.close(task.id, DONE_BY_SERVER);
  }

  /**
   * Marked done (`by`: `person`, the conversation it was closed in, or `DONE_BY_SERVER`). Who may do it is the caller's
   * rule (a person, or an assistant on their word). Nothing goes with it: its session stays as it is, and its person
   * writing there again opens it again (`TaskWatch.personWrote`); putting sessions away is a rule of its own.
   */
  close(id: string, by: string): TaskView {
    this.#need(id);
    this.#waited.delete(id);
    if (by === "person") this.#movedByPerson.add(id);
    this.#changed();
    // Done: whatever it waited on or what it needed of its person no longer says anything (a result it was ready with stays).
    const settled = { needsKind: null, needsText: null, ...PARK_OFF };
    const done = this.view(this.#store.update(id, { ...settled, doneAt: this.#now(), doneBy: by }, this.#now())!);
    this.#ended(id);
    return done;
  }

  reopen(id: string, byPerson = true): TaskView {
    this.#need(id);
    if (byPerson) this.#movedByPerson.add(id);
    this.#changed();
    return this.view(this.#store.update(id, { doneAt: null, doneBy: null, proposedDone: false, doneNote: null, markedBy: null }, this.#now())!);
  }

  /**
   * Set aside by its person, until a time or with none (until they take it back or something needs them), with a line
   * on why. A to-do on it stays and comes back with it.
   */
  park(id: string, until?: number, note?: string): TaskView {
    const task = this.#need(id);
    if (task.doneAt) throw new Error("this task is done");
    this.#waited.delete(id);
    this.#movedByPerson.add(id);
    this.#changed();
    const patch = {
      parkedBy: "person" as const,
      parkedAt: this.#now(),
      parkUntil: until ?? null,
      parkNote: note?.trim() ? clip(note, NOTE_MAX) : null,
      wokeAt: null,
    };
    return this.view(this.#store.update(id, patch, this.#now())!);
  }

  /**
   * A follow-up about the task (`save_schedule` kind `watch` with its id) came back: with what it found, or with
   * nothing by its last day. That is its person's to look at now: written as a to-do (the server's mark), which ends a
   * park whoever wrote it. A person's own task carries no to-do of
   * an assistant's: its park ends, nothing more. Not told as a change of the task: the follow-up's own note is how its
   * person hears of it. Undefined when the task is finished or gone.
   */
  followUpCame(id: string, text: string): TaskView | undefined {
    const task = this.#store.get(id);
    if (!task || task.doneAt || task.archivedAt) return undefined;
    this.#waited.delete(id);
    this.#told.add(id);
    this.#changed();
    const patch = task.owner === "assistant" ? this.#marks(task, { needsKind: "review", needsText: text }, task.owner, "server") : PARK_OFF;
    return this.view(this.#store.update(id, patch, this.#now())!);
  }

  /** Taken back by its person (「现在看」): its park ends, whoever wrote it, and so does one whose time came. */
  unpark(id: string): TaskView {
    this.#need(id);
    this.#movedByPerson.add(id);
    return this.#parkEnds(id)!;
  }

  /**
   * Its person wrote in its session: a park ends, whoever wrote it (a new reply alone ends none), and one whose time
   * came has been answered.
   */
  personWrote(id: string): void {
    const task = this.#store.get(id);
    if (task && (task.parkedAt || task.wokeAt)) this.#parkEnds(id);
  }

  /** Its session needs its person now (a question, a failure): a park does not hide that, and does not come back after. */
  needsPerson(id: string): void {
    if (this.#store.get(id)?.parkedAt) this.#parkEnds(id);
  }

  /**
   * Its park's time came. With something on it for its person (a to-do, a result), that is what comes back; with
   * nothing, it comes back as itself, the note its row's line, until they act on it. Undefined when it was not due.
   */
  parkTimeCame(id: string): TaskView | undefined {
    const task = this.#store.get(id);
    if (!task || task.doneAt || task.archivedAt || !parkDue(task, this.#now())) return undefined;
    this.#waited.delete(id);
    this.#changed();
    const waiting = task.owner === "assistant" && (task.needsKind || task.proposedDone);
    const patch = waiting ? PARK_OFF : { ...PARK_OFF, parkNote: task.parkNote, wokeAt: this.#now() };
    return this.view(this.#store.update(id, patch, this.#now())!);
  }

  #parkEnds(id: string): TaskView | undefined {
    this.#waited.delete(id);
    this.#changed();
    const row = this.#store.update(id, PARK_OFF, this.#now());
    return row ? this.view(row) : undefined;
  }

  /** A change its person made from an app (its title, its date, whose it is): not news to them. */
  movedByPerson(id: string): void {
    this.#movedByPerson.add(id);
  }

  /** The soonest time after `after` a park ends by itself (the watch looks then). */
  soonestParkEnd(after: number): number | undefined {
    return this.#store.soonestParkEnd(after);
  }

  archive(id: string, archived = true, by: "person" | "assistant" = "person"): TaskView {
    const task = this.#need(id, true);
    if (archived) this.#waited.delete(id);
    if (archived) this.#movedByPerson.delete(id);
    this.#changed();
    // Dropped by an assistant, its session is let go of here and put away once idle (the person's click did it first).
    if (archived) {
      const session = by === "assistant" && task.sessionId ? task.sessionId : undefined;
      if (session) this.leftover.add(session);
      const detached = session ? { sessionId: null, pastSessions: [...task.pastSessions, session] } : {};
      const removed = this.view(this.#store.update(id, { ...detached, archivedAt: this.#now() }, this.#now())!);
      this.#ended(id);
      return removed;
    }
    // Restored before `TaskWatch.sync` archived its detached session: rescue it back onto the task.
    const lastPast = !task.sessionId ? task.pastSessions.at(-1) : undefined;
    const rescued = lastPast && this.leftover.has(lastPast) && !this.#store.ofSession(lastPast) ? lastPast : undefined;
    if (rescued) this.leftover.delete(rescued);
    const reattached = rescued ? { sessionId: rescued, pastSessions: task.pastSessions.slice(0, -1) } : {};
    return this.view(this.#store.update(id, { ...reattached, archivedAt: null }, this.#now())!);
  }

  /** Sessions whose task an assistant dropped: `TaskWatch` archives each once it is idle, unless a task took it up since. */
  readonly leftover = new Set<string>();

  /**
   * The task of a session that has none yet: one a person opened by hand, an older one they wrote into again, one
   * from before tasks. The session does the work, so it is the assistant's to do (a person's own task never looks at
   * its session); it goes on the list of the conversation the session belongs to.
   */
  forSession(
    session: { readonly id: string; readonly userId: string; readonly ownerConversation: string; readonly title: string; readonly project?: string | null },
    /** For a session from before tasks: its own times, so the list keeps the order its sessions had. */
    since?: { readonly createdAt: number; readonly updatedAt: number },
  ): TaskView {
    // Taken up again: it is not put away for the task that dropped it, whatever stands for it now.
    this.leftover.delete(session.id);
    // Its own task; or the open one that let go of it (taken back by the person): the same work is not listed twice.
    const existing = this.#store.ofSession(session.id) ?? this.#store.heldBefore(session.id);
    if (existing) return this.view(existing);
    return this.create({
      ...(since ? { since } : {}),
      userId: session.userId,
      list: session.ownerConversation,
      title: session.title || session.id,
      owner: "assistant",
      sessionId: session.id,
      ...(session.project ? { projectId: session.project } : {}),
      sourceKind: "session",
    });
  }

  /** An assistant is gone: what was on its list goes on another (their Gooko's). */
  moveList(userId: string, from: string, to: string): void {
    for (const row of this.#store.list(userId, { list: from, doneSince: 0 })) this.#store.update(row.id, { list: to, parentId: null }, this.#now());
    this.#changed();
  }

  /** The task's session was archived or deleted: nobody is on it any more. */
  sessionGone(sessionId: string): void {
    const task = this.#store.ofSession(sessionId);
    if (!task) return;
    this.#store.update(task.id, { sessionId: null, pastSessions: [...task.pastSessions, sessionId] }, this.#now());
    this.#changed();
  }

  /** The finished task of a session, if that is where it stands. */
  finishedOf(sessionId: string): TaskRow | undefined {
    const task = this.#store.ofSession(sessionId) ?? this.#store.leftBy(sessionId);
    return task?.doneAt ? task : undefined;
  }

  /** A session whose folder was put away is carried on: its task is open again, with it at work on it. */
  revived(session: Parameters<Tasks["forSession"]>[0]): void {
    const task = this.#store.ofSession(session.id) ?? this.#store.leftBy(session.id);
    if (!task) return void this.forSession(session);
    this.leftover.delete(session.id);
    const open = { doneAt: null, doneBy: null, archivedAt: null, ...this.#cleared(task) };
    this.#store.update(task.id, { sessionId: session.id, pastSessions: task.pastSessions.filter((id) => id !== session.id), ...open }, this.#now());
    this.#changed();
  }

  /** Renamed by its person where they see it (a session's header, a task's card): the task and its session keep one name. */
  renamedSession(sessionId: string, title: string): void {
    const task = this.#store.ofSession(sessionId);
    if (!task || task.title === title) return;
    this.#store.update(task.id, { title }, this.#now());
    this.#changed();
  }

  /**
   * Whose it is to do changes hands. Taken back by the person: the marks of the assistant's work go (a park of their
   * own stays), and so does its session (the conversation stays where it is; the task no longer follows it). Handed to the assistant: nobody is on
   * it yet.
   */
  #hand(task: TaskRow, owner: TaskOwner): TaskRow {
    this.#waited.delete(task.id);
    if (owner === "assistant") return this.#store.update(task.id, { owner }, this.#now())!;
    return this.#store.update(
      task.id,
      {
        owner,
        ...this.#cleared(task),
        sessionId: null,
        pastSessions: task.sessionId ? [...task.pastSessions, task.sessionId] : task.pastSessions,
      },
      this.#now(),
    )!;
  }

  #need(id: string, archived = false): TaskRow {
    const task = this.#store.get(id);
    if (!task || (task.archivedAt && !archived)) throw new Error(`no such task: ${id}`);
    return task;
  }

  /**
   * What changed for a person since this was last called: whether anything a card shows did, and the tasks whose place
   * (`attention` and `reason`) did. The first call after a start only takes stock (nothing is reported for what was
   * already so, nor for where tasks stand the first time this is worked out after an update).
   */
  changes(userId: string): { readonly changed: boolean; readonly transitions: TaskTransition[]; readonly tasks: TaskView[] } {
    const tasks = this.list(userId);
    const before = this.#seen.get(userId);
    const now = new Map<string, { place: TaskPlace; shown: string }>();
    const transitions: TaskTransition[] = [];
    let changed = before === undefined || before.size !== tasks.length;
    for (const task of tasks) {
      const shown = JSON.stringify([
        task.status,
        task.title,
        task.summary,
        task.list,
        task.resources,
        task.dueOn,
        task.priority,
        task.sessionId,
        task.owner,
        task.parkedBy,
        task.parkedAt,
        task.parkUntil,
        task.parkNote,
        task.doneNote,
        task.doneBy,
        task.parentId,
        task.projectId,
      ]);
      const place = { attention: task.status.attention, reason: task.status.reason };
      now.set(task.id, { place, shown });
      const was = before?.get(task.id);
      if (was?.shown !== shown) changed = true;
      if (before && (was?.place.attention !== place.attention || was.place.reason !== place.reason))
        transitions.push({
          task,
          ...(was ? { from: was.place } : {}),
          ...(this.#movedByPerson.has(task.id) ? { byPerson: true } : {}),
          ...(this.#told.has(task.id) ? { told: true } : {}),
        });
    }
    for (const task of tasks) {
      this.#movedByPerson.delete(task.id);
      this.#told.delete(task.id);
    }
    this.#seen.set(userId, now);
    return { changed, transitions, tasks };
  }

  /** Everyone with tasks, and everyone whose list was looked at before (their last task may just have gone). */
  owners(): string[] {
    return [...new Set([...this.#store.owners(), ...this.#seen.keys()])];
  }
}
