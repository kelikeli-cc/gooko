// Settings -> Routines: a row per routine, the next to run first, of everyone or of one assistant. The menu puts them all
// on hold, and a line over the list then says so.
import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { FoldChevron } from "@/components/ui/Fold";
import { IconButton } from "@/components/ui/IconButton";
import { DropdownMenu } from "@/components/ui/Menu";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconClock, IconDotGrid1x3Horizontal, IconPause, IconPlusLarge } from "@/icons/central";
import type { ScheduleHistoryRun } from "../../../../src/protocol.ts";
import type { AssistantInfo, GookoClient, ProjectInfo } from "../client.ts";
import { useGookoIdentity } from "../components/GookoIdentity.tsx";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import type { ModelChoices } from "../models.ts";
import { RoutineSecretWarning } from "./routines/RoutineSecretWarning.tsx";
import { RunDaysCard } from "./routines/RunDaysCard.tsx";
import { routineStyles as styles } from "./routines/routines.styles.ts";
import { lastDays, runDays } from "./routines/runDays.ts";
import { ScheduleList } from "./routines/ScheduleRow.tsx";
import { useRoutineList } from "./routines/useRoutineList.tsx";
import { RoutinesSkeleton } from "./settings/PageSkeletons.tsx";
import { settingsKeys } from "./settings/queries.ts";
import { SettingsPageHeader } from "./settings/SettingsHeader.tsx";
import { settingsStyles } from "./settings/settings.styles.ts";
import type { SettingsSnapshotController } from "./settings/useSettingsSnapshot.ts";

const ALL = "all";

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
  const t = useT();
  const own = useGookoIdentity();
  const [picked, setPicked] = useState(ALL);
  // Everything of this person's on hold: nothing runs on its own, so no next times.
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
  const { items, owners, loading, error, refetch, fetchSchedules, setSelectedId, setEditor, row, dialogs, now, ...list } = useRoutineList({
    client,
    projects,
    assistants,
    models,
    allPaused,
    onOpenRun,
  });
  // Asked for again with each run that ends (it goes by the runs' key). A server without it: no chart.
  const history = useQuery({
    queryKey: [...settingsKeys.routineRuns, "history"],
    queryFn: async () => (await client.request<{ runs: ScheduleHistoryRun[] }>("schedule_history", { since: lastDays(Date.now())[0] })).runs,
    retry: false,
  });
  // The last one of an assistant may go while only its own are shown.
  const owner = owners.length > 1 && owners.some(({ id }) => id === picked) ? picked : ALL;
  const mixed = owners.length > 1 && owner === ALL;
  const [active, paused, ended] = [list.active, list.paused, list.ended].map((part) =>
    part.filter(({ raw }) => owner === ALL || (raw.assistant ?? "") === owner),
  ) as [typeof list.active, typeof list.active, typeof list.active];
  const shown = new Map([...active, ...paused, ...ended].map(({ raw }) => [raw.id, raw.name]));
  const runs = history.data?.filter(({ schedule }) => shown.has(schedule)) ?? [];

  return (
    <>
      <SettingsPageHeader
        title={t("routines.title")}
        action={
          items.length > 0 ? (
            <>
              {!allPaused && controller.snapshot && (
                <DropdownMenu
                  align="end"
                  aria-label={t("routines.more")}
                  items={[{ label: t("routines.pauseAll"), icon: IconPause, onSelect: () => void pauseAll(true) }]}
                  trigger={({ triggerProps }) => (
                    <Tooltip content={t("routines.more")}>
                      <IconButton icon={IconDotGrid1x3Horizontal} label={t("routines.more")} title="" {...triggerProps} />
                    </Tooltip>
                  )}
                />
              )}
              <Button size="sm" variant="primary" icon={<Icon icon={IconPlusLarge} />} onClick={() => setEditor(owner === ALL ? {} : { assistant: owner })}>
                {t("routines.add")}
              </Button>
            </>
          ) : undefined
        }
      />

      {loading || history.isPending ? (
        <RoutinesSkeleton label={t("chat.loading")} />
      ) : error ? (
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
            <Button size="sm" variant="secondary" icon={<Icon icon={IconPlusLarge} />} onClick={() => setEditor({})}>
              {t("routines.add")}
            </Button>
          }
        />
      ) : (
        <div {...stylex.props(styles.proStack)}>
          {allPaused && (
            <section {...stylex.props(settingsStyles.card)} aria-label={t("routines.allPausedTitle")}>
              <div {...stylex.props(settingsStyles.row)}>
                <span {...stylex.props(settingsStyles.label)}>
                  <b {...stylex.props(settingsStyles.labelTitle)}>{t("routines.allPausedTitle")}</b>
                  <small {...stylex.props(settingsStyles.labelDesc)}>{t("routines.pauseAllDesc")}</small>
                </span>
                <Button size="sm" variant="secondary" loading={pausing !== undefined} disabled={!controller.snapshot} onClick={() => void pauseAll(false)}>
                  {t("routines.resume")}
                </Button>
              </div>
            </section>
          )}
          {owners.length > 1 && (
            <SegmentedControl
              size="sm"
              xstyle={styles.owners}
              aria-label={t("routines.assistant")}
              value={owner}
              onChange={setPicked}
              options={[{ value: ALL, label: t("routines.filterAll") }, ...owners.map(({ id, name }) => ({ value: id, label: name }))]}
            />
          )}
          {runs.length > 0 && <RunDaysCard days={runDays(runs, now)} nameOf={(id) => shown.get(id) ?? id} onOpen={setSelectedId} />}
          {[...active, ...paused].map(({ raw }) =>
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
          {active.length > 0 && (
            <Card flush>
              <ScheduleList label={t("routines.listSection")}>{active.map((item) => row(item, true, mixed))}</ScheduleList>
            </Card>
          )}
          {paused.length > 0 && (
            <Folded title={t("routines.pausedSection")} count={paused.length} startsOpen>
              {paused.map((item) => row(item, true, mixed))}
            </Folded>
          )}
          {ended.length > 0 && (
            <Folded title={t("routines.ended")} count={ended.length}>
              {ended.map((item) => row(item, false, mixed))}
            </Folded>
          )}
        </div>
      )}

      {dialogs}
    </>
  );
}

/** A part of the list under a title that folds it away. */
function Folded({ title, count, startsOpen = false, children }: { title: string; count: number; startsOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(startsOpen);
  return (
    <div>
      <button type="button" {...stylex.props(styles.endedToggle)} aria-expanded={open} onClick={() => setOpen((was) => !was)}>
        <span>{title}</span>
        <span {...stylex.props(styles.endedCount)}>{count}</span>
        <FoldChevron open={open} />
      </button>
      {open && (
        <Card flush>
          <ScheduleList label={title}>{children}</ScheduleList>
        </Card>
      )}
    </div>
  );
}
