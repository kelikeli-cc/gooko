// What a server one protocol behind sends, made readable for this app. The two are updated separately (the server's
// update waits until nothing runs), so for a while this app follows a server that is behind; the sidebar says which
// side to update (protocolCompat.ts). This translates nothing from one version to the other: it fills in what this app
// cannot draw without, so the window stands and the server can be updated from it. A message that lacks nothing comes
// back as the same object. Only for the servers from MIN_CLIENT_PROTOCOL on (now: 16, before the server worked out a
// wake-up's line, a pull request's tone and the tasks' rows): raising that number takes out what it covered here.

import type { ConversationInfo, ProjectedEntry, ServerMessage, TaskInfo } from "../../../src/protocol.ts";
import { prBadgeOf } from "../../../src/shared/pr-tone.ts";
import { systemTriggerOf } from "../../../src/shared/system-trigger.ts";
import { byPlace, taskCountsOf, taskView } from "../../../src/shared/task-view.ts";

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

/** Tasks sent without what their rows say, and so in no order. */
export function tasksFromOlderServer(tasks: readonly TaskInfo[]): readonly TaskInfo[] {
  return tasks.every((task) => task.row) ? tasks : tasks.map(taskView).sort(byPlace);
}

export function fromOlderServer(message: ServerMessage): ServerMessage {
  switch (message.t) {
    case "welcome": {
      const conversations = conversationsFromOlderServer(message.conversations);
      const tasks = tasksFromOlderServer(message.tasks ?? []);
      return conversations === message.conversations && message.taskCounts ? message : { ...message, conversations, tasks, taskCounts: taskCountsOf(tasks) };
    }
    case "conversations": {
      const conversations = conversationsFromOlderServer(message.conversations);
      return conversations === message.conversations ? message : { ...message, conversations };
    }
    case "tasks": {
      if (message.taskCounts) return message;
      const tasks = tasksFromOlderServer(message.tasks);
      return { ...message, tasks, taskCounts: taskCountsOf(tasks) };
    }
    case "snapshot":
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
