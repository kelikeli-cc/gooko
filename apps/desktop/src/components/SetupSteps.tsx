// The steps of preparing a session's worktree (fetch, worktree, copy, setup script): a mark for each step's state,
// its title and detail lines, and on the right how long it took or how long it has been running.

import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";
import { Spinner } from "@/components/ui/Spinner";
import { IconCheckmark2, IconCrossMedium, IconMinusMedium } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import { language } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { formatTurnDuration } from "../turnFolding.ts";

export type SetupStepView = {
  id: string;
  title: string;
  state: "pending" | "running" | "done" | "failed" | "skipped";
  /** Shown while running, e.g. "queued". */
  status?: string;
  startedAt?: number;
  /** How long it took, once finished. */
  duration?: number;
  /** Quieter lines under the title; the last one of a running step is the live log line. */
  details?: string[];
};

export function SetupSteps({ steps, empty, stateLabel }: { steps: SetupStepView[]; empty: string; stateLabel: (state: SetupStepView["state"]) => string }) {
  if (!steps.length) return <p {...stylex.props(styles.empty)}>{empty}</p>;
  return (
    <ol {...stylex.props(styles.list)}>
      {steps.map((step) => (
        <li key={step.id} {...stylex.props(styles.step)}>
          <span {...stylex.props(styles.mark, markStyles[step.state])}>
            <Mark state={step.state} label={stateLabel(step.state)} />
          </span>
          <span {...stylex.props(styles.text)}>
            <span {...stylex.props(styles.title, (step.state === "pending" || step.state === "skipped") && styles.titleQuiet)}>{step.title}</span>
            {step.details?.map((line) => (
              <span key={line} {...stylex.props(styles.detail)}>
                {line}
              </span>
            ))}
          </span>
          <span {...stylex.props(styles.side)}>
            {step.state === "running" ? (
              <>
                {step.status}
                {step.startedAt !== undefined && <Elapsed since={step.startedAt} />}
              </>
            ) : step.duration !== undefined && step.state === "done" ? (
              formatTurnDuration(step.duration, language())
            ) : null}
          </span>
        </li>
      ))}
    </ol>
  );
}

function Mark({ state, label }: { state: SetupStepView["state"]; label: string }) {
  if (state === "running") return <Spinner size={13} label={label} />;
  const icon = state === "done" ? IconCheckmark2 : state === "failed" ? IconCrossMedium : state === "skipped" ? IconMinusMedium : null;
  return (
    <span role="img" aria-label={label} {...stylex.props(styles.glyph)}>
      {icon ? <Icon icon={icon} size={11} /> : <span {...stylex.props(styles.dot)} />}
    </span>
  );
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return <span {...stylex.props(styles.elapsed)}>{formatTurnDuration(Math.max(0, now - since), language())}</span>;
}

const markStyles = stylex.create({
  pending: { color: colors.muted },
  running: { color: colors.text },
  done: { color: colors.ok },
  failed: { color: colors.danger },
  skipped: { color: colors.muted },
});

const styles = stylex.create({
  list: { display: "grid", gap: 2, margin: 0, paddingBlock: 2, paddingInline: 4, listStyle: "none" },
  step: { display: "flex", alignItems: "flex-start", gap: 10, paddingBlock: 5 },
  mark: { display: "grid", flex: "none", placeItems: "center", width: 18, height: 20 },
  glyph: { display: "grid", placeItems: "center" },
  dot: { width: 6, height: 6, borderRadius: "50%", borderWidth: 1.5, borderStyle: "solid", borderColor: "currentColor" },
  text: { display: "grid", flex: 1, minWidth: 0, gap: 1 },
  title: { fontSize: 13, lineHeight: "20px", color: colors.ink },
  titleQuiet: { color: colors.muted },
  detail: {
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    fontSize: 12,
    lineHeight: "18px",
    color: colors.muted,
  },
  side: {
    display: "inline-flex",
    flex: "none",
    gap: 6,
    fontSize: 12,
    lineHeight: "20px",
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  elapsed: { color: colors.muted },
  empty: { margin: 0, paddingBlock: 6, paddingInline: 4, fontSize: 12.5, color: colors.muted },
});
