// Transient header pill for running background commands: appears only while one or more commands run (or while its
// popover stays open), showing live elapsed time, recent log tail, and an in-place Stop control.

import { Popover } from "@base-ui/react/popover";
import * as stylex from "@stylexjs/stylex";
import { memo, useCallback, useEffect, useState } from "react";
import { away, floatingStyles } from "@/components/ui/floating";
import { sx } from "@/components/ui/sx";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { useCopyFeedback } from "@/components/ui/useCopyFeedback";
import { IconCheckmark1, IconSquareBehindSquare1 } from "@/icons/central";
import { colors, radii, typography } from "@/theme/tokens.stylex";
import type { BackgroundJobInfo } from "../../../../../src/protocol.ts";
import type { GookoClient } from "../../client.ts";
import { language, useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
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
    fontWeight: 450,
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
    width: 6,
    height: 6,
    borderRadius: "50%",
    backgroundColor: colors.ink,
    flexShrink: 0,
    animationName: { default: dotPulse, [REDUCED_MOTION]: "none" },
    animationDuration: "1.6s",
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
  },
  idleDot: {
    width: 6,
    height: 6,
    borderRadius: "50%",
    backgroundColor: colors.muted,
    flexShrink: 0,
  },
  pendingDot: {
    width: 6,
    height: 6,
    borderRadius: "50%",
    backgroundColor: colors.warn,
    flexShrink: 0,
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
  dotOk: {
    width: 6,
    height: 6,
    borderRadius: "50%",
    backgroundColor: colors.muted,
    flexShrink: 0,
  },
  dotDanger: {
    width: 6,
    height: 6,
    borderRadius: "50%",
    backgroundColor: colors.danger,
    flexShrink: 0,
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
  metaDanger: {
    color: colors.danger,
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
      ":hover": colors.danger,
      ":disabled": colors.line,
    },
    backgroundColor: {
      default: colors.panel,
      ":hover": colors.dangerSoft,
      ":disabled": colors.panel,
    },
    color: {
      default: colors.text,
      ":hover": colors.danger,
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
  copyBtn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 20,
    height: 20,
    flexShrink: 0,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
    transitionProperty: "background-color, color",
    transitionDuration: "120ms",
  },
  empty: {
    fontSize: 12,
    color: colors.muted,
    paddingBlock: 4,
  },
});

function JobCard({ job, now, stopping, onStop }: { job: BackgroundJobInfo; now: number; stopping: boolean; onStop: (jobId: string) => void }) {
  const t = useT();
  const pathCopy = useCopyFeedback();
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
        <span
          {...stylex.props(running ? styles.liveDot : failed ? styles.dotDanger : job.pendingDelivery ? styles.pendingDot : styles.dotOk)}
          aria-hidden="true"
        />
        <span {...stylex.props(styles.desc)} title={job.description}>
          {job.description}
        </span>
        <span {...stylex.props(styles.meta, failed && styles.metaDanger)}>{statusLabel}</span>
        {running && (
          <button type="button" {...stylex.props(styles.stopBtn)} disabled={stopping} onClick={() => onStop(job.id)}>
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
        <button type="button" {...stylex.props(styles.copyBtn)} aria-label={t("chat.copyLogPath")} onClick={() => void pathCopy.copy(job.logPath)}>
          <Icon icon={pathCopy.copied ? IconCheckmark1 : IconSquareBehindSquare1} size={11} />
        </button>
      </div>
    </div>
  );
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
  const [jobs, setJobs] = useState<BackgroundJobInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [stoppingIds, setStoppingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [now, setNow] = useState(() => Date.now());

  const handleOpenChange = useCallback(
    (next: boolean) => {
      setOpen(next);
      onOpenChange?.(next);
      if (!next) setJobs([]);
    },
    [onOpenChange],
  );

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setNow(Date.now());
    setLoading(true);
    const load = async () => {
      try {
        const list = await client.listJobs(conversationId);
        if (!cancelled) setJobs(list);
      } catch {
        // keep previous snapshot on transient disconnect
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    const poll = setInterval(() => void load(), POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      cancelled = true;
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [open, client, conversationId]);

  const handleStop = useCallback(
    async (jobId: string) => {
      setStoppingIds((prev) => new Set([...prev, jobId]));
      try {
        const next = await client.stopJob(conversationId, jobId);
        setJobs(next);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      } finally {
        setStoppingIds((prev) => {
          const next = new Set(prev);
          next.delete(jobId);
          return next;
        });
      }
    },
    [client, conversationId],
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
          <span {...stylex.props(count > 0 ? styles.liveDot : pendingCount > 0 ? styles.pendingDot : styles.idleDot)} aria-hidden="true" />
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
              {jobs.length > 0 ? (
                jobs.map((job) => <JobCard key={job.id} job={job} now={now} stopping={stoppingIds.has(job.id)} onStop={handleStop} />)
              ) : (
                <div {...stylex.props(styles.empty)}>{loading ? t("chat.loading") : t("chat.runningJobsEmpty")}</div>
              )}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
});
