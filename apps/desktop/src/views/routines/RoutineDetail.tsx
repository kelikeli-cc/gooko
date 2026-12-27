// One routine: what it is and when it runs next (also while paused) stay at the top; under it, one at a time, its past
// runs, each opening as a read-only conversation, and what it is told to do. The dialog keeps its height whatever is in it.
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useMemo, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardRow } from "@/components/ui/Card";
import { Dialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconButton } from "@/components/ui/IconButton";
import { DropdownMenu } from "@/components/ui/Menu";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconDotGrid1x3Horizontal, IconPencil, IconPlay, IconTrashCan } from "@/icons/central";
import { colors, fontSize, lineHeight } from "@/theme/tokens.stylex";
import type { GookoClient, ScheduleInfo, ScheduleRunInfo, ScheduleRunStatus } from "../../client.ts";
import { Markdown } from "../../components/Markdown.tsx";
import { language } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { formatTurnDuration } from "../../turnFolding.ts";
import { RoutineSecretWarning } from "./RoutineSecretWarning.tsx";
import { routineStyles } from "./routines.styles.ts";
import { markOf, markTone, outcomeTone, type RunEntry, type RunOutcome, type ScheduleItem } from "./schedule.ts";
import { useRoutineText } from "./useRoutineText.ts";

export const runOutcome = (status: ScheduleRunStatus): RunOutcome =>
  status === "running"
    ? "running"
    : status === "notified"
      ? "needs"
      : status === "blocked"
        ? "blocked"
        : status === "error"
          ? "failed"
          : status === "skipped"
            ? "skipped"
            : "done";

function duration(run: ScheduleRunInfo): string | undefined {
  if (!run.finishedAt) return undefined;
  return formatTurnDuration(Math.max(0, run.finishedAt - run.startedAt), language());
}

