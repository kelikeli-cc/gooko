// Calm, structured presentation of system wake-up triggers (`jobs`, `pr-follow`):
// headline for the TurnProcess header, structured detail inside the expanded timeline, and quiet NotesLine fallback.

import * as stylex from "@stylexjs/stylex";
import { memo } from "react";
import { useCopyFeedback } from "@/components/ui/useCopyFeedback";
import { IconCheckmark1, IconSquareBehindSquare1 } from "@/icons/central";
import { colors, radii, typography } from "@/theme/tokens.stylex";
import type { ParsedJobOutcome, ParsedSystemTrigger } from "../../../../../src/shared/timeline-events.ts";
import type { GookoClient } from "../../client.ts";
import { Markdown } from "../../components/Markdown.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { NotesLine } from "./NotesLine.tsx";

type T = ReturnType<typeof useT>;

function clipLabel(text: string, max = 36): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** Concise localized headline for a system wake-up (used in TurnProcess header and standalone NotesLine). */
export function formatTriggerHeadline(trigger: ParsedSystemTrigger, t: T): string {
  if (trigger.kind === "jobs") {
    if (trigger.jobs.length === 1) {
      const job = trigger.jobs[0]!;
      const name = clipLabel(job.description);
      if (job.failed) {
        return job.exitCode !== undefined ? t("chat.triggerJobFailedCode", { name, code: job.exitCode }) : t("chat.triggerJobFailed", { name });
      }
      return t("chat.triggerJobEnded", { name });
    }
    if (trigger.jobs.length > 1) {
      return trigger.failed ? t("chat.triggerJobsFailed", { count: trigger.jobs.length }) : t("chat.triggerJobsEnded", { count: trigger.jobs.length });
    }
    return t("chat.fromJobs");
  }
  if (trigger.kind === "pr-follow") {
    if (trigger.prNumbers.length === 1) {
      return t("chat.triggerPrFollowNumber", { number: trigger.prNumbers[0]! });
    }
    if (trigger.prNumbers.length > 1) {
      return t("chat.triggerPrFollowMany", { count: trigger.prNumbers.length });
    }
    return t("chat.fromPrFollow");
  }
  if (trigger.kind === "task-handover") {
    if (!trigger.title) return trigger.name;
    const base = t("chat.triggerTaskHandover", { title: clipLabel(trigger.title, 48) });
    return trigger.project ? `${base} · ${clipLabel(trigger.project, 24)}` : base;
  }
  if (trigger.kind === "secret") {
    if (trigger.items.length === 1) {
      const item = trigger.items[0]!;
      return item.action === "cancelled" ? t("chat.triggerSecretCancelled", { name: item.name }) : t("chat.triggerSecretAuthorized", { name: item.name });
    }
    if (trigger.items.length > 1) {
      return t("chat.triggerSecretsUpdated", { count: trigger.items.length });
    }
    return trigger.name;
  }
  return trigger.name;
}

/** Combined headline when multiple system triggers precede a single turn. */
export function formatTriggersHeadline(triggers: readonly ParsedSystemTrigger[], t: T): string {
  if (triggers.length === 0) return "";
  if (triggers.length === 1) return formatTriggerHeadline(triggers[0]!, t);
  const allJobs = triggers.every((item) => item.kind === "jobs");
  if (allJobs) {
    const total = triggers.reduce((n, item) => n + (item.kind === "jobs" ? Math.max(1, item.jobs.length) : 0), 0);
    const failed = triggers.some((item) => item.kind === "jobs" && item.failed);
    return failed ? t("chat.triggerJobsFailed", { count: total }) : t("chat.triggerJobsEnded", { count: total });
  }
  return triggers.map((item) => formatTriggerHeadline(item, t)).join(" · ");
}

