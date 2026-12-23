// What may be done to a task now, from its conversation. No React.
import type { TaskInfo } from "../../../../../src/protocol.ts";
import type { GookoClient } from "../../client.ts";

/** Whether a task's conversation is in the middle of a turn or of its setup (stopped first, before it is finished). */
export const sessionBusy = (session?: { readonly running?: boolean; readonly setup?: string }): boolean =>
  Boolean(session && (session.running || session.setup === "preparing"));

/** A task that is mid-turn: finished once that is stopped. */
export const finishBlocked = (client: GookoClient, task: Pick<TaskInfo, "id">): boolean => sessionBusy(client.conversations.find((c) => c.id === task.id));