export function RoutineDetail({
  client,
  item,
  schedule,
  runs,
  runsLoading,
  runsError,
  allPaused,
  running,
  targetName,
  onRunNow,
  onToggle,
  onEdit,
  onDelete,
  onOpenRun,
  onChanged,
  onClose,
}: {
  client: GookoClient;
  item: ScheduleItem;
  schedule: ScheduleInfo;
  runs?: readonly ScheduleRunInfo[];
  runsLoading: boolean;
  /** Why its runs could not be read; empty when they were. */
  runsError: string;
  /** Every routine is paused, whatever this one says. */
  allPaused: boolean;
  running: boolean;
  targetName: string;
  onRunNow: () => void;
  onToggle: (enabled: boolean) => void;
  onEdit: () => void;
  onDelete: () => void;
  onOpenRun: (conversationId: string) => void;
  onChanged: () => unknown;
  onClose: () => void;
}) {
  const { t, when, rel, outcome } = useRoutineText();
  const now = Date.now();
  const scriptOnly = !schedule.prompt && Boolean(schedule.precheckScript);
  // A run with no conversation (only a script ran): its stored result, read on demand.
  const [result, setResult] = useState<{ at: number; text?: string } | null>(null);
  // One that never ran has nothing to show there yet.
  const [tab, setTab] = useState<"runs" | "prompt">(item.last || running ? "runs" : "prompt");
  const openResult = (run: ScheduleRunInfo) => {
    setResult({ at: run.startedAt });
    client
      .request<{ run: ScheduleRunInfo }>("schedule_run", { run: run.id })
      .then((res) => setResult((prev) => (prev?.at === run.startedAt ? { at: run.startedAt, text: res.run.result ?? res.run.summary ?? "" } : prev)))
      .catch(() => setResult((prev) => (prev?.at === run.startedAt ? { at: run.startedAt, text: run.summary ?? "" } : prev)));
  };

  // Runs newest first; a streak of skipped runs (a precheck saying "nothing new") reads as one line.
  // biome-ignore lint/correctness/useExhaustiveDependencies: openResult only reads the client and sets state
  const history = useMemo<RunEntry[]>(() => {
    const out: RunEntry[] = [];
    let skipped: { first: ScheduleRunInfo; count: number } | undefined;
    const flush = () => {
      if (!skipped) return;
      const { first, count } = skipped;
      const why = first.summary ? ` · ${first.summary}` : "";
      out.push({
        key: `skip-${first.id}`,
        at: first.startedAt,
        outcome: "skipped",
        summary: count > 1 ? `${t("routines.skippedTimes", { count })}${why}` : (first.summary ?? ""),
      });
      skipped = undefined;
    };
    for (const run of runs ?? []) {
      if (run.status === "skipped") {
        skipped = skipped ? { ...skipped, count: skipped.count + 1 } : { first: run, count: 1 };
        continue;
      }
      flush();
      const late = run.scheduledAt !== undefined && run.startedAt - run.scheduledAt > 5 * 60_000;
      const conversationId = run.conversationId;
      out.push({
        key: String(run.id),
        at: run.startedAt,
        outcome: runOutcome(run.status),
        summary: run.summary ?? "",
        duration: duration(run),
        note: run.manual ? t("routines.byHand") : late ? t("routines.catchUp") : undefined,
        onOpen: conversationId ? () => onOpenRun(conversationId) : run.status !== "running" ? () => openResult(run) : undefined,
      });
    }
    flush();
    return out;
  }, [runs, t, onOpenRun]);

  const meta = [
    schedule.delivery === "conversation"
      ? t("routines.metaConversation", { name: targetName })
      : schedule.delivery === "findings"
        ? t("routines.metaFindings")
        : t("routines.metaRecord"),
    schedule.timeSensitive && schedule.delivery !== "record" ? t("routines.timeSensitive") : undefined,
    scriptOnly ? t("routines.metaScript") : undefined,
    t("routines.metaTimeout", { minutes: schedule.timeoutMinutes }),
    schedule.secrets?.length ? t("routines.secretsCount", { count: schedule.secrets.length }) : undefined,
  ].filter((fact): fact is string => Boolean(fact));

  const nextAt = schedule.kind === "manual" ? undefined : schedule.upcoming?.[0];
  const nextRun =
    nextAt !== undefined && `${t(schedule.enabled && !allPaused ? "routines.nextLabel" : "routines.pausedNext")} ${when(nextAt, now)} · ${rel(nextAt, now)}`;

  const promptContent = (
    <div {...stylex.props(routineStyles.promptProse)}>
      <Markdown client={client} disableLinkPreview>
        {scriptOnly ? `\`\`\`bash\n${schedule.precheckScript}\n\`\`\`` : schedule.prompt}
      </Markdown>
    </div>
  );

  return (
    <>
      {result && (
        <Dialog open onOpenChange={(open) => !open && setResult(null)} title={schedule.name} size="md" closeLabel={t("common.close")}>
          {result.text === undefined ? <p>{t("chat.loading")}</p> : <Markdown client={client}>{`\`\`\`\n${result.text}\n\`\`\``}</Markdown>}
        </Dialog>
      )}
      <Dialog open onOpenChange={(open) => !open && onClose()} title={schedule.name} width={560} flush closeLabel={t("common.close")}>
        <div {...stylex.props(styles.whole)}>
          <div {...stylex.props(styles.head)}>
            {schedule.missingSecrets?.length ? (
              <RoutineSecretWarning client={client} routine={schedule.id} secrets={schedule.missingSecrets} spaced onAllowed={onChanged} />
            ) : null}
            <span dir="auto" {...stylex.props(styles.sub)}>
              <span aria-hidden="true" {...stylex.props(styles.mark, markTone[markOf(item)])} />
              <Facts of={[item.cadence, item.owner, item.project, nextRun]} />
            </span>
            {schedule.description && (
              <span dir="auto" title={schedule.description} {...stylex.props(styles.desc)}>
                {schedule.description}
              </span>
            )}
            <div {...stylex.props(routineStyles.detailActions, styles.actions)}>
              <Button
                size="sm"
                variant="primary"
                icon={<Icon icon={IconPlay} />}
                loading={running}
                onClick={() => {
                  setTab("runs");
                  onRunNow();
                }}
              >
                {running ? t("routines.runningNow") : t("routines.runNow")}
              </Button>
              <Button size="sm" variant="secondary" icon={<Icon icon={IconPencil} />} onClick={onEdit}>
                {t("routines.edit")}
              </Button>
              <div {...stylex.props(routineStyles.detailEnd)}>
                {schedule.kind !== "manual" && (
                  <Switch size="sm" placement="end" label={t("routines.enabled")} checked={schedule.enabled} onCheckedChange={(next) => onToggle(next)} />
                )}
                <DropdownMenu
                  align="end"
                  aria-label={t("routines.more")}
                  items={[{ label: t("routines.delete"), icon: IconTrashCan, danger: true, onSelect: onDelete }]}
                  trigger={({ triggerProps }) => (
                    <Tooltip content={t("routines.more")}>
                      <IconButton icon={IconDotGrid1x3Horizontal} label={t("routines.more")} title="" {...triggerProps} />
                    </Tooltip>
                  )}
                />
              </div>
            </div>
          </div>
          <SegmentedControl<"runs" | "prompt">
            variant="underline"
            kind="tabs"
            aria-label={schedule.name}
            value={tab}
            onChange={setTab}
            options={[
              { value: "runs", label: t("routines.lastRuns") },
              { value: "prompt", label: scriptOnly ? t("routines.script") : t("routines.whatItDoes") },
            ]}
            xstyle={styles.tabs}
          />
          <ScrollArea key={tab} fade xstyle={styles.scroll}>
            <div {...stylex.props(styles.inner)}>
              {tab === "prompt" ? (
                <>
                  <p {...stylex.props(styles.meta)}>
                    <Facts of={meta} />
                  </p>
                  {scriptOnly ? (
                    promptContent
                  ) : (
                    <Card quiet dir="auto" xstyle={styles.prompt}>
                      {promptContent}
                    </Card>
                  )}
                </>
              ) : history.length > 0 ? (
                <Card as="ul" flush>
                  {history.map((run) => (
                    <CardRow as="li" flush key={run.key}>
                      <RunLine run={run} label={outcome(run.outcome)}>
                        <span dir="auto" {...stylex.props(styles.summary)}>
                          {run.summary || outcome(run.outcome)}
                        </span>
                        <span {...stylex.props(styles.faint)}>
                          <Facts of={[when(run.at, now), run.duration, run.note]} />
                        </span>
                      </RunLine>
                    </CardRow>
                  ))}
                </Card>
              ) : runsLoading ? (
                <Loading label={t("chat.loading")} xstyle={styles.loading}>
                  <Skeleton width="80%" line />
                  <Skeleton width="65%" line />
                  <Skeleton width="72%" line />
                </Loading>
              ) : runsError ? (
                <EmptyState bare title={runsError} xstyle={styles.empty} />
              ) : (
                <EmptyState bare title={t("routines.historyEmpty")} xstyle={styles.empty} />
              )}
            </div>
          </ScrollArea>
        </div>
      </Dialog>
    </>
  );
}

