// What a server one protocol behind sends, made readable for this app. The two are updated separately (the server's
// update waits until nothing runs), so for a while this app follows a server that is behind; the sidebar says which
// side to update (protocolCompat.ts). This translates nothing from one version to the other: it fills in what this app
// cannot draw without, so the window stands and the server can be updated from it. A message that lacks nothing comes
// back as the same object. Only for the servers from MIN_CLIENT_PROTOCOL on (now: 16, before the server worked out a
// wake-up's line, a pull request's tone and the tasks' rows): raising that number takes out what it covered here. An
// assistant's `tint` is also missing before 0.3.6, but its chat then gets a color from its id (theme/chatColors.ts).

import type { ConversationInfo, ConversationState, HostInfo, ProjectedEntry, ServerMessage, TaskCounts, TaskInfo } from "../../../src/protocol.ts";
import { prBadgeOf } from "../../../src/shared/pr-tone.ts";
import { systemTriggerOf } from "../../../src/shared/system-trigger.ts";
import { byPlace, taskCountsOf, taskView } from "../../../src/shared/task-view.ts";

/** Whether the server keeps what a message replies to: one before protocol 17 drops it without a word, so none is offered. */
export const takesQuotes = (host: HostInfo | undefined): boolean => !host || (host.protocol ?? 0) >= 17;

/** The entry with a wake-up's line. */
const readableEntry = (entry: ProjectedEntry): ProjectedEntry =>
  entry.kind === "trigger" && !entry.line ? { ...entry, ...systemTriggerOf({ ...entry, text: entry.body }) } : entry;

/** Entries that came in a request's answer (`history_around`), each readable. */
export function entriesFromOlderServer(entries: readonly ProjectedEntry[]): readonly ProjectedEntry[] {
  const readable = entries.map(readableEntry);
  return readable.some((entry, i) => entry !== entries[i]) ? readable : entries;
}

/** Conversations whose pull request came without its tone. */
export function conversationsFromOlderServer(conversations: readonly ConversationInfo[]): readonly ConversationInfo[] {
  if (!conversations.some((c) => c.pr && !c.pr.tone)) return conversations;
  return conversations.map((c) => (c.pr && !c.pr.tone ? { ...c, pr: prBadgeOf(c.pr) } : c));
}

/** When a conversation's turn began, as far as the app knows. */
type TurnStart = (conversation: string) => number | undefined;

/** A turn that goes on without its start, which a server before protocol 19 says in the list only. */
const stateFromOlderServer = (state: ConversationState, conversation: string, since: TurnStart): ConversationState =>
  state.streaming && state.turnStartedAt === undefined ? { ...state, turnStartedAt: since(conversation) ?? Date.now() } : state;

/** Tasks sent without what their rows say, and so in no order. */
export function tasksFromOlderServer(tasks: readonly TaskInfo[]): readonly TaskInfo[] {
  return tasks.every((task) => task.row) ? tasks : tasks.map(taskView).sort(byPlace);
}

/** The task board with its rows and its counts, which came together. */
export function taskBoardFromOlderServer<T extends { readonly tasks?: readonly TaskInfo[]; readonly taskCounts?: TaskCounts }>(board: T): T {
  if (board.taskCounts) return board;
  const tasks = tasksFromOlderServer(board.tasks ?? []);
  return { ...board, tasks, taskCounts: taskCountsOf(tasks) };
}

export function fromOlderServer(message: ServerMessage, since: TurnStart = () => undefined): ServerMessage {
  switch (message.t) {
    case "welcome": {
      const board = taskBoardFromOlderServer(message);
      const conversations = conversationsFromOlderServer(message.conversations);
      return conversations === message.conversations ? board : { ...board, conversations };
    }
    case "conversations": {
      const conversations = conversationsFromOlderServer(message.conversations);
      return conversations === message.conversations ? message : { ...message, conversations };
    }
    case "tasks":
      return taskBoardFromOlderServer(message);
    case "snapshot": {
      const entries = entriesFromOlderServer(message.entries);
      const state = stateFromOlderServer(message.state, message.conversation, since);
      return entries === message.entries && state === message.state ? message : { ...message, entries, state };
    }
    case "state": {
      const state = stateFromOlderServer(message.state, message.conversation, since);
      return state === message.state ? message : { ...message, state };
    }
    case "history": {
      const entries = entriesFromOlderServer(message.entries);
      return entries === message.entries ? message : { ...message, entries };
    }
    case "entry":
    case "entry_updated": {
      const entry = readableEntry(message.entry);
      return entry === message.entry ? message : { ...message, entry };
    }
    default:
      return message;
  }
}
