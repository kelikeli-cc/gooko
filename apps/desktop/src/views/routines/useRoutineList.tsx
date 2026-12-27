// A person's routines as a list shows them (Settings, an assistant's panel): asked for again while one is running,
// with the switch and the row of each, and the dialogs a row or "New routine" opens.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { AlertDialog } from "@/components/ui/Dialog";
import type { ContextMenuItem } from "@/components/ui/Menu";
import { toast } from "@/components/ui/Toaster";
import { IconClock, IconPause, IconPencil, IconPlay, IconTrashCan } from "@/icons/central";
import type { AssistantInfo, GookoClient, ProjectInfo, ScheduleInfo, ScheduleRunInfo } from "../../client.ts";
import { useGookoIdentity } from "../../components/GookoIdentity.tsx";
import type { ModelChoices } from "../../models.ts";
import { errorText, settingsKeys } from "../settings/queries.ts";
import { RoutineDetail, runOutcome } from "./RoutineDetail.tsx";
import { RoutineEditor } from "./RoutineEditor.tsx";
import { ScheduleRow } from "./ScheduleRow.tsx";
import type { RunEntry, ScheduleItem } from "./schedule.ts";
import { useRoutineText } from "./useRoutineText.ts";

export interface RoutineItem {
  readonly raw: ScheduleInfo;
  readonly ui: ScheduleItem;
  readonly running: boolean;
}