/** Facts on one line, set apart by space; the line breaks between them. */
function Facts({ of }: { of: readonly (string | false | undefined)[] }) {
  return <span {...stylex.props(styles.facts)}>{of.map((fact) => fact && <span key={fact}>{fact}</span>)}</span>;
}

function RunLine({ run, label, children }: { run: RunEntry; label: string; children: ReactNode }) {
  const { t } = useRoutineText();
  const inner = (
    <>
      <span {...stylex.props(styles.runText)}>{children}</span>
      <Badge tone={outcomeTone[run.outcome]} dot={run.outcome === "running"} live={run.outcome === "running"}>
        {label}
      </Badge>
    </>
  );
  return (
    <CardRow title={run.onOpen && t("routines.openRun")} onClick={run.onOpen}>
      {inner}
    </CardRow>
  );
}

const styles = stylex.create({
  // Always as high, or lower in a low window: neither the runs, which arrive a moment later, nor a long text move it.
  whole: { display: "flex", flexDirection: "column", height: "min(560px, calc(100vh - 150px))", minHeight: 0 },
  head: { display: "flex", flexShrink: 0, flexDirection: "column", gap: 4, paddingInline: 20 },
  sub: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
    color: colors.muted,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontVariantNumeric: "tabular-nums",
  },
  facts: { display: "flex", flexWrap: "wrap", columnGap: 12, minWidth: 0 },
  mark: { flex: "none", width: 8, height: 8, borderRadius: 2 },
  desc: {
    display: "-webkit-box",
    overflow: "hidden",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    color: colors.text,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
  },
  actions: { marginTop: 12 },
  tabs: { flexShrink: 0, marginTop: 12, paddingInline: 20 },
  scroll: { flex: 1, minHeight: 0 },
  inner: { paddingTop: 16, paddingBottom: 20, paddingInline: 20 },
  meta: { margin: 0, marginBottom: 12, color: colors.muted, fontSize: fontSize.small, lineHeight: lineHeight.small },
  prompt: { padding: 12 },
  loading: { display: "flex", flexDirection: "column", gap: 12 },
  // Past the scale: the only words of a tab stand well clear of it.
  empty: { paddingBlock: 48 },
  runText: { display: "grid", flex: 1, minWidth: 0 },
  summary: { overflow: "hidden", color: colors.ink, fontSize: fontSize.body, lineHeight: lineHeight.body, textOverflow: "ellipsis", whiteSpace: "nowrap" },
  faint: { color: colors.muted, fontSize: fontSize.small, lineHeight: lineHeight.small, fontVariantNumeric: "tabular-nums" },
});
