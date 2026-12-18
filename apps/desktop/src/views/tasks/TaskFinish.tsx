// The app's part in finishing and removing a task (taskFinish.ts): the callbacks the sidebar and a session's header
// use, and the archive dialog for a task removed with its session.
import { lazy, Suspense, useMemo, useRef, useSyncExternalStore } from "react";
import type { TaskInfo } from "../../../../../src/protocol.ts";
import type { GookoClient } from "../../client.ts";
import { removeAsk } from "./taskFinish.ts";
import { useTaskActions } from "./taskText.ts";

const ArchiveSessionDialog = lazy(() => import("../../components/ArchiveSessionDialog.tsx").then((m) => ({ default: m.ArchiveSessionDialog })));

/** Stable callbacks: done, set aside and remove for a task, and archiving a session, which asks through its task when it has one. */
export function useTaskFinish(client: GookoClient, archiveSession: (id: string) => void) {
  const actions = useTaskActions(client);
  const latest = { actions, archiveSession };
  const ref = useRef(latest);
  ref.current = latest;
  return useMemo(
    () => ({
      done: async (task: TaskInfo) => ref.current.actions.done(task),
      park: (task: TaskInfo, until?: number, note?: string) => void ref.current.actions.park(task, until, note),
      unpark: (task: TaskInfo) => void ref.current.actions.unpark(task),
      remove: (task: TaskInfo) => void ref.current.actions.remove(task),
      hand: (task: TaskInfo, to: "assistant" | "person") => void ref.current.actions.hand(task, to),
      /**
       * Putting a session away. One whose open task is still on the list: done takes the task off it and leaves the
       * session (one whose setup failed never started, so its task is removed). Any other (a done task's, one that is
       * nobody's task) is archived as before, asked first.
       */
      archive: (sessionId: string) => {
        const task = client.tasks.find((item) => item.sessionId === sessionId && item.attention !== "done");
        if (!task) ref.current.archiveSession(sessionId);
        else if (client.conversations.find((c) => c.id === sessionId)?.setup === "failed") void ref.current.actions.remove(task);
        else void ref.current.actions.done(task);
      },
    }),
    [client],
  );
}

export function TaskRemoveDialog({ client, onArchived }: { client: GookoClient; onArchived: (sessionId: string, note?: string) => void }) {
  const asking = useSyncExternalStore(removeAsk.subscribe, removeAsk.get);
  if (!asking) return null;
  return (
    <Suspense fallback={null}>
      <ArchiveSessionDialog
        key={asking.task.id}
        client={client}
        conversationId={asking.sessionId}
        removeTask={asking.task.id}
        onClose={removeAsk.close}
        onArchived={onArchived}
      />
    </Suspense>
  );
}
