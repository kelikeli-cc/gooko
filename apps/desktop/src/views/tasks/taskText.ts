// The words and the mark of a task wherever one shows: a row on the task page or in the sidebar, the pill in its
// conversation's header. One place, so they say the same thing.

import { useCallback, useMemo, useRef, useState } from "react";
import { toast } from "@/components/ui/Toaster";
import type { TaskInfo } from "../../../../../src/protocol.ts";
import type { AssistantInfo, GookoClient } from "../../client.ts";
import { useGookoIdentity } from "../../components/GookoIdentity.tsx";
import { useT } from "../../i18n.ts";
import { formatMessageTime } from "../../time.ts";
import { finishBlocked } from "./taskFinish.ts";
import { reasonText, reasonWord } from "./taskReasons.ts";

export type DismissReason = "irrelevant" | "handled" | "later";

/** What a task says about itself, in the interface language. `listName`: the assistant whose list it is on. */
export function useTaskText(listName: (list: string) => string) {
  const t = useT();
  const opts = { when: (at: number) => formatMessageTime(at), listName };
  /** Where it stands, in a few words (the mark in the sidebar, the pill in its conversation's header). */
  const label = (task: TaskInfo): string => reasonWord(task, t, opts);
  /** The one muted line of its row: the question, the to-do, the reply, why it is set aside. */
  const rowLine = (task: TaskInfo): string => reasonText(task, t, { ...opts, now: Date.now() });
  return { label, rowLine };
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

/** Starting and turning down what waits to be started, each once at a time; a refusal shows as a toast. */
export function useSuggestionActions(client: GookoClient, onOpenConversation?: (id: string) => void) {
  const t = useT();
  const [busyIds, setBusyIds] = useState<readonly string[]>([]);
  const inFlight = useRef<Set<string>>(new Set());

  const run = useCallback(
    async <T>(id: string, method: "suggestion_accept" | "suggestion_dismiss", params: Record<string, unknown>): Promise<T | undefined> => {
      if (inFlight.current.has(id)) return undefined;
      inFlight.current.add(id);
      setBusyIds((prev) => [...prev, id]);
      try {
        return await client.request<T>(method, params);
      } catch (reason: unknown) {
        toast.error(reason instanceof Error ? reason.message : String(reason));
        return undefined;
      } finally {
        inFlight.current.delete(id);
        setBusyIds((prev) => prev.filter((item) => item !== id));
      }
    },
    [client],
  );

  /** It becomes a task and starts; the person stays where they are, with the way to it. */
  const start = useCallback(
    async (id: string): Promise<boolean> => {
      const answer = await run<{ conversation: string }>(id, "suggestion_accept", { id });
      if (!answer) return false;
      toast(t("tasks.started"), onOpenConversation ? { action: { label: t("nav.open"), onClick: () => onOpenConversation(answer.conversation) } } : undefined);
      return true;
    },
    [run, t, onOpenConversation],
  );
  /** `reason`: for a suggestion; what the person asked to note is only taken off. */
  const dismiss = useCallback((id: string, reason?: DismissReason) => void run(id, "suggestion_dismiss", { id, ...(reason ? { reason } : {}) }), [run]);
  const isBusy = useCallback((id: string) => busyIds.includes(id), [busyIds]);

  return { start, dismiss, isBusy };
}

/** What a person does to a task from the sidebar, a row or its conversation; a refusal shows as a toast (there is no place beside it). */
export function useTaskActions(client: GookoClient) {
  const t = useT();
  return useMemo(() => {
    const said = (reason: unknown) => {
      toast.error(reason instanceof Error ? reason.message : String(reason));
      return false;
    };
    const ask = (method: "task_done" | "task_reopen" | "task_park" | "task_unpark", params: Record<string, unknown>) =>
      client.request(method, params).then(() => true, said);
    return {
      /** Off the open list; its conversation stays, and it can be brought back for the next few seconds. */
      done: async ({ id }: { readonly id: string }) => {
        if (finishBlocked(client, { id })) return said(new Error(t("tasks.stopFirst")));
        if (!(await ask("task_done", { id }))) return false;
        toast(t("tasks.doneToast"), { action: { label: t("queue.undo"), onClick: () => void ask("task_reopen", { id }) } });
        return true;
      },
      reopen: ({ id }: { readonly id: string }) => ask("task_reopen", { id }),
      /** Set aside until a time, or with none until the person looks again; `note` says why. */
      park: async ({ id }: { readonly id: string }, until?: number, note?: string) => {
        if (!(await ask("task_park", { id, ...(until ? { until } : {}), ...(note ? { note } : {}) }))) return false;
        toast(t("tasks.parkedToast"), { action: { label: t("queue.undo"), onClick: () => void ask("task_unpark", { id }) } });
        return true;
      },
      unpark: ({ id }: { readonly id: string }) => ask("task_unpark", { id }),
    };
  }, [client, t]);
}