export function useRoutineList({
  client,
  projects,
  assistants,
  models,
  allPaused,
  onOpenRun,
  of,
}: {
  client: GookoClient;
  projects: readonly ProjectInfo[];
  assistants: readonly AssistantInfo[];
  models: ModelChoices;
  /** Everything of this person's on hold: nothing runs on its own, so no row says when it is next. */
  allPaused: boolean;
  onOpenRun: (conversationId: string) => void;
  /** Only this assistant's; empty: the person's own Gooko's. */
  of?: string;
}) {
  const { t, cadence } = useRoutineText();
  const own = useGookoIdentity();
  const queryClient = useQueryClient();
  const [startingIds, setStartingIds] = useState<ReadonlySet<string>>(() => new Set());
  const schedulesQuery = useQuery({
    queryKey: settingsKeys.routines,
    queryFn: async () => (await client.request<{ schedules: ScheduleInfo[] }>("list_schedules")).schedules,
    // While a run is going, so its status and the open run list follow it.
    refetchInterval: ({ state }) =>
      startingIds.size > 0 || state.data?.some((s) => s.lastStatus === "running" && (of === undefined || (s.assistant ?? "") === of)) ? 2500 : false,
  });
  const schedules = schedulesQuery.data;
  const loading = schedulesQuery.isFetching;
  const error = schedulesQuery.isError ? errorText(schedulesQuery.error) : "";
  const [now, setNow] = useState(() => Date.now());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const runsQuery = useQuery({
    queryKey: [...settingsKeys.routineRuns, selectedId],
    queryFn: async () => (await client.request<{ runs: ScheduleRunInfo[] }>("schedule_runs", { id: selectedId, limit: 30 })).runs,
    enabled: selectedId !== null,
  });
  const [editor, setEditor] = useState<{ editing?: ScheduleInfo; assistant?: string } | null>(null);
  const [deleting, setDeleting] = useState<ScheduleInfo | undefined>();
  const toggling = useRef(new Set<string>());

  const { refetch, dataUpdatedAt } = schedulesQuery;
  const fetchSchedules = useCallback(async () => (await refetch({ throwOnError: true })).data ?? [], [refetch]);
  // With each new list: "Next in …" counts from it, a run started here is over once it no longer says so, and the open
  // run list is asked for after it (at the end of a run too, when nothing polls any more).
  const onSchedules = useEffectEvent(() => {
    setNow(Date.now());
    setStartingIds((prev) => (prev.size === 0 ? prev : new Set([...prev].filter((id) => schedules?.find((s) => s.id === id)?.lastStatus === "running"))));
    void queryClient.invalidateQueries({ queryKey: settingsKeys.routineRuns });
  });
  useEffect(() => {
    if (dataUpdatedAt) onSchedules();
  }, [dataUpdatedAt]);
  // A switch moved here wins over a list still on its way.
  const setSchedules = (update: (prev: ScheduleInfo[] | undefined) => ScheduleInfo[] | undefined) => {
    void queryClient.cancelQueries({ queryKey: settingsKeys.routines });
    queryClient.setQueryData(settingsKeys.routines, update);
  };

  useEffect(() => {
    const timer = window.setInterval(() => document.visibilityState !== "hidden" && setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const toggle = async (item: ScheduleInfo, enabled: boolean) => {
    if (toggling.current.has(item.id)) return;
    toggling.current.add(item.id);
    // The switch moves at once; a failure puts the host's state back.
    setSchedules((prev) => prev?.map((s) => (s.id === item.id ? { ...s, enabled } : s)));
    try {
      await client.request("set_schedule_enabled", { id: item.id, enabled });
    } catch (reason) {
      setSchedules((prev) => prev?.map((s) => (s.id === item.id ? { ...s, enabled: !enabled } : s)));
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      // Its upcoming runs (and the truth, either way) come from the host.
      await fetchSchedules().catch(() => undefined);
      toggling.current.delete(item.id);
    }
  };

  const runNow = async (item: ScheduleInfo) => {
    setStartingIds((prev) => new Set(prev).add(item.id));
    try {
      await client.request("run_schedule", { id: item.id });
      await fetchSchedules();
    } catch (reason) {
      setStartingIds((prev) => new Set([...prev].filter((id) => id !== item.id)));
      toast.error(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const confirmDelete = async () => {
    const target = deleting;
    if (!target) return;
    await client.request("delete_schedule", { id: target.id });
    setDeleting(undefined);
    setSelectedId((current) => (current === target.id ? null : current));
    await fetchSchedules();
  };

  const assistantName = useCallback((id?: string) => (id ? (assistants.find((a) => a.id === id)?.name ?? id) : undefined), [assistants]);
  const projectTitle = useCallback((id?: string) => (id ? (projects.find((p) => p.id === id)?.title ?? id) : undefined), [projects]);

  const items = useMemo(
    () =>
      (schedules ?? [])
        .filter((raw) => of === undefined || (raw.assistant ?? "") === of)
        .map((raw) => {
          const running = raw.lastStatus === "running" || startingIds.has(raw.id);
          const last: RunEntry | undefined =
            raw.lastRunAt && raw.lastStatus
              ? { key: "last", at: raw.lastRunAt, outcome: running ? "running" : runOutcome(raw.lastStatus), summary: raw.lastSummary ?? "" }
              : undefined;
          const ui: ScheduleItem = {
            id: raw.id,
            name: raw.name,
            owner: of === undefined ? assistantName(raw.assistant) : undefined,
            project: projectTitle(raw.project),
            cadence: cadence(raw),
            paused: !raw.enabled,
            running,
            last,
          };
          return { raw, ui, running };
        }),
    [schedules, of, startingIds, cadence, assistantName, projectTitle],
  );
  // What runs next comes first. A routine switched here keeps its place while the list is open.
  const wasOn = useRef(new Map<string, boolean>()).current;
  for (const { raw } of items) if (!wasOn.has(raw.id)) wasOn.set(raw.id, raw.enabled);
  const place = (raw: ScheduleInfo) => raw.upcoming?.[0] ?? raw.nextRunAt ?? Number.MAX_SAFE_INTEGER;
  const selected = items.find((item) => item.raw.id === selectedId);
  // Those that will not run again are folded away below the others, so they do not pile up.
  const isEnded = ({ raw, running }: RoutineItem) => raw.ended === true && !running;
  const lasting = items.filter((item) => !isEnded(item)).sort((a, b) => place(a.raw) - place(b.raw));
  const active = lasting.filter(({ raw }) => wasOn.get(raw.id));
  const paused = lasting.filter(({ raw }) => !wasOn.get(raw.id));
  const ended = items.filter(isEnded);
  // Whose they are, the person's own Gooko ("") first; one that is gone goes by its id.
  const used = new Set(items.map(({ raw }) => raw.assistant ?? ""));
  const owners = ["", ...assistants.map((a) => a.id), ...used]
    .filter((id, i, all) => used.has(id) && all.indexOf(id) === i)
    .map((id) => ({ id, name: assistantName(id) ?? own.name }));
  const edit = (raw: ScheduleInfo) => {
    setSelectedId(null);
    setEditor({ editing: raw });
  };
  const menu = ({ raw, running }: RoutineItem, canPause: boolean): ContextMenuItem[] => [
    { label: running ? t("routines.runningNow") : t("routines.runNow"), icon: IconPlay, disabled: running, onSelect: () => void runNow(raw) },
    { label: t("routines.edit"), icon: IconPencil, onSelect: () => edit(raw) },
    ...(canPause && raw.kind !== "manual"
      ? [
          {
            label: raw.enabled ? t("routines.pause") : t("routines.resume"),
            icon: raw.enabled ? IconPause : IconClock,
            onSelect: () => void toggle(raw, !raw.enabled),
          },
        ]
      : []),
    { label: t("routines.delete"), icon: IconTrashCan, danger: true, divider: true, onSelect: () => setDeleting(raw) },
  ];
  /** `whose`: with the name of the assistant it belongs to, where the list mixes them. */
  const row = (item: RoutineItem, canPause: boolean, whose = false) => {
    const { raw, ui } = item;
    return (
      <ScheduleRow
        key={raw.id}
        schedule={ui}
        whose={whose ? (assistantName(raw.assistant) ?? own.name) : undefined}
        next={raw.enabled && !allPaused ? (raw.nextRunAt ?? undefined) : undefined}
        now={now}
        selected={selectedId === raw.id}
        menu={menu(item, canPause)}
        onOpen={() => setSelectedId(raw.id)}
        onPause={canPause && raw.kind !== "manual" ? (paused) => void toggle(raw, !paused) : undefined}
      />
    );
  };
  const dialogs: ReactNode = (
    <>
      {selected && (
        <RoutineDetail
          client={client}
          item={selected.ui}
          schedule={selected.raw}
          runs={runsQuery.data}
          runsLoading={runsQuery.isLoading}
          runsError={runsQuery.isError ? errorText(runsQuery.error) : ""}
          allPaused={allPaused}
          running={selected.running}
          targetName={assistantName(selected.raw.assistant) ?? own.name}
          onRunNow={() => void runNow(selected.raw)}
          onToggle={(enabled) => void toggle(selected.raw, enabled)}
          onEdit={() => edit(selected.raw)}
          onDelete={() => setDeleting(selected.raw)}
          onOpenRun={onOpenRun}
          onChanged={fetchSchedules}
          onClose={() => setSelectedId(null)}
        />
      )}

      {editor && (
        <RoutineEditor
          client={client}
          editing={editor.editing}
          assistant={editor.assistant}
          projects={projects}
          assistants={assistants}
          models={models}
          onClose={() => setEditor(null)}
          onSaved={fetchSchedules}
        />
      )}

      <AlertDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && setDeleting(undefined)}
        title={t("routines.deleteTitle", { name: deleting?.name ?? "" })}
        description={t("routines.deleteBody")}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("routines.delete")}
        danger
        onConfirm={confirmDelete}
      />
    </>
  );

  return {
    items,
    active,
    paused,
    ended,
    owners,
    now,
    loading: loading && !schedules,
    error: schedules ? "" : error,
    refetch,
    fetchSchedules,
    setSelectedId,
    setEditor,
    row,
    dialogs,
  };
}
