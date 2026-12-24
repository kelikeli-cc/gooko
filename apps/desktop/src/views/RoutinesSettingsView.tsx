// Settings -> Routines: a timeline and a row per routine, a detail dialog per routine with
// its runs (each opens read-only), and the editor. Runs live on the server; this page asks again while one is running.
import * as stylex from "@stylexjs/stylex";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { AlertDialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { Switch } from "@/components/ui/Switch";
import { toast } from "@/components/ui/Toaster";
import { IconChevronDownMedium, IconClock, IconPlusLarge } from "@/icons/central";
import type { AssistantInfo, GookoClient, ProjectInfo, ScheduleInfo, ScheduleRunInfo } from "../client.ts";
import { useGookoIdentity } from "../components/GookoIdentity.tsx";
import { Icon } from "../icon.tsx";
import type { ModelChoices } from "../models.ts";
import { RoutineDetail, runOutcome } from "./routines/RoutineDetail.tsx";
import { RoutineEditor } from "./routines/RoutineEditor.tsx";
import { RoutineSecretWarning } from "./routines/RoutineSecretWarning.tsx";
import { routineStyles as styles } from "./routines/routines.styles.ts";
import { ScheduleList, ScheduleRow } from "./routines/ScheduleRow.tsx";
import { ScheduleTimeline } from "./routines/ScheduleTimeline.tsx";
import type { RunEntry, ScheduleItem } from "./routines/schedule.ts";
import { useRoutineText } from "./routines/useRoutineText.ts";
import { RoutinesSkeleton } from "./settings/PageSkeletons.tsx";
import { errorText, settingsKeys } from "./settings/queries.ts";
import { SettingsPageHeader } from "./settings/SettingsHeader.tsx";
import { settingsStyles } from "./settings/settings.styles.ts";
import type { SettingsSnapshotController } from "./settings/useSettingsSnapshot.ts";

const HOUR = 3_600_000;

export function RoutinesSettingsView({
  client,
  controller,
  projects,
  assistants,
  models,
  onOpenRun,
}: {
  client: GookoClient;
  controller: SettingsSnapshotController;
  projects: readonly ProjectInfo[];
  assistants: readonly AssistantInfo[];
  models: ModelChoices;
  onOpenRun: (conversationId: string) => void;
}) {
  const { t, cadence } = useRoutineText();
  const own = useGookoIdentity();
  const queryClient = useQueryClient();
  const [startingIds, setStartingIds] = useState<ReadonlySet<string>>(() => new Set());
  const schedulesQuery = useQuery({
    queryKey: settingsKeys.routines,
    queryFn: async () => (await client.request<{ schedules: ScheduleInfo[] }>("list_schedules")).schedules,
    // While a run is going, so its status, the timeline and the open run list follow it.
    refetchInterval: ({ state }) => (startingIds.size > 0 || state.data?.some((s) => s.lastStatus === "running") ? 2500 : false),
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
  const [editor, setEditor] = useState<{ editing?: ScheduleInfo } | null>(null);
  const [deleting, setDeleting] = useState<ScheduleInfo | undefined>();
  const [endedOpen, setEndedOpen] = useState(false);
  // Everything of this person's on hold: nothing runs on its own, so no next times and no timeline of them.
  const [pausing, setPausing] = useState<boolean>();
  const allPaused = pausing ?? controller.snapshot?.routinesPaused === true;
  const pauseAll = async (next: boolean) => {
    setPausing(next);
    try {
      await controller.enqueuePatch(() => controller.patchServer({ routinesPaused: next }));
    } finally {
      setPausing(undefined);
    }
  };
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
      (schedules ?? []).map((raw) => {
        const running = raw.lastStatus === "running" || startingIds.has(raw.id);
        const last: RunEntry | undefined =
          raw.lastRunAt && raw.lastStatus
            ? { key: "last", at: raw.lastRunAt, outcome: running ? "running" : runOutcome(raw.lastStatus), summary: raw.lastSummary ?? "" }
            : undefined;
        const ui: ScheduleItem = {
          id: raw.id,
          name: raw.name,
          owner: [assistantName(raw.assistant), projectTitle(raw.project)].filter(Boolean).join(" · ") || undefined,
          cadence: cadence(raw),
          runs: [...(last ? [last.at] : []), ...(raw.enabled ? (raw.upcoming ?? []) : [])],
          paused: !raw.enabled,
          running,
          builtin: Boolean(raw.builtin),
          last,
        };
        return { raw, ui, running };
      }),
    [schedules, startingIds, cadence, assistantName, projectTitle],
  );
  // The timeline only when there is something on it: a routine that runs on its own, or a run in its window.
  const showTimeline = !allPaused && items.some(({ raw }) => (raw.enabled && raw.upcoming?.length) || (raw.lastRunAt && now - raw.lastRunAt < 6 * HOUR));
  const selected = items.find((item) => item.raw.id === selectedId);
  // A one-time routine whose time has passed will not run again, nor a follow-up that told its person or reached its
  // last day: folded away below the others so they do not pile up.
  const isEnded = ({ raw, running }: (typeof items)[number]) =>
    !raw.enabled &&
    !running &&
    ((raw.kind === "once" && (!raw.runAt || raw.runAt <= now)) ||
      (raw.kind === "watch" && (raw.lastStatus === "notified" || (raw.untilAt !== undefined && raw.untilAt <= now))));
  const active = items.filter((item) => !isEnded(item));
  const ended = items.filter(isEnded);
  const row = ({ raw, ui }: (typeof items)[number], canPause: boolean) => (
    <ScheduleRow
      key={raw.id}
      schedule={ui}
      next={raw.enabled && !allPaused ? (raw.nextRunAt ?? undefined) : undefined}
      now={now}
      selected={selectedId === raw.id}
      onOpen={() => setSelectedId(raw.id)}
      onPause={canPause && raw.kind !== "manual" ? (paused) => void toggle(raw, !paused) : undefined}
    />
  );

  return (
    <>
      <SettingsPageHeader
        title={t("routines.title")}
        action={
          items.length > 0 ? (
            <Button size="sm" variant="primary" icon={<Icon icon={IconPlusLarge} size={14} />} onClick={() => setEditor({})}>
              {t("routines.add")}
            </Button>
          ) : undefined
        }
      />

      {loading && !schedules ? (
        <RoutinesSkeleton label={t("chat.loading")} />
      ) : error && !schedules ? (
        <section {...stylex.props(settingsStyles.card)}>
          <div {...stylex.props(settingsStyles.row)}>
            <span {...stylex.props(settingsStyles.label)}>
              <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.loadFailed")}</b>
              <small {...stylex.props(settingsStyles.labelDesc, settingsStyles.errorText)}>{error}</small>
            </span>
            <Button size="sm" variant="secondary" onClick={() => void refetch()}>
              {t("settings.retry")}
            </Button>
          </div>
        </section>
      ) : items.length === 0 ? (
        <EmptyState
          icon={IconClock}
          title={t("routines.empty")}
          text={t("routines.emptyHint", { name: own.name })}
          xstyle={settingsStyles.empty}
          action={
            <Button size="sm" variant="secondary" icon={<Icon icon={IconPlusLarge} size={14} />} onClick={() => setEditor({})}>
              {t("routines.add")}
            </Button>
          }
        />
      ) : (
        <div {...stylex.props(styles.proStack)}>
          <section {...stylex.props(settingsStyles.card)} aria-label={t("routines.pauseAll")}>
            <div {...stylex.props(settingsStyles.row)}>
              <span {...stylex.props(settingsStyles.label)}>
                <b {...stylex.props(settingsStyles.labelTitle)}>{t("routines.pauseAll")}</b>
                <small {...stylex.props(settingsStyles.labelDesc)}>{t("routines.pauseAllDesc")}</small>
              </span>
              <div {...stylex.props(settingsStyles.control)}>
                <Switch
                  aria-label={t("routines.pauseAll")}
                  disabled={pausing !== undefined || !controller.snapshot}
                  checked={allPaused}
                  onCheckedChange={(next) => void pauseAll(next)}
                />
              </div>
            </div>
          </section>
          {showTimeline && <ScheduleTimeline schedules={items.map((item) => item.ui)} now={now} onOpen={setSelectedId} />}
          {active.map(({ raw }) =>
            raw.missingSecrets?.length ? (
              <RoutineSecretWarning
                key={`sec-${raw.id}`}
                client={client}
                routine={raw.id}
                name={raw.name}
                secrets={raw.missingSecrets}
                onAllowed={fetchSchedules}
              />
            ) : null,
          )}
          <div>
            {active.length > 0 && <ScheduleList label={t("routines.listSection")}>{active.map((item) => row(item, true))}</ScheduleList>}
            {ended.length > 0 && (
              <div {...stylex.props(active.length > 0 && styles.endedWrap)}>
                <button type="button" {...stylex.props(styles.endedToggle)} aria-expanded={endedOpen} onClick={() => setEndedOpen((open) => !open)}>
                  <span>{t("routines.ended")}</span>
                  <span {...stylex.props(styles.endedCount)}>{ended.length}</span>
                  <Icon icon={IconChevronDownMedium} size={14} className={stylex.props(styles.foldChevron, endedOpen && styles.foldChevronOpen).className} />
                </button>
                {endedOpen && <ScheduleList label={t("routines.ended")}>{ended.map((item) => row(item, false))}</ScheduleList>}
              </div>
            )}
          </div>
        </div>
      )}

      {selected && (
        <RoutineDetail
          client={client}
          item={selected.ui}
          schedule={selected.raw}
          runs={runsQuery.data}
          runsLoading={runsQuery.isLoading}
          running={selected.running}
          targetName={assistantName(selected.raw.assistant) ?? own.name}
          onRunNow={() => void runNow(selected.raw)}
          onToggle={(enabled) => void toggle(selected.raw, enabled)}
          onEdit={() => {
            setSelectedId(null);
            setEditor({ editing: selected.raw });
          }}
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
}
