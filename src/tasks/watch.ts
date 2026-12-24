// Keeps tasks in step with what happens to their sessions. Where a task stands is worked out when read, so nothing here
// stores it; what this does is the few things that have to happen at a moment: the marks of the last stop go when a new
// turn begins, the to-do line a turn ends on is written as one, a merged pull request finishes a task, a
// park ends when its time comes or its task needs its person, a task that newly needs its person is notified once, and
// what the server tidies up by itself (src/tasks/cleanup.ts) is done: a task nothing moved on for a week is finished (or
// asked about, when it waits on someone), and a finished one's folder is put away.

import type { ConversationHost } from "../conversations.ts";
import { lastAssistantFromEntries } from "../gooko/helpers.ts";
import type { GookoHome } from "../home.ts";
import { say } from "../local-text.ts";
import { mainOf } from "../people.ts";
import { pushEvent } from "../push/notice.ts";
import type { PushNotifyEvent } from "../push/routing.ts";
import { clientUiLanguage, noteOwnMessage } from "../reply-language.ts";
import type { PutAwayOptions } from "../sessions/archive.ts";
import { loadPersonSettings } from "../settings.ts";
import type { Kind, Store } from "../store.ts";
import { cleanupCandidates, hasDraft, sessionPrs, weekOldTasks } from "./cleanup.ts";
import { DONE_BY_SERVER, parkDue, type SessionFacts, sessionFacts } from "./state.ts";
import type { SuggestionRow } from "./suggestions.ts";
import { Tasks, type TaskTransition, type TaskView } from "./tasks.ts";

type Host = Pick<ConversationHost, "conversationInfo" | "isRunning" | "watchList"> &
  Partial<Pick<ConversationHost, "isSettling" | "askWaiting" | "listChanged">>;

/** Whether a session's result is on its way to the assistant that opened it: a note of it waits there, not handed over yet. */
const reportsBack = (store: Store, owner: string, sessionId: string) => store.pendingNoteSubjects(owner, { actionOnly: true }).includes(sessionId);

/**
 * A session's last reply (after `afterSeq`), while it is the last word: a message of its person's after it (a turn that
 * was cut before it answered) makes its error and its to-do line stale.
 */
function lastWord(store: Store, id: string, afterSeq = 0) {
  const entries = store.entries(id, 30);
  const messages = entries.filter((entry) => (entry.entry as { type?: string }).type === "message");
  const lastRole = (messages.at(-1)?.entry as { message?: { role?: string } } | undefined)?.message?.role;
  return lastRole === "user" ? undefined : lastAssistantFromEntries(entries, afterSeq);
}

/** What the server knows about a session now, as a task's state needs it. */
export function sessionFactsOf(store: Store, host: Pick<Host, "conversationInfo" | "isRunning" | "isSettling" | "askWaiting">, id: string): SessionFacts {
  const row = store.conversation(id);
  if (!row || row.status === "archived") return { phase: "none" };
  const info = host.conversationInfo(id);
  // A turn that is settling has not said where it stopped yet (its to-do line is written once it has settled): still
  // running, not idle, so nothing reads it as stopped with nothing open (a merged pull request would mark it ready).
  // A turn waiting on its `ask_user` card waits on its person (src/conversation-asks.ts), as a parked one does. One that
  // goes on without the answer needs it too: the sooner it comes, the less is left waiting for it.
  const works = host.isRunning(id) && host.askWaiting?.(id) === undefined;
  const jobs = info?.runningJobs ?? 0;
  const asksMeanwhile = (works || jobs > 0) && store.attention.asksWhileWorking(id);
  const running = (works && !asksMeanwhile) || host.isSettling?.(id) === true;
  const preparing = row.status === "preparing";
  const runningJobs = asksMeanwhile ? 0 : jobs;
  if (running || preparing || runningJobs > 0) return sessionFacts({ exists: true, running, preparing, runningJobs });
  // Its own words for what went wrong when it left some; else that much, in the person's language (a card shows it).
  if (row.status === "failed") {
    const lastError = row.error || say(clientUiLanguage(store, row.userId), "Setup failed", "初始化失败");
    return sessionFacts({ exists: true, running: false, setupFailed: true, lastError });
  }
  const askQuestions = store.attention.questionSummaries(id);
  const secret = store.attention.firstOpenSecret(id);
  const secretLabel = secret?.label || secret?.name;
  const pendingQuestions =
    askQuestions.length > 0
      ? askQuestions
      : secretLabel
        ? [say(clientUiLanguage(store, row.userId), `Authorize secret “${secretLabel}”`, `授权密钥「${secretLabel}」`)]
        : [];
  // A question comes before an error (`sessionFacts`): then the entries need not be read.
  const last = pendingQuestions.length > 0 ? undefined : lastWord(store, id);
  return sessionFacts({
    exists: true,
    running: false,
    ...(last?.error ? { lastError: last.error } : {}),
    pendingQuestions,
    unread: row.unread,
    checksPending: info?.pr?.checks === "pending",
    handingBack: reportsBack(store, row.ownerConversation, id),
  });
}

