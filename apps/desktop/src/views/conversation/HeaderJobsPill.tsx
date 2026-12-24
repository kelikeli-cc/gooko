// Transient header pill for running background commands: appears only while one or more commands run (or while its
// popover stays open), showing live elapsed time, recent log tail, and an in-place Stop control.

import { Popover } from "@base-ui/react/popover";
import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { memo, useCallback, useEffect, useState } from "react";
import { Dot } from "@/components/ui/Dot";
import { away, floatingStyles } from "@/components/ui/floating";
import { sx } from "@/components/ui/sx";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { colors, radii, typography } from "@/theme/tokens.stylex";
import type { BackgroundJobInfo } from "../../../../../src/protocol.ts";
import type { GookoClient } from "../../client.ts";
import { CopyButton } from "../../components/CopyButton.tsx";
import { language, useT } from "../../i18n.ts";
import { formatSeconds, formatTurnDuration } from "../../turnFolding.ts";

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;
const POLL_MS = 2000;

const dotPulse = stylex.keyframes({
  "0%, 100%": { opacity: 1 },
  "50%": { opacity: 0.35 },
});

const styles = stylex.create({
  pill: {
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    height: 24,
    paddingBlock: 0,
    paddingInline: 8,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: colors.line,
      ":hover": colors.lineStrong,
    },
    backgroundColor: {
      default: colors.panel,
      ":hover": colors.hover,
    },
    color: {
      default: colors.text,
      ":hover": colors.ink,
    },
    fontSize: 12,
    fontWeight: 400,
    fontVariantNumeric: "tabular-nums",
    lineHeight: 1,
    whiteSpace: "nowrap",
    WebkitAppRegion: "no-drag",
    transitionProperty: "background-color, border-color, color",
    transitionDuration: "120ms",
    transitionTimingFunction: "ease",
  },
  pillOpen: {
    borderColor: colors.lineStrong,
    backgroundColor: colors.hover,
    color: colors.ink,
  },
  liveDot: {
    backgroundColor: colors.ink,
    animationName: { default: dotPulse, [REDUCED_MOTION]: "none" },
    animationDuration: "1.6s",
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
  },
  popup: {
    width: 348,
    maxWidth: "calc(100vw - 16px)",
    padding: 12,
    borderRadius: radii.lg,
    display: "flex",
    flexDirection: "column",
    gap: 10,
  },
  popupHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    fontSize: 12,
    fontWeight: 500,
    color: colors.muted,
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    maxHeight: "min(420px, 60vh)",
    overflowY: "auto",
  },
  item: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    padding: 10,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.line,
    backgroundColor: colors.page,
    minWidth: 0,
  },
  itemTop: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
  },
  desc: {
    flexGrow: 1,
    minWidth: 0,
    fontSize: 12.5,
    fontWeight: 500,
    color: colors.ink,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  meta: {
    flexShrink: 0,
    fontSize: 11.5,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  metaFailed: {
    color: colors.ink,
  },
  stopBtn: {
    flexShrink: 0,
    height: 24,
    paddingBlock: 0,
    paddingInline: 8,
    borderRadius: radii.xs,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: colors.line,
      ":hover": colors.lineStrong,
      ":disabled": colors.line,
    },
    backgroundColor: {
      default: colors.panel,
      ":hover": colors.hover,
      ":disabled": colors.panel,
    },
    color: {
      default: colors.text,
      ":hover": colors.ink,
      ":disabled": colors.muted,
    },
    opacity: {
      default: 1,
      ":disabled": 0.6,
    },
    fontSize: 11.5,
    fontWeight: 500,
    lineHeight: 1,
    transitionProperty: "background-color, border-color, color, opacity",
    transitionDuration: "120ms",
  },
  cmd: {
    margin: 0,
    fontFamily: typography.mono,
    fontSize: 11.5,
    lineHeight: 1.45,
    color: colors.muted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  tail: {
    margin: 0,
    paddingBlock: 6,
    paddingInline: 8,
    borderRadius: radii.xs,
    backgroundColor: colors.codeBg,
    fontFamily: typography.mono,
    fontSize: 11.5,
    lineHeight: 1.45,
    color: colors.text,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    maxHeight: 120,
    overflowY: "auto",
  },
  foot: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
  },
  logPath: {
    flexGrow: 1,
    minWidth: 0,
    fontFamily: typography.mono,
    fontSize: 11.5,
    color: colors.muted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  empty: {
    fontSize: 12,
    color: colors.muted,
    paddingBlock: 4,
  },
});

const jobsKey = (conversationId: string) => ["background-jobs", conversationId];

