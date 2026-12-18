// The words and the mark of a task wherever one shows: a row on the task page, its card, the pill in its session's
// header. One place, so the three say the same thing.

import { useCallback, useRef, useState } from "react";
import { toast } from "@/components/ui/Toaster";
import type { TaskInfo } from "../../../../../src/protocol.ts";
import type { AssistantInfo, GookoClient } from "../../client.ts";
import { useGookoIdentity } from "../../components/GookoIdentity.tsx";
import { useT } from "../../i18n.ts";
import { formatMessageTime, shortDate } from "../../time.ts";
import { finishBlocked, liveSessionOf, removeAsk } from "./taskFinish.ts";
import { dueState, localDay } from "./taskGroups.ts";
import { cardText, reasonText, reasonWord } from "./taskReasons.ts";

const dayOf = (dueOn: string) => {
  const [y, m, d] = dueOn.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1).getTime();
};

/** What a task says about itself, in the interface language. `listName`: the assistant whose list it is on. */
export function useTaskText(listName: (list: string) => string) {
  const t = useT();
  const opts = { when: (at: number) => formatMessageTime(at), listName };
  /** Where it stands, in a few words (a card, the pill in a session's header). */
  const label = (task: TaskInfo): string => reasonWord(task, t, opts);
  /** The one muted line of its row: the question, the to-do, the reply, why it is set aside. */
  const rowLine = (task: TaskInfo): string => reasonText(task, t, { ...opts, now: Date.now() });
  /** Its card's line: where it stands, then the row's line where that says more. */
  const cardLine = (task: TaskInfo): string => cardText(task, t, { ...opts, now: Date.now() });
  /** Its date, said against today; nothing once it is done. `short`: the day alone (a row), red when it has passed. */
  const due = (task: TaskInfo, short = false): { readonly text: string; readonly late: boolean } | undefined => {
    if (!task.dueOn || task.attention === "done") return undefined;
    const when = dueState(task.dueOn, localDay());
    const date = shortDate(dayOf(task.dueOn));
    if (short) return { text: when === "today" ? t("tasks.today") : date, late: when === "overdue" };
    return when === "today"
      ? { text: t("tasks.dueToday"), late: false }
      : when === "overdue"
        ? { text: t("tasks.overdue", { date }), late: true }
        : { text: t("tasks.due", { date }), late: false };
  };
  return { label, rowLine, cardLine, due };
}

/** Resolves a task/suggestion list id to its assistant name, the person's Gooko, or "Removed assistant". */
export function useTaskListName(assistants: readonly AssistantInfo[], homeId: string): (list: string) => string {
  const t = useT();
  const own = useGookoIdentity();
  return useCallback(
    (list: string) => assistants.find((a) => a.conversationId === list)?.name ?? (list === homeId || !list ? own.name : t("tasks.goneAssistant")),
    [assistants, homeId, own.name, t],
  );
}

/** Shared suggestion accept/dismiss actions with per-suggestion in-flight dedup so double-clicks never error-toast. */
export function useSuggestionActions(client: GookoClient) {
  const [busyIds, setBusyIds] = useState<readonly string[]>([]);
  const inFlight = useRef<Set<string>>(new Set());

  const run = useCallback(
    async (id: string, method: "suggestion_accept" | "suggestion_dismiss", params: Record<string, unknown>): Promise<string | undefined> => {
      if (inFlight.current.has(id)) return undefined;
      inFlight.current.add(id);
      setBusyIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
      try {
        await client.request(method, params);
        return undefined;
      } catch (reason: unknown) {
        return reason instanceof Error ? reason.message : String(reason);
      } finally {
        inFlight.current.delete(id);
        setBusyIds((prev) => prev.filter((item) => item !== id));
      }
    },
    [client],
  );

  const accept = useCallback((id: string, start: boolean) => run(id, "suggestion_accept", { id, start }), [run]);
  const dismiss = useCallback((id: string, reason: "irrelevant" | "handled" | "later") => run(id, "suggestion_dismiss", { id, reason }), [run]);
  const acceptWithToast = useCallback(
    (id: string, start: boolean) => {
      void accept(id, start).then((why) => why && toast.error(why));
    },
    [accept],
  );
  const dismissWithToast = useCallback(
    (id: string, reason: "irrelevant" | "handled" | "later") => {
      void dismiss(id, reason).then((why) => why && toast.error(why));
    },
    [dismiss],
  );
  const isBusy = useCallback((id: string) => busyIds.includes(id), [busyIds]);

  return { accept, dismiss, acceptWithToast, dismissWithToast, isBusy };
}

/** What a person does to a task from a row, a card or a header; a refusal shows as a toast (there is no place beside it). */
export function useTaskActions(client: GookoClient) {
  const t = useT();
  const said = (reason: unknown) => {
    toast.error(reason instanceof Error ? reason.message : String(reason));
    return false;
  };
  const ask = (method: "task_done" | "task_reopen" | "task_park" | "task_unpark" | "task_archive" | "task_hand", params: Record<string, unknown>) =>
    client.request(method, params).then(() => true, said);
  return {
    /** Off the open list; nothing is put away, so it can be brought back for the next few seconds. */
    done: async (task: TaskInfo) => {
      if (finishBlocked(client, task)) return said(new Error(t("tasks.stopFirst")));
      if (!(await ask("task_done", { id: task.id }))) return false;
      toast(t("tasks.doneToast"), { action: { label: t("queue.undo"), onClick: () => void ask("task_reopen", { id: task.id }) } });
      return true;
    },
    reopen: (task: TaskInfo) => ask("task_reopen", { id: task.id }),
    /** Set aside until a time, or with none until the person looks again; `note` says why. */
    park: async (task: TaskInfo, until?: number, note?: string) => {
      if (!(await ask("task_park", { id: task.id, ...(until ? { until } : {}), ...(note ? { note } : {}) }))) return false;
      toast(t("tasks.parkedToast"), { action: { label: t("queue.undo"), onClick: () => void ask("task_unpark", { id: task.id }) } });
      return true;
    },
    unpark: (task: TaskInfo) => ask("task_unpark", { id: task.id }),
    hand: (task: TaskInfo, to: "assistant" | "person") => ask("task_hand", { id: task.id, to }),
    /** Dropped: off the list, its session archived at once (asked first); without a session, with a way back for a few seconds. */
    remove: async (task: TaskInfo) => {
      if (finishBlocked(client, task)) return void said(new Error(t("tasks.stopFirst")));
      const session = liveSessionOf(client, task);
      if (session) return removeAsk.open(task, session.id);
      if (!(await ask("task_archive", { id: task.id }))) return;
      toast(t("tasks.removed"), { action: { label: t("queue.undo"), onClick: () => void ask("task_archive", { id: task.id, restore: true }) } });
    },
  };
}