/**
 * The notification of a task that newly needs its person, or undefined when this change tells them nothing new: once
 * on entering `blocked` and once on entering `yours`, never for news, parked, quiet, a result ready to finish (it
 * waits on the list). A park whose time came is told by the watch when
 * it ends it (`woke`), not here; a follow-up's result was told by its own note. `reported`: its session's result went
 * to the assistant that opened it, whose reply is the one notification. The body starts with why, as the task list
 * words it, so it reads on its own under the task's title.
 */
export function taskNotification(home: GookoHome, store: Store, transition: TaskTransition, reported = false): PushNotifyEvent | undefined {
  const { task, from } = transition;
  // A task just made says nothing yet; what was already so at the last start is not news; nor is what its person did.
  if (from === undefined || reported || transition.byPerson || transition.told) return undefined;
  const { attention, reason, line } = task.status;
  if (attention !== "blocked" && attention !== "yours") return undefined;
  const words = (en: string, zh: string) => say(clientUiLanguage(store, task.userId), en, zh);
  const status =
    reason === "todo"
      ? words("Ready to review", "等你查看")
      : reason === "failed"
        ? words("Stopped on an error", "运行出错")
        : // A session's own question is already notified when its turn ends (src/push/triggers.ts); one its
          // assistant wrote on the task (no card in the session) is not.
          reason === "question" && task.needsKind === "input"
          ? words("Needs your answer", "等你回答")
          : undefined;
  return status ? taskEvent(home, store, task, status, line) : undefined;
}

/** A park's time came (`TaskWatch` ends it): its task is back on its person's list, told once. */
export function parkNotification(home: GookoHome, store: Store, task: TaskView): PushNotifyEvent {
  const status = say(clientUiLanguage(store, task.userId), "Time’s up", "到时间了");
  return taskEvent(home, store, task, status, task.status.line);
}

/** Told in its conversation, under its title. */
function taskEvent(home: GookoHome, store: Store, task: TaskView, status: string, line: string | undefined): PushNotifyEvent {
  const body = line ? say(clientUiLanguage(store, task.userId), `${status}: ${line}`, `${status}：${line}`) : status;
  return pushEvent({ home, store }, task.userId, task.id, { title: task.title, body, kind: "reply" });
}

/** What keeps the app icon's count: how many tasks stop on each person, and when that number moved. */
type AppBadge = { countBlockedTasks(count: (userId: string) => number): void; syncBadge(userId: string): void };

const blockedIn = (tasks: readonly TaskView[]): number => tasks.filter((task) => task.status.attention === "blocked").length;

