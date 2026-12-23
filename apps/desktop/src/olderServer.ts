// What a server on an older protocol sends, made readable for this app. The two are updated separately (the server's
// update waits until nothing runs), so for a while this app follows a server that is behind; the sidebar says which
// side to update (protocolCompat.ts). This translates nothing from one version to the other: it fills in what this app
// cannot draw a conversation without, so the window stands and conversations can be read until the server is
// updated. A message that lacks nothing comes back as the same object.

import type { ConversationInfo, LiveDraft, ProjectedEntry, ServerMessage, TaskInfo } from "../../../src/protocol.ts";
import { prBadgeOf } from "../../../src/shared/pr-tone.ts";
import { systemTriggerOf } from "../../../src/shared/system-trigger.ts";
import { byPlace, taskCountsOf, taskView } from "../../../src/shared/task-view.ts";
import { toolStepOf } from "../../../src/shared/tool-step.ts";

/** A tool call sent without its step (before protocol 13). */
const lacksStep = (call: { readonly step?: unknown }): boolean => typeof call.step !== "object" || call.step === null;

/** The entry with a step for each tool call: one that came without is worded here, from its arguments as the wire cut them. */
function readableEntry(entry: ProjectedEntry): ProjectedEntry {
  // A wake-up without its line (before protocol 17).
  if (entry.kind === "trigger" && !entry.line) return { ...entry, ...systemTriggerOf({ ...entry, text: entry.body }) };
  if (entry.kind !== "assistant" || !entry.parts.some((part) => part.type === "tool_call" && lacksStep(part))) return entry;
  return {
    ...entry,
    parts: entry.parts.map((part) => (part.type === "tool_call" && lacksStep(part) ? { ...part, step: toolStepOf(part.name, part.args) } : part)),
  };
}

/** Entries that came in a request's answer (`history_around`), each readable. */
export function entriesFromOlderServer(entries: readonly ProjectedEntry[]): readonly ProjectedEntry[] {
  const readable = entries.map(readableEntry);
  return readable.some((entry, i) => entry !== entries[i]) ? readable : entries;
}

/**
 * What streams, as parts. A draft from before protocol 13 (its `blocks` and `tools`) starts empty here: the next
 * `live` events fill it again and the stored message replaces it.
 */
function readableDraft(draft: LiveDraft | undefined): LiveDraft {
  if (draft && Array.isArray(draft.parts)) return draft;
  return { parts: [], ...(draft?.dock ? { dock: draft.dock } : {}) };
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
    case "snapshot": {
      const entries = entriesFromOlderServer(message.entries);
      const draft = readableDraft(message.draft);
      return entries === message.entries && draft === message.draft ? message : { ...message, entries, draft };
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
    case "live": {
      const event = message.event;
      if (event?.type !== "tool_execution_start" || !lacksStep(event)) return message;
      return { ...message, event: { ...event, step: toolStepOf(event.toolName, event.args) } };
    }
    default:
      return message;
  }
}
