// Unified setup / worktree preparation card: the steps, a live log tail and the footer actions.
import * as stylex from "@stylexjs/stylex";
import { useEffect, useMemo, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/Card";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { useCopyFeedback } from "@/components/ui/useCopyFeedback";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, radii, shadows } from "@/theme/tokens.stylex";
import type { SetupProgress, SetupStepId } from "../client.ts";
import { useT } from "../i18n.ts";
import { SetupSteps, type SetupStepView } from "./SetupSteps.tsx";

export interface SetupProgressCardProps {
  setup: "preparing" | "failed";
  error?: string;
  unsentMessage?: string;
  progress?: SetupProgress;
  busyAction?: "retry" | "skip" | "cancel" | null;
  onAction: (action: "retry" | "skip" | "cancel") => void;
  onArchive?: () => void;
  /** True when the conversation belongs to a task (shows "Remove" instead of "Archive"). */
  isTask?: boolean;
}

export function SetupProgressCard({ setup, error, unsentMessage, progress, busyAction, onAction, onArchive, isTask = true }: SetupProgressCardProps) {
  const t = useT();
  const [showLog, setShowLog] = useState(setup === "failed");

  // Auto-open log if setup transitions from preparing -> failed while mounted.
  useEffect(() => {
    if (setup === "failed") setShowLog(true);
  }, [setup]);

  const log = progress?.log?.trim();
  const lastLogLine = useMemo(() => {
    if (!log) return undefined;
    const lines = log
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const tail = lines[lines.length - 1];
    return tail && tail.length > 72 ? `${tail.slice(0, 72)}…` : tail;
  }, [log]);

  const steps = useMemo<SetupStepView[]>(() => {
    const stepTitle = (id: SetupStepId) => {
      if (id === "fetch") return t("session.setupStepFetch");
      if (id === "worktree") return t("session.setupStepWorktree");
      if (id === "copy") return t("session.setupStepCopy");
      return t("session.setupStepScript");
    };
    const raw =
      progress?.steps ??
      (setup === "failed"
        ? []
        : [
            { id: "fetch" as const, state: "running" as const },
            { id: "worktree" as const, state: "pending" as const },
          ]);
    return raw.map((s, index) => {
      const duration = s.startedAt && s.finishedAt && s.finishedAt >= s.startedAt ? s.finishedAt - s.startedAt : undefined;
      const details = [s.detail, s.id === "setup" && s.state === "running" && lastLogLine !== s.detail ? lastLogLine : undefined].filter(
        (line): line is string => Boolean(line),
      );
      return {
        // Several worktrees: one copy and one setup step per folder.
        id: s.folder ? `${s.id}-${index}` : s.id,
        title: s.folder ? t("session.setupStepFolder", { step: stepTitle(s.id), folder: s.folder }) : stepTitle(s.id),
        state: s.state,
        ...(duration !== undefined ? { duration } : {}),
        ...(s.state === "running" && s.startedAt ? { startedAt: s.startedAt } : {}),
        ...(s.state === "running" && progress?.queued && s.id === "setup" ? { status: t("session.setupQueued") } : {}),
        ...(details.length > 0 ? { details } : {}),
      };
    });
  }, [progress, setup, lastLogLine, t]);

  const stateLabel = (state: SetupStepView["state"]) =>
    state === "running"
      ? t("session.setupRunning")
      : state === "failed"
        ? t("nav.failed")
        : state === "done"
          ? t("session.setupDone")
          : state === "skipped"
            ? t("session.setupSkipped")
            : t("session.setupPending");
  const { copied, copy } = useCopyFeedback();

  const doneCount = steps.filter((s) => s.state === "done" || s.state === "skipped").length;
  const hasFooter = Boolean(log || progress?.canRetry || progress?.canSkip || progress?.canCancel || (setup === "failed" && onArchive));

  return (
    <div {...stylex.props(styles.wrap)}>
      <Card xstyle={styles.card}>
        <CardHeader
          xstyle={styles.top}
          title={
            <span {...stylex.props(styles.meta)}>
              <b>{setup === "preparing" ? t("session.setupCardPreparing") : t("session.setupCardFailed")}</b>
              {progress?.queued && <StatusText>{t("session.setupQueued")}</StatusText>}
              {progress?.warmed && <StatusText tone="ok">{t("session.setupWarmed")}</StatusText>}
            </span>
          }
          action={
            <span {...stylex.props(sharedStyles.mono, styles.count)}>
              {doneCount}/{steps.length}
            </span>
          }
        />

        <CardContent xstyle={styles.body}>
          <SetupSteps steps={steps} empty={t("session.setupPreparing")} stateLabel={stateLabel} />

          {setup === "failed" && error && <p {...stylex.props(sharedStyles.note, sharedStyles.noteError, styles.error)}>{error}</p>}

          {showLog && log && (
            <div {...stylex.props(styles.log)}>
              <CodeBlock code={log} filename="prepare.log" wrap maxHeight={220} />
            </div>
          )}

          {setup === "failed" && unsentMessage && (
            <div {...stylex.props(styles.failedMessage)}>
              <header {...stylex.props(styles.failedMessageHead)}>
                {t("composer.failedMessage")}
                <Button size="sm" variant="ghost" onClick={() => void copy(unsentMessage)}>
                  {copied ? t("session.copied") : t("composer.copy")}
                </Button>
              </header>
              {unsentMessage}
            </div>
          )}
        </CardContent>

        {hasFooter && (
          <CardFooter xstyle={styles.foot}>
            <div {...stylex.props(styles.footGroup)}>
              {log && (
                <Button size="sm" variant="ghost" onClick={() => setShowLog((v) => !v)}>
                  {showLog ? t("session.hideLog") : t("session.showLog")}
                </Button>
              )}
            </div>
            <div {...stylex.props(styles.footGroup)}>
              {setup === "failed" && onArchive && (
                <Button size="sm" variant="ghost" disabled={Boolean(busyAction)} onClick={onArchive}>
                  {isTask ? t("tasks.remove") : t("session.archive")}
                </Button>
              )}
              {progress?.canCancel && (
                <Button size="sm" variant="ghost" loading={busyAction === "cancel"} disabled={Boolean(busyAction)} onClick={() => onAction("cancel")}>
                  {t("session.setupCancel")}
                </Button>
              )}
              {progress?.canSkip && (
                <Button size="sm" variant="secondary" loading={busyAction === "skip"} disabled={Boolean(busyAction)} onClick={() => onAction("skip")}>
                  {t("session.setupSkip")}
                </Button>
              )}
              {progress?.canRetry && (
                <Button size="sm" variant="primary" loading={busyAction === "retry"} disabled={Boolean(busyAction)} onClick={() => onAction("retry")}>
                  {t("session.setupRetry")}
                </Button>
              )}
            </div>
          </CardFooter>
        )}
      </Card>
    </div>
  );
}

const styles = stylex.create({
  wrap: {
    width: "100%",
    maxWidth: 520,
    marginBlock: 0,
    marginInline: "auto",
  },
  card: {
    borderRadius: radii.lg,
    backgroundColor: colors.card,
    boxShadow: shadows.card,
    overflow: "hidden",
    display: "flex",
    flexDirection: "column",
    padding: 0,
    gap: 0,
  },
  top: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingTop: 13,
    paddingRight: 16,
    paddingBottom: 11,
    paddingLeft: 16,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.line,
  },
  meta: {
    display: "inline-flex",
    alignItems: "center",
    gap: 8,
    fontSize: 13.5,
    color: colors.ink,
  },
  count: {
    fontSize: 12,
    color: colors.muted,
  },
  body: {
    paddingTop: 8,
    paddingRight: 12,
    paddingBottom: 12,
    paddingLeft: 12,
    display: "flex",
    flexDirection: "column",
    gap: 10,
  },
  error: {
    marginBlock: 0,
    marginInline: 4,
  },
  log: {
    marginTop: 2,
    marginRight: 4,
    marginBottom: 0,
    marginLeft: 4,
  },
  failedMessage: {
    marginTop: 8,
    paddingBlock: 10,
    paddingInline: 12,
    borderRadius: radii.md,
    backgroundColor: colors.tray,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    fontSize: 12.5,
    color: colors.text,
  },
  failedMessageHead: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 4,
    fontSize: 11.5,
    color: colors.muted,
  },
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingBlock: 10,
    paddingInline: 14,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.line,
    backgroundColor: `color-mix(in srgb, ${colors.hover} 45%, transparent)`,
  },
  footGroup: {
    display: "inline-flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
});
