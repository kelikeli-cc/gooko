// Finishing a task puts nothing away: its session stays, and the server
// cleans it up later. Removing a task ("I'm dropping this") still archives its session at once, and asks first with
// the archive dialog (App shows it for what `removeAsk` holds).
import type { TaskInfo } from "../../../../../src/protocol.ts";
import type { GookoClient } from "../../client.ts";

export interface RemoveAsk {
  readonly task: TaskInfo;
  readonly sessionId: string;
}

let asking: RemoveAsk | undefined;
const listeners = new Set<() => void>();
const set = (next: RemoveAsk | undefined) => {
  asking = next;
  for (const listener of listeners) listener();
};

/** The task whose removal waits on the person's answer, if any. */
export const removeAsk = {
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  get: () => asking,
  open: (task: TaskInfo, sessionId: string) => {
    // Another task's question is up: that one stays, this click is dropped.
    if (!asking || asking.task.id === task.id) set({ task, sessionId });
  },
  close: () => set(undefined),
};

/** The session at work on a task, while it is still there. */
export const liveSessionOf = (client: GookoClient, task: TaskInfo) => (task.sessionId ? client.conversations.find((c) => c.id === task.sessionId) : undefined);

/** Whether a session is in the middle of a turn or of its setup (stopped first, before its task is finished or removed). */
export const sessionBusy = (session?: { readonly running?: boolean; readonly setup?: string }): boolean =>
  Boolean(session && (session.running || session.setup === "preparing"));

/** A task whose session is mid-turn: finished or removed once that is stopped. */
export const finishBlocked = (client: GookoClient, task: TaskInfo): boolean => sessionBusy(liveSessionOf(client, task));