export class TaskWatch {
  readonly tasks: Tasks;
  readonly #home: GookoHome;
  readonly #store: Store;
  readonly #host: Host;
  readonly #notify: (event: PushNotifyEvent) => void;
  /** The sessions seen running at the last list change, to tell a turn's start and end. */
  /** Whether a session has a pull request open that its badge does not show (PrFollower.hasOpenPr): the cleanup leaves it then. */
  hasOpenPr?: (sessionId: string) => Promise<boolean>;
  /** Stops what a finished session left running: its commands, its start script. */
  stopWork?: (sessionId: string) => void;
  readonly #running = new Set<string>();
  /** Finished sessions whose folder is being put away, and the ones where that just failed. */
  readonly #puttingAway = new Set<string>();
  readonly #archive: ((sessionId: string, options: PutAwayOptions) => Promise<{ readonly note: string } | undefined>) | undefined;
  /** Each person's tasks stopped on them at the last look (what the app icon's count adds to the unread chats). */
  readonly #blocked = new Map<string, number>();
  readonly #badge: AppBadge | undefined;
  /** Sessions whose last turn's result went to the assistant that opened them (until they run again). */
  readonly #reported = new Set<string>();
  /** Sessions that ran since their tasks were last looked at: a turn that ended where the last one did is news all the same. */
  readonly #ranSince = new Set<string>();
  readonly #listeners = new Set<(userId: string, tasks: readonly TaskView[], suggestions: readonly SuggestionRow[]) => void>();
  /** Each person's waiting suggestions as last sent, to tell when they changed. */
  readonly #suggested = new Map<string, string>();
  readonly #clock: NodeJS.Timeout;
  #timer: NodeJS.Timeout | undefined;
  /** A look at the moment the soonest park ends (the hourly one would be up to an hour late). */
  #parkTimer: NodeJS.Timeout | undefined;
  #parkTimerAt: number | undefined;
  #stopped = false;

  constructor(
    home: GookoHome,
    store: Store,
    host: Host,
    notify: (event: PushNotifyEvent) => void,
    /** Archives a session by the usual rules (what cannot be deleted safely is kept; `deleteBranch`: a local branch its merged pull request covers goes too). */
    archive?: (sessionId: string, options: PutAwayOptions) => Promise<{ readonly note: string } | undefined>,
    /** The app icon's count (src/push/service.ts): it adds each person's tasks stopped on them, and is synced when that number moves. */
    badge?: AppBadge,
  ) {
    this.#archive = archive;
    this.#badge = badge;
    this.#home = home;
    this.#store = store;
    this.#host = host;
    this.#notify = notify;
    this.tasks = new Tasks({
      store: store.tasks,
      facts: (id) => sessionFactsOf(store, host, id),
      changed: () => this.later(),
      // Finished: the follow-ups about it have nothing left to look for, and nobody looks after what it left running.
      ended: (id) => {
        store.disableTaskSchedules(id);
        this.stopWork?.(id);
        host.listChanged?.();
      },
      reopened: () => host.listChanged?.(),
    });
    badge?.countBlockedTasks((userId) => this.blockedCount(userId));
    host.watchList((conversations) => this.listChanged(conversations));
    store.suggestions.onChange = () => this.later();
    // Stock is taken now, at the start: what happens first after it (a pull request merged, a turn that fails) is then
    // a change like any other, not the baseline.
    // The tasks stopped on each person are counted with it, so the first change after a start is synced to their phone.
    for (const userId of this.tasks.owners()) this.#blocked.set(userId, blockedIn(this.tasks.changes(userId).tasks));
    // Time alone changes what a card shows (a park whose time came, a finished one leaving the list) and what the server
    // tidies up (a day, a week gone by): looked at every hour, whether or not anything happened, and when a park ends.
    this.#clock = setInterval(() => this.later(), 3_600_000);
    this.#clock.unref();
  }