function JobOutcomeBlock({ job }: { job: ParsedJobOutcome }) {
  const t = useT();
  const pathCopy = useCopyFeedback();
  const statusText = job.exitCode !== undefined ? t("chat.jobExitCode", { code: job.exitCode }) : job.failed ? t("chat.step.failed") : t("chat.resultDone");
  const meta = [statusText, job.duration].filter(Boolean).join(" · ");

  return (
    <div {...stylex.props(styles.jobBlock)}>
      <div {...stylex.props(styles.jobHead)}>
        <span {...stylex.props(styles.jobDot, job.failed ? styles.jobDotFailed : styles.jobDotOk)} aria-hidden="true" />
        <span {...stylex.props(styles.jobName)}>{job.description}</span>
        <span {...stylex.props(styles.jobMeta, job.failed && styles.jobMetaFailed)}>{meta}</span>
      </div>
      {job.command && <pre {...stylex.props(styles.code)}>{job.command}</pre>}
      {job.logPath && (
        <div {...stylex.props(styles.pathRow)}>
          <span {...stylex.props(styles.pathText)} title={job.logPath}>
            {job.logPath}
          </span>
          <button type="button" {...stylex.props(styles.copyBtn)} aria-label={t("chat.copyLogPath")} onClick={() => void pathCopy.copy(job.logPath!)}>
            <Icon icon={pathCopy.copied ? IconCheckmark1 : IconSquareBehindSquare1} size={11} />
          </button>
        </div>
      )}
      {job.tail && (
        <>
          <div {...stylex.props(styles.sectionLabel)}>{t("chat.step.output")}</div>
          <pre {...stylex.props(styles.code, styles.output)}>{job.tail}</pre>
        </>
      )}
    </div>
  );
}

/** Structured detail shown when the user expands a system trigger inside TurnProcess or NotesLine. */
export const TriggerDetailContent = memo(function TriggerDetailContent({ trigger, client }: { trigger: ParsedSystemTrigger; client?: GookoClient }) {
  if (trigger.kind === "jobs" && trigger.jobs.length > 0) {
    return (
      <div {...stylex.props(styles.detail)}>
        {trigger.jobs.map((job) => (
          <JobOutcomeBlock key={job.id} job={job} />
        ))}
      </div>
    );
  }
  const text = trigger.kind === "pr-follow" ? trigger.summaryBody || trigger.rawBody : trigger.rawBody;
  return (
    <div {...stylex.props(styles.detail, styles.prose)}>
      {client ? <Markdown client={client}>{text}</Markdown> : <pre {...stylex.props(styles.code, styles.output)}>{text}</pre>}
    </div>
  );
});

/** Quiet left-aligned fallback when a system trigger has no following assistant turn yet. */
export const StandaloneTriggerLine = memo(function StandaloneTriggerLine({
  trigger,
  client,
  itemId,
  highlighted,
}: {
  trigger: ParsedSystemTrigger;
  client: GookoClient;
  itemId?: string;
  highlighted?: boolean;
}) {
  const t = useT();
  const label = formatTriggerHeadline(trigger, t);
  if (trigger.kind === "task-handover" && (trigger.title || !trigger.rawBody.trim())) {
    return (
      <NotesLine label={label} itemId={itemId} highlighted={highlighted}>
        {null}
      </NotesLine>
    );
  }
  return (
    <NotesLine label={label} itemId={itemId} highlighted={highlighted}>
      <TriggerDetailContent trigger={trigger} client={client} />
    </NotesLine>
  );
});

const styles = stylex.create({
  detail: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
    marginBlock: 4,
    marginInline: 6,
    padding: 10,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  prose: {
    fontSize: 12.5,
    lineHeight: 1.58,
    color: colors.text,
  },
  jobBlock: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    minWidth: 0,
  },
  jobHead: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    fontSize: 12.5,
    lineHeight: 1.4,
  },
  jobDot: {
    width: 6,
    height: 6,
    borderRadius: "50%",
    flexShrink: 0,
  },
  jobDotOk: {
    backgroundColor: colors.muted,
  },
  jobDotFailed: {
    backgroundColor: colors.danger,
  },
  jobName: {
    flexGrow: 1,
    minWidth: 0,
    fontWeight: 500,
    color: colors.ink,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  jobMeta: {
    flexShrink: 0,
    fontSize: 11.5,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  jobMetaFailed: {
    color: colors.danger,
  },
  sectionLabel: {
    fontSize: 11.5,
    fontWeight: 500,
    color: colors.muted,
  },
  code: {
    margin: 0,
    paddingBlock: 6,
    paddingInline: 8,
    borderRadius: radii.xs,
    backgroundColor: colors.page,
    fontFamily: typography.mono,
    fontSize: 11.5,
    lineHeight: 1.5,
    color: colors.text,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  output: {
    maxHeight: 200,
    overflowY: "auto",
  },
  pathRow: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
  },
  pathText: {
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
});
