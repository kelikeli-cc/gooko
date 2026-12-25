// A routine in the list: how its last run went, its name and cadence, when it runs next, and its on/off switch.
// The row opens the routine; narrow, the next run moves under the name and the last result goes.
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/Badge";
import { Switch } from "@/components/ui/Switch";
import { colors, radii } from "@/theme/tokens.stylex";
import { markOf, markTone, outcomeTone, type ScheduleItem } from "./schedule.ts";
import { useRoutineText } from "./useRoutineText.ts";

const NARROW = "@container routines (max-width: 580px)";
const NARROWEST = "@container routines (max-width: 440px)";

export function ScheduleList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} {...stylex.props(styles.list)}>
      {children}
    </ul>
  );
}

export function ScheduleRow({
  schedule,
  next,
  now,
  selected,
  onOpen,
  onPause,
}: {
  schedule: ScheduleItem;
  /** Its next run; none while paused or when nothing is coming. */
  next?: number;
  now: number;
  selected: boolean;
  onOpen: () => void;
  /** Without it the row has no switch (manual and ended routines). */
  onPause?: (paused: boolean) => void;
}) {
  const { t, when, rel, outcome } = useRoutineText();
  const last = schedule.running ? "running" : schedule.last?.outcome;
  const nextText = next === undefined ? (schedule.paused ? t("routines.paused") : "") : when(next, now);
  const cadence = [schedule.cadence, schedule.owner].filter(Boolean).join(" · ");
  return (
    <li {...stylex.props(styles.row)}>
      <button
        type="button"
        aria-current={selected || undefined}
        onClick={onOpen}
        {...stylex.props(stylex.defaultMarker(), styles.main, selected && styles.selected)}
      >
        <span aria-hidden="true" {...stylex.props(styles.mark, markTone[markOf(schedule)])} />
        <span {...stylex.props(styles.text)}>
          <span dir="auto" title={schedule.name} {...stylex.props(styles.name, schedule.paused && styles.pausedName)}>
            {schedule.name}
          </span>
          <span dir="auto" title={cadence} {...stylex.props(styles.cadence)}>
            {cadence}
          </span>
          {nextText && <span {...stylex.props(styles.nextLine)}>{next === undefined ? nextText : `${nextText} · ${rel(next, now)}`}</span>}
        </span>
        {schedule.builtin && <Badge xstyle={styles.wide}>{t("routines.builtin")}</Badge>}
        <span {...stylex.props(styles.next, next === undefined && styles.faint)}>
          {nextText}
          {next !== undefined && <span {...stylex.props(styles.rel)}>{rel(next, now)}</span>}
        </span>
        <span {...stylex.props(styles.last)}>
          {last && (
            <Badge tone={outcomeTone[last]} dot={last === "running"} live={last === "running"}>
              {outcome(last)}
            </Badge>
          )}
        </span>
      </button>
      {onPause ? (
        <Switch
          checked={!schedule.paused}
          onCheckedChange={(on) => onPause(!on)}
          aria-label={`${schedule.name}: ${schedule.paused ? t("routines.resume") : t("routines.pause")}`}
          xstyle={styles.switch}
        />
      ) : (
        <span aria-hidden="true" {...stylex.props(styles.switchSpace)} />
      )}
    </li>
  );
}

const styles = stylex.create({
  list: {
    display: "grid",
    gap: 2,
    margin: 0,
    padding: 0,
    listStyle: "none",
    containerName: "routines",
    containerType: "inline-size",
  },
  row: { display: "flex", alignItems: "center", gap: 4, minWidth: 0 },
  main: {
    display: "flex",
    flex: 1,
    alignItems: "center",
    gap: 12,
    minWidth: 0,
    minHeight: { default: 46, [NARROWEST]: 54 },
    paddingBlock: { default: 4, [NARROWEST]: 8 },
    paddingInline: 12,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    color: colors.text,
    textAlign: "start",
    font: "inherit",
    transitionProperty: "background-color",
    transitionDuration: "120ms",
  },
  selected: { backgroundColor: { default: colors.select, ":hover": colors.select } },
  mark: {
    flex: "none",
    alignSelf: { default: "center", [NARROWEST]: "flex-start" },
    width: 8,
    height: 8,
    marginTop: { default: 0, [NARROWEST]: 6 },
    borderRadius: 2,
  },
  text: {
    display: "flex",
    flex: 1,
    flexDirection: { default: "row", [NARROWEST]: "column" },
    alignItems: { default: "baseline", [NARROWEST]: "stretch" },
    gap: { default: 12, [NARROWEST]: 0 },
    minWidth: 0,
  },
  name: {
    flex: "none",
    maxWidth: { default: "60%", [NARROWEST]: "100%" },
    overflow: "hidden",
    color: colors.ink,
    fontSize: 14,
    fontWeight: 500,
    lineHeight: "20px",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  pausedName: { color: colors.muted },
  cadence: {
    minWidth: 0,
    overflow: "hidden",
    color: colors.muted,
    fontSize: { default: 13, [NARROWEST]: 12 },
    lineHeight: { default: "20px", [NARROWEST]: "16px" },
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  nextLine: {
    display: { default: "none", [NARROWEST]: "block" },
    color: colors.muted,
    fontSize: 12,
    lineHeight: "16px",
    fontVariantNumeric: "tabular-nums",
  },
  wide: { display: { default: "inline-flex", [NARROW]: "none" } },
  next: {
    display: { default: "flex", [NARROWEST]: "none" },
    flex: "none",
    alignItems: "baseline",
    gap: 6,
    minWidth: { default: null, [NARROW]: 0 },
    color: colors.text,
    fontSize: 13,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  faint: { color: colors.muted },
  rel: { display: { default: null, [NARROW]: "none" }, color: colors.muted, fontSize: 12 },
  last: { display: { default: "flex", [NARROW]: "none" }, flex: "none", justifyContent: "flex-end", minWidth: 52 },
  switch: { flex: "none", paddingInline: 8 },
  switchSpace: { flex: "none", width: 48 },
});
