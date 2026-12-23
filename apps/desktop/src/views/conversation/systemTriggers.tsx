// Calm, structured presentation of system wake-up triggers (a command ended, a PR moved): structured detail inside the
// expanded timeline, and the quiet NotesLine of one no turn followed. Their words: triggerWords.ts.

import * as stylex from "@stylexjs/stylex";
import { memo } from "react";
import { colors, radii, typography } from "@/theme/tokens.stylex";
import type { InputDetails, JobOutcomeDetail } from "../../../../../src/protocol.ts";
import type { SystemTrigger } from "../../../../../src/shared/system-trigger.ts";
import type { GookoClient } from "../../client.ts";
import { CopyButton } from "../../components/CopyButton.tsx";
import { Markdown } from "../../components/Markdown.tsx";
import { useT } from "../../i18n.ts";
import { NotesLine } from "./NotesLine.tsx";
import { anyFailed, triggerWords } from "./triggerWords.ts";

function JobOutcomeBlock({ job }: { job: JobOutcomeDetail }) {
  const t = useT();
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
          <CopyButton value={job.logPath} label={t("chat.copyLogPath")} />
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

const jobsOf = (details: InputDetails | undefined): readonly JobOutcomeDetail[] => (details?.kind === "job" ? details.jobs : []);

/** Structured detail shown when the user expands a system trigger inside TurnProcess or NotesLine. */
export const TriggerDetailContent = memo(function TriggerDetailContent({
  body,
  details,
  client,
}: {
  body: string;
  details?: InputDetails;
  client?: GookoClient;
}) {
  const jobs = jobsOf(details);
  if (jobs.length > 0) {
    return (
      <div {...stylex.props(styles.detail)}>
        {jobs.map((job) => (
          <JobOutcomeBlock key={job.id} job={job} />
        ))}
      </div>
    );
  }
  return (
    <div {...stylex.props(styles.detail, styles.prose)}>
      {client ? <Markdown client={client}>{body}</Markdown> : <pre {...stylex.props(styles.code, styles.output)}>{body}</pre>}
    </div>
  );
});

/** Quiet left-aligned fallback when a system trigger has no following assistant turn yet. */
export const StandaloneTriggerLine = memo(function StandaloneTriggerLine({
  trigger,
  details,
  client,
  itemId,
  highlighted,
}: {
  trigger: SystemTrigger;
  /** Beside `trigger`, not in it: a waiting message has the two apart, and both keep their identity while a turn streams. */
  details?: InputDetails;
  client: GookoClient;
  itemId?: string;
  highlighted?: boolean;
}) {
  const t = useT();
  const opens = Boolean(trigger.body) || jobsOf(details).length > 0;
  return (
    <NotesLine label={triggerWords([trigger.line], t)} dot={anyFailed([trigger.line]) ? "danger" : undefined} itemId={itemId} highlighted={highlighted}>
      {opens ? <TriggerDetailContent body={trigger.body} details={details} client={client} /> : null}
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
});