  /**
   * A conversation started, stopped, was read, got a pull request or was archived. A session that starts a turn loses
   * the marks of its last stop here, when the turn begins and not when its message was taken in: a message queued
   * behind a running turn must not clear what that turn is about to conclude.
   */
  listChanged(conversations: readonly { readonly id: string; readonly kind: string; readonly running: boolean }[]): void {
    if (this.#stopped) return;
    for (const conversation of conversations) {
      if (conversation.kind !== "session") continue;
      const was = this.#running.has(conversation.id);
      if (conversation.running && !was) {
        this.#running.add(conversation.id);
        this.#reported.delete(conversation.id);
        this.#ranSince.add(conversation.id);
        this.turnStarted(conversation.id);
      } else if (!conversation.running && was) {
        this.#running.delete(conversation.id);
        // Its settling has just left a note for the assistant that opened it, when it reports back.
        const row = this.#store.conversation(conversation.id);
        if (row && reportsBack(this.#store, row.ownerConversation, row.id)) this.#reported.add(row.id);
      }
    }
    this.later();
  }

  /** A turn of a task's session began: what its last stop concluded no longer stands. */
  turnStarted(conversationId: string): void {
    this.tasks.turnStarted(conversationId);
  }

  /**
   * A turn of a session settled, its reply stored: the to-do line it ended on becomes its task's mark (`by`: whether
   * its person's own message drove the turn; `fromSeq`: where the turn began, so a turn cut before it said anything
   * does not bring back the line of the one before). Not when the session already runs again (a queued message
   * started the next turn, which will say where things stand).
   */
  turnEnded(conversationId: string, by: "session" | "session_person" = "session", fromSeq = 0): void {
    // Also while the server drains: the turns it lets finish still say where they stopped (the store is open till the end).
    if (this.#host.isRunning(conversationId)) return;
    // Closed in this very turn: what the turn went on to start is stopped with it.
    if (this.tasks.finishedOf(conversationId)) this.stopWork?.(conversationId);
    const last = lastWord(this.#store, conversationId, fromSeq);
    // A reply that broke off or failed is not a stop on a to-do line (the apps do not show its line either).
    const todo = last && !last.error && !last.aborted ? last.todo : undefined;
    this.tasks.turnEnded(conversationId, todo, by);
  }

  /**
   * Puts a finished session's folder away by the usual rules, once nothing runs in it (a turn, its setup). Its local
   * branch goes too when its pull request was merged, unless another of its is still open.
   */
  #putAway(sessionId: string, merged: boolean): void {
    if (this.#puttingAway.has(sessionId) || this.#host.isRunning(sessionId) || sessionFactsOf(this.#store, this.#host, sessionId).phase === "running") return;
    this.#puttingAway.add(sessionId);
    void (merged && this.hasOpenPr ? this.hasOpenPr(sessionId) : Promise.resolve(false))
      .then(async (open) => {
        // Taken up again, or being written in, while its pull requests were asked about or its process was let go: it stays.
        const still = () => Boolean(this.#store.tasks.get(sessionId)?.doneAt) && !hasDraft(this.#store, sessionId);
        const done = still() ? await this.#archive?.(sessionId, { still, ...(merged && !open ? { deleteBranch: true } : {}) }) : undefined;
        if (done) console.log(`${sessionId}: ${done.note}`);
        this.#puttingAway.delete(sessionId);
      })
      // Said once and left for a while: the look every hour tries again.
      .catch((error) => {
        console.error(`putting away a session (${sessionId}) failed:`, error);
        setTimeout(() => this.#puttingAway.delete(sessionId), 3_000_000).unref();
      });
  }

  /**
   * Their person wrote into a conversation. A finished task is open again, one set aside is taken back; and the language
   * they wrote in is noted, as for every message of theirs.
   */
  personWrote(row: { readonly id: string; readonly kind: Kind; readonly userId: string }, message: string): void {
    if (row.kind === "session") {
      if (this.tasks.finishedOf(row.id)) this.tasks.reopen(row.id);
      this.tasks.personWrote(row.id);
    }
    noteOwnMessage(this.#store, row.userId, row.kind, message);
  }

  /**
   * A follow-up came back (`text`: what it found, or that nothing came by its last day): when it is about one of its
   * person's tasks, that is written on the task (`Tasks.followUpCame`).
   */
  followUpCame(schedule: { readonly id: string; readonly userId: string }, text: string): void {
    const taskId = this.#store.scheduleTask(schedule.id);
    const task = taskId ? this.#store.tasks.get(taskId) : undefined;
    // A routine handed to another person keeps the id of a task that stayed with the one before.
    if (task?.userId === schedule.userId) this.tasks.followUpCame(task.id, text);
  }

  /** How many of a person's tasks are stopped on them now (`attention: "blocked"`): part of the app icon's count. */
  blockedCount(userId: string): number {
    return blockedIn(this.tasks.list(userId));
  }

  /** The same as of the last look, without looking again: when it moves, the look that saw it tells `watch`'s listeners. */
  blockedSeen(userId: string): number {
    return this.#blocked.get(userId) ?? 0;
  }

  /** An assistant was deleted: its tasks and what waited on its list go to their person's Gooko. */
  assistantGone(userId: string, list: string): void {
    this.tasks.moveList(userId, list, mainOf(userId));
    this.#store.suggestions.moveList(userId, list, mainOf(userId));
  }

  /** Looks soon (a burst of changes is one look). */
  later(): void {
    if (this.#timer || this.#stopped) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (this.#stopped) return;
      try {
        this.sync();
      } catch (error) {
        console.error("keeping tasks in step failed:", error);
      }
    }, 200);
    this.#timer.unref();
  }

  /** The server is stopping: no more looks (the database may be closed by the time one would run). */
  stop(): void {
    this.#stopped = true;
    clearInterval(this.#clock);
    if (this.#parkTimer) clearTimeout(this.#parkTimer);
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  /** One listener that throws does not keep the others, or the notifications after them, from happening. */
  #tell(userId: string, tasks: readonly TaskView[], suggestions: readonly SuggestionRow[]): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener(userId, tasks, suggestions);
      } catch (error) {
        console.error("sending tasks to the apps failed:", error);
      }
    }
  }

  /** Called with a person's tasks and waiting suggestions, whole, whenever something a card shows changed (the apps' lists). */
  watch(listener: (userId: string, tasks: readonly TaskView[], suggestions: readonly SuggestionRow[]) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Brings tasks up to date with their sessions and notifies what newly needs its person. */
  sync(): void {
    const now = Date.now();
    const prOf = (sessionId: string) => this.#host.conversationInfo(sessionId)?.pr;
    for (const userId of new Set([...this.tasks.owners(), ...this.#store.suggestions.owners()])) {
      for (const { id } of this.#store.tasks.list(userId)) {
        const pr = prOf(id);
        // Another pull request of the session is still open: the work goes on there.
        if (!pr || !sessionPrs(this.#store, id, pr).merged) continue;
        const note = say(clientUiLanguage(this.#store, userId), `PR #${pr.number} merged`, `PR #${pr.number} 已合并`);
        this.tasks.prMerged(id, pr.number, note, this.#store.tasks.followedUp(id));
      }
      // A week with nothing moving on a task finishes it for its person: silently, since finishing deletes nothing and
      // writing in it takes it up again. One that waits on someone is asked about instead.
      for (const { task, does } of weekOldTasks(this.#store, this.tasks, userId, prOf, now)) {
        if (does === "finish") this.tasks.close(task.id, DONE_BY_SERVER);
        else {
          const ask = say(clientUiLanguage(this.#store, userId), `A week without news: ${task.waitingOn}`, `一周没有动静：${task.waitingOn}`);
          this.tasks.stillWaiting(task.id, ask);
          // What its session last reported to its assistant was told a week ago; this is new.
          this.#reported.delete(task.id);
        }
      }
      const woke = this.#settleParks(userId);
      const seen = this.tasks.changes(userId);
      // The app icon counts the tasks stopped on their person: a change in how many is synced to their phone.
      const blocked = blockedIn(seen.tasks);
      const blockedBefore = this.#blocked.get(userId);
      this.#blocked.set(userId, blocked);
      if (blockedBefore !== undefined && blockedBefore !== blocked) this.#badge?.syncBadge(userId);
      // Suggestions past their time go here too (`waiting` lets them go), so the hourly look takes them off the apps.
      const suggestions = this.#store.suggestions.waiting(userId);
      // What a card shows of each (not when it was written: two writes can share a millisecond).
      const shown = JSON.stringify(suggestions.map((s) => [s.id, s.list, s.title, s.why, s.noticed, s.plan, s.asked, s.projectId, s.sourceLink]));
      const suggestionsChanged = (this.#suggested.get(userId) ?? "[]") !== shown;
      this.#suggested.set(userId, shown);
      if (seen.changed || suggestionsChanged) this.#tell(userId, seen.tasks, suggestions);
      // A session that ran and stopped where it had stopped before (it failed again, it asks again) shows no change
      // of state: said as one, since a turn went by.
      const again = seen.tasks
        .filter((task) => this.#ranSince.has(task.id) && !this.#host.isRunning(task.id))
        .filter((task) => !seen.transitions.some((t) => t.task.id === task.id))
        .map((task): TaskTransition => ({ task, from: { attention: "running", reason: "running" } }));
      for (const task of seen.tasks) if (!this.#host.isRunning(task.id)) this.#ranSince.delete(task.id);
      for (const transition of [...seen.transitions, ...again]) {
        // Set aside until a time that came while its session runs: told once it stops, when its park is ended; and
        // one whose park just ended is told that way (below), once.
        if (transition.task.parkedAt || woke.some((task) => task.id === transition.task.id)) continue;
        const sessionId = transition.task.id;
        // Its result is on its way to the assistant that opened it: known when the turn ended, or by now (the note of
        // it is written a moment after the session stops, and a session that failed while setting up never ran).
        const owner = this.#store.conversation(sessionId)?.ownerConversation;
        const reported = this.#reported.has(sessionId) || Boolean(owner && reportsBack(this.#store, owner, sessionId));
        const event = taskNotification(this.#home, this.#store, transition, reported);
        // A session's task follows the person's switch for hearing from sessions (the one its questions obey).
        if (event?.conversationKind === "session" && loadPersonSettings(this.#home, userId).push.sessionAskUser === false) continue;
        if (event) this.#notify(event);
      }
      for (const task of woke) {
        const event = parkNotification(this.#home, this.#store, task);
        if (event.conversationKind === "session" && loadPersonSettings(this.#home, userId).push.sessionAskUser === false) continue;
        this.#notify(event);
      }
    }
    for (const { session, merged } of cleanupCandidates(this.#store, prOf, now)) this.#putAway(session.id, merged);
    this.#armParkTimer();
  }

  /**
   * Ends the parks of a person's open tasks that no longer hold, so
   * that what ends one is not undone later: one whose task needs its person now (a question, a failure) ends for good;
   * one whose time came ends, once its session is not running (it is told then, not while the session is at work).
   * Returns the tasks whose park's time came, to be told once.
   */
  #settleParks(userId: string): TaskView[] {
    const woke: TaskView[] = [];
    const now = Date.now();
    for (const task of this.tasks.list(userId)) {
      if (!task.parkedAt || task.doneAt) continue;
      if (task.status.attention === "blocked") {
        this.tasks.needsPerson(task.id);
        continue;
      }
      if (!parkDue(task, now)) continue;
      if (this.#host.isRunning(task.id) || sessionFactsOf(this.#store, this.#host, task.id).phase === "running") continue;
      const back = this.tasks.parkTimeCame(task.id);
      if (back) woke.push(back);
    }
    return woke;
  }

  /**
   * Looks again when the soonest park ends (at most as far ahead as the hourly look). One whose time already came waits
   * on its session to stop, which is a look of its own.
   */
  #armParkTimer(): void {
    if (this.#stopped) return;
    const at = this.tasks.soonestParkEnd(Date.now());
    if (at === this.#parkTimerAt) return;
    if (this.#parkTimer) clearTimeout(this.#parkTimer);
    this.#parkTimer = undefined;
    this.#parkTimerAt = at;
    if (at === undefined) return;
    this.#parkTimer = setTimeout(
      () => {
        this.#parkTimer = undefined;
        this.#parkTimerAt = undefined;
        this.later();
      },
      Math.min(Math.max(0, at - Date.now()) + 50, 3_600_000),
    );
    this.#parkTimer.unref();
  }
}
