// A routine in the list: its name and cadence, how long until it runs, and its on/off switch. A last run that went wrong
// is said in words; what went well, the exact times and its project wait for the pointer. The row opens the routine.
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useState } from "react";
import { cardLine } from "@/components/ui/card.styles";
import { ContextMenu, type ContextMenuItem } from "@/components/ui/Menu";
import { Switch } from "@/components/ui/Switch";
import { Tooltip } from "@/components/ui/Tooltip";
import { colors, focusRing, fontSize, lineHeight, motion } from "@/theme/tokens.stylex";
import type { ScheduleItem } from "./schedule.ts";
import { useRoutineText } from "./useRoutineText.ts";

/** Goes in a flush card. */
export function ScheduleList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} {...stylex.props(styles.list)}>
      {children}
    </ul>
  );
}

export function ScheduleRow({
  schedule,
  whose,
  next,
  now,
  selected,
  menu,
  onOpen,
  onPause,
}: {
  schedule: ScheduleItem;
  /** Whose it is, where the list mixes them. */
  whose?: string;
  /** Its next run; none while paused or when nothing is coming. */
  next?: number;
  now: number;
  selected: boolean;
  /** What a right click offers. */
  menu: ContextMenuItem[];
  onOpen: () => void;
  /** Without it the row has no switch (manual and ended routines). */
  onPause?: (paused: boolean) => void;
}) {
  const { t, when, rel, outcome } = useRoutineText();
  const [menuOpen, setMenuOpen] = useState(false);
  const { last, running } = schedule;
  const amiss =
    running || schedule.paused
      ? undefined
      : last?.outcome === "blocked"
        ? t("routines.lastBlocked")
        : last?.outcome === "failed"
          ? t("routines.lastFailed")
          : undefined;
  const more = [
    next !== undefined && `${t("routines.nextLabel")} ${when(next, now)}`,
    last && !running && `${t("routines.lastLabel")} ${when(last.at, now)} · ${outcome(last.outcome)}`,
    schedule.project,
  ].filter(Boolean);
  return (
    <ContextMenu aria-label={schedule.name} items={menu} onOpenChange={setMenuOpen}>
      <li {...stylex.props(cardLine.row, styles.row, menuOpen && styles.menuOpen, selected && styles.selected)}>
        <Tooltip
          disabled={menuOpen}
          content={
            more.length > 0 &&
            more.map((line) => (
              <span key={String(line)} {...stylex.props(styles.more)}>
                {line}
              </span>
            ))
          }
        >
          <button type="button" aria-current={selected || undefined} onClick={onOpen} {...stylex.props(styles.main)}>
            <span {...stylex.props(styles.text)}>
              <span dir="auto" {...stylex.props(styles.name, schedule.paused && styles.pausedName)}>
                {schedule.name}
              </span>
              <span dir="auto" {...stylex.props(styles.cadence)}>
                {schedule.cadence}
                {whose && <span {...stylex.props(styles.fact)}>{whose}</span>}
                {running && <span {...stylex.props(styles.fact)}>{outcome("running")}</span>}
                {amiss && <span {...stylex.props(styles.fact, styles.amiss)}>{amiss}</span>}
              </span>
            </span>
            {next !== undefined && <span {...stylex.props(styles.next)}>{rel(next, now)}</span>}
          </button>
        </Tooltip>
        {onPause && (
          <Switch
            size="sm"
            checked={!schedule.paused}
            onCheckedChange={(on) => onPause(!on)}
            aria-label={`${schedule.name}: ${schedule.paused ? t("routines.resume") : t("routines.pause")}`}
            xstyle={styles.switch}
          />
        )}
      </li>
    </ContextMenu>
  );
}

const styles = stylex.create({
  list: { margin: 0, padding: 0, listStyle: "none" },
  // The row lights up, not its button: under the switch too, which lies over the button's empty end.
  row: {
    display: "flex",
    minWidth: 0,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    transitionProperty: "background-color",
    transitionDuration: motion.fast,
  },
  main: {
    display: "flex",
    flex: 1,
    alignItems: "center",
    gap: 12,
    minWidth: 0,
    minHeight: 56,
    paddingBlock: 10,
    paddingInlineStart: 12,
    // Room for the switch, which lies over it.
    paddingInlineEnd: 56,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.text,
    textAlign: "start",
    font: "inherit",
    outlineOffset: focusRing.inside,
  },
  menuOpen: { backgroundColor: colors.hover },
  selected: { backgroundColor: { default: colors.select, ":hover": colors.select } },
  text: { display: "flex", flex: 1, flexDirection: "column", minWidth: 0 },
  name: {
    overflow: "hidden",
    color: colors.ink,
    fontSize: fontSize.body,
    fontWeight: 500,
    lineHeight: lineHeight.body,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  pausedName: { color: colors.muted },
  cadence: {
    overflow: "hidden",
    color: colors.muted,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontVariantNumeric: "tabular-nums",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  fact: { marginInlineStart: 12 },
  amiss: { color: colors.warn },
  next: {
    flex: "none",
    color: colors.muted,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  more: { display: "block" },
  switch: { position: "absolute", top: "50%", insetInlineEnd: 12, transform: "translateY(-50%)" },
});