function JobCard({ client, conversationId, job, now }: { client: GookoClient; conversationId: string; job: BackgroundJobInfo; now: number }) {
  const t = useT();
  const queryClient = useQueryClient();
  const stop = useMutation({
    mutationFn: () => client.stopJob(conversationId, job.id),
    onSuccess: async (jobs) => {
      // A list asked for before the stop must not land after its answer.
      await queryClient.cancelQueries({ queryKey: jobsKey(conversationId) });
      queryClient.setQueryData(jobsKey(conversationId), jobs);
    },
    onError: (error) => toast.error(error.message),
  });
  const running = job.state === "running";
  const failed = !running && (job.state !== "exited" || (job.exitCode ?? 0) !== 0);
  const elapsedMs = Math.max(0, (job.endedAt ?? now) - job.startedAt);
  const lang = language();
  const elapsed = elapsedMs >= 1000 ? formatTurnDuration(elapsedMs, lang) : formatSeconds(0, lang);
  const baseStatus = running
    ? elapsed
    : job.state === "exited" && job.exitCode !== undefined
      ? `${t("chat.jobExitCode", { code: job.exitCode })} · ${elapsed}`
      : job.state === "stopped"
        ? `${t("chat.resultStopped")} · ${elapsed}`
        : `${t("chat.step.failed")} · ${elapsed}`;
  const statusLabel = job.pendingDelivery ? `${t("chat.jobPendingDelivery")} · ${baseStatus}` : baseStatus;

  return (
    <div {...stylex.props(styles.item)}>
      <div {...stylex.props(styles.itemTop)}>
        <Dot tone="idle" xstyle={running && styles.liveDot} />
        <span {...stylex.props(styles.desc)} title={job.description}>
          {job.description}
        </span>
        <span {...stylex.props(styles.meta, failed && styles.metaFailed)}>{statusLabel}</span>
        {running && (
          <button type="button" {...stylex.props(styles.stopBtn)} disabled={stop.isPending} onClick={() => stop.mutate()}>
            {t("composer.stop")}
          </button>
        )}
      </div>
      <div {...stylex.props(styles.cmd)} title={job.command}>
        {job.command}
      </div>
      {job.tail && <pre {...stylex.props(styles.tail)}>{job.tail}</pre>}
      <div {...stylex.props(styles.foot)}>
        <span {...stylex.props(styles.logPath)} title={job.logPath}>
          {job.logPath}
        </span>
        <CopyButton value={job.logPath} label={t("chat.copyLogPath")} />
      </div>
    </div>
  );
}

/** The commands and how long each has run, asked for again every 2 s while the popover shows them. */
function JobList({ client, conversationId }: { client: GookoClient; conversationId: string }) {
  const t = useT();
  const { data: jobs = [], isPending } = useQuery({
    queryKey: jobsKey(conversationId),
    queryFn: () => client.listJobs(conversationId),
    refetchInterval: POLL_MS,
    // Opened again, it starts over: a list from before would show commands that ended since as running.
    gcTime: 0,
  });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);
  if (jobs.length === 0) return <div {...stylex.props(styles.empty)}>{isPending ? t("chat.loading") : t("chat.runningJobsEmpty")}</div>;
  return jobs.map((job) => <JobCard key={job.id} client={client} conversationId={conversationId} job={job} now={now} />);
}

export const HeaderJobsPill = memo(function HeaderJobsPill({
  client,
  conversationId,
  count,
  pendingCount = 0,
  onOpenChange,
}: {
  client: GookoClient;
  conversationId: string;
  count: number;
  pendingCount?: number;
  onOpenChange?: (open: boolean) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      setOpen(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );

  if (count <= 0 && pendingCount <= 0 && !open) return null;

  const statusSummary =
    count > 0 && pendingCount > 0
      ? `${t("chat.runningJobsActive", { count })} · ${t("chat.pendingJobsActive", { count: pendingCount })}`
      : count > 0
        ? t("chat.runningJobsActive", { count })
        : pendingCount > 0
          ? t("chat.pendingJobsActive", { count: pendingCount })
          : "";
  const pillLabel = statusSummary || t("chat.fromJobs");

  return (
    <Popover.Root open={open} onOpenChange={handleOpenChange}>
      <Tooltip content={t("chat.fromJobs")} side="bottom" disabled={open}>
        <Popover.Trigger className={(s) => sx(styles.pill, s.open && styles.pillOpen)}>
          <Dot tone="idle" xstyle={count > 0 && styles.liveDot} />
          <span>{pillLabel}</span>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="end" sideOffset={8} collisionPadding={8} className={sx(floatingStyles.positioner)}>
          <Popover.Popup data-menu="" className={(s) => sx(floatingStyles.surface, styles.popup, away(s) && floatingStyles.away)}>
            <div {...stylex.props(styles.popupHead)}>
              <span>{t("chat.fromJobs")}</span>
              {statusSummary ? <span>{statusSummary}</span> : null}
            </div>
            <div {...stylex.props(styles.list)}>
              <JobList client={client} conversationId={conversationId} />
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
});
