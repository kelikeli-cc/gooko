import * as stylex from "@stylexjs/stylex";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { useClock } from "@/clock";
import { addDays, addMonths, dayOf, monthWeeks, parseDay } from "@/days";
import { useRegionLocale } from "@/i18n";
import { Icon } from "@/icon";
import { IconChevronDownMedium, IconChevronLeftMedium, IconChevronRightMedium } from "@/icons/central";
import { colors, layout, motion, radii } from "@/theme/tokens.stylex";
import { useUi } from "@/uiText";
import { IconButton } from "./IconButton.tsx";

export type CalendarProps = {
  /** The picked day, "2026-12-24"; empty when there is none. */
  value?: string;
  /** The first and last day that can be picked; "today" is worked out as the calendar opens, also in a window left open for days. */
  min?: string;
  max?: string;
  onChange: (day: string) => void;
  /** Takes the focus as it appears; in a popover, give Base UI `calendarFocus` instead. */
  autoFocus?: boolean;
};

/**
 * Each view's cells: what one stands for (`length`: how much of "2026-12-24" names it), how many are in a row, what an
 * arrow key moves by, and how many months the buttons and Page Up and Down turn.
 */
const VIEWS = {
  days: { length: 10, columns: 7, step: addDays, page: 1 },
  months: { length: 7, columns: 3, step: addMonths, page: 12 },
} as const;

/** What a popover around a calendar gives the focus to on opening. */
export const calendarFocus = (root: HTMLElement | null) => root?.querySelector<HTMLElement>("[role='grid'] [tabindex='0']") ?? null;

/**
 * A month of days to pick one from. The arrows turn the months; a press on the month's name offers the year's months.
 * Keys as in the ARIA date grid: arrows, Home and End in the week, Page Up and Down by month, with Shift by year.
 */
export function Calendar({ value, min: first, max: last, onChange, autoFocus = false }: CalendarProps) {
  const labels = useUi();
  const locale = useRegionLocale();
  const { firstDay } = useClock();
  const titleId = useId();
  const root = useRef<HTMLDivElement>(null);
  const today = dayOf(Date.now());
  const min = first === "today" ? today : first;
  const max = last === "today" ? today : last;
  const clamp = (day: string) => (min && day < min ? min : max && day > max ? max : day);
  /** The day the keys are on; its month is the one shown. */
  const [at, setAt] = useState(() => clamp(value && parseDay(value) ? value : today));
  const [view, setView] = useState<keyof typeof VIEWS>("days");
  // The day or month reached by a key takes the focus once it is drawn; one reached by the arrow buttons does not.
  const takeFocus = useRef(autoFocus);
  // biome-ignore lint/correctness/useExhaustiveDependencies: after each move
  useEffect(() => {
    if (takeFocus.current) calendarFocus(root.current)?.focus({ preventScroll: true });
    takeFocus.current = false;
  }, [at, view]);

  const text = useMemo(() => {
    const format = (options: Intl.DateTimeFormatOptions) => {
      const { format } = new Intl.DateTimeFormat(locale, options);
      return (day: string) => format(parseDay(day));
    };
    return {
      day: format({ weekday: "long", year: "numeric", month: "long", day: "numeric" }),
      month: format({ year: "numeric", month: "long" }),
      year: format({ year: "numeric" }),
      shortMonth: format({ month: "short" }),
      weekday: format({ weekday: "narrow" }),
    };
  }, [locale]);

  const { length, columns, step, page } = VIEWS[view];
  const same = (a: string, b: string | undefined) => a.slice(0, length) === b?.slice(0, length);
  const inRange = (cell: string, by: number = length) => !(min && cell.slice(0, by) < min.slice(0, by)) && !(max && cell.slice(0, by) > max.slice(0, by));
  const rows =
    view === "days" ? monthWeeks(at, firstDay) : [0, 3, 6, 9].map((first) => [1, 2, 3].map((n) => `${at.slice(0, 5)}${String(first + n).padStart(2, "0")}-01`));
  // From a Sunday on to the day this computer's week starts with.
  const weekdays = Array.from({ length: 7 }, (_, i) => addDays("2024-01-07", firstDay + i));

  const canTurn = (from: string, direction: 1 | -1) => inRange(addMonths(from, direction * page), view === "days" ? 7 : 4);
  const turn = (direction: 1 | -1) => {
    const next = clamp(addMonths(at, direction * page));
    // The last page turns the button off, which would lose the focus it has.
    takeFocus.current = !canTurn(next, direction);
    setAt(next);
  };
  const show = (next: keyof typeof VIEWS) => {
    takeFocus.current = true;
    setView(next);
  };
  const pick = (cell: string) => {
    if (view === "days") {
      setAt(cell);
      onChange(cell);
    } else {
      setAt(clamp(addMonths(at, Number(cell.slice(5, 7)) - Number(at.slice(5, 7)))));
      show("days");
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const place = rows.find((row) => row.some((cell) => cell && same(cell, at)))?.findIndex((cell) => cell && same(cell, at)) ?? 0;
    const moves: Record<string, () => string> = {
      ArrowLeft: () => step(at, -1),
      ArrowRight: () => step(at, 1),
      ArrowUp: () => step(at, -columns),
      ArrowDown: () => step(at, columns),
      Home: () => step(at, -place),
      End: () => step(at, columns - 1 - place),
      PageUp: () => addMonths(at, e.shiftKey ? -12 : -page),
      PageDown: () => addMonths(at, e.shiftKey ? 12 : page),
    };
    const move = moves[e.key];
    if (!move) return;
    e.preventDefault();
    const next = clamp(move());
    if (next === at) return;
    takeFocus.current = true;
    setAt(next);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keeps its keys from a menu it sits in, which would search its items by them
    <div
      ref={root}
      {...stylex.props(styles.root)}
      onKeyDown={(e) => {
        if (e.key !== "Escape" && e.key !== "Tab" && !e.metaKey && !e.ctrlKey) e.stopPropagation();
      }}
    >
      <div {...stylex.props(styles.head)}>
        <button type="button" aria-expanded={view === "months"} {...stylex.props(styles.title)} onClick={() => show(view === "days" ? "months" : "days")}>
          <span id={titleId} aria-live="polite">
            {view === "days" ? text.month(at) : text.year(at)}
          </span>
          <span {...stylex.props(styles.chevron, view === "months" && styles.chevronOpen)}>
            <Icon icon={IconChevronDownMedium} size={12} />
          </span>
        </button>
        <IconButton size="sm" icon={IconChevronLeftMedium} label={labels.previous} title="" disabled={!canTurn(at, -1)} onClick={() => turn(-1)} />
        <IconButton size="sm" icon={IconChevronRightMedium} label={labels.next} title="" disabled={!canTurn(at, 1)} onClick={() => turn(1)} />
      </div>
      {view === "days" && (
        // Each day's own name has its weekday.
        <div aria-hidden="true" {...stylex.props(styles.row, styles.weekdays)}>
          {weekdays.map((day) => (
            <span key={day}>{text.weekday(day)}</span>
          ))}
        </div>
      )}
      {/* biome-ignore-start lint/a11y/useSemanticElements lint/a11y/useFocusableInteractive: an ARIA grid, whose buttons take the focus */}
      <div role="grid" aria-labelledby={titleId} onKeyDown={onKeyDown}>
        {rows.map((row, i) => (
          <div key={i} role="row" {...stylex.props(styles.row, view === "months" && styles.rowOfMonths)}>
            {row.map((cell, place) => (
              <div key={place} role="gridcell" aria-selected={cell ? same(cell, value) : undefined}>
                {cell && (
                  <button
                    type="button"
                    tabIndex={same(cell, at) ? 0 : -1}
                    disabled={!inRange(cell)}
                    aria-label={view === "days" ? text.day(cell) : text.month(cell)}
                    aria-current={same(cell, today) ? "date" : undefined}
                    {...stylex.props(styles.pick, view === "months" && styles.month, same(cell, today) && styles.today, same(cell, value) && styles.picked)}
                    onClick={() => pick(cell)}
                  >
                    {view === "days" ? Number(cell.slice(8)) : text.shortMonth(cell)}
                  </button>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
      {/* biome-ignore-end lint/a11y/useSemanticElements lint/a11y/useFocusableInteractive: as said at its start */}
    </div>
  );
}

const ENABLED_HOVER = ":hover:not(:disabled)";

const styles = stylex.create({
  // As tall as five weeks, so what is under it moves only for the few months that touch six.
  root: { display: "flex", flexDirection: "column", gap: 4, minWidth: 232, minHeight: 211, fontSize: 13, color: colors.ink, userSelect: "none" },
  head: { display: "flex", flex: "none", alignItems: "center", gap: 2 },
  title: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    height: 26,
    marginInlineEnd: "auto",
    paddingBlock: 0,
    paddingInline: 8,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    font: "inherit",
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
    color: colors.ink,
  },
  chevron: {
    display: "grid",
    width: 12,
    height: 12,
    color: colors.muted,
    transitionProperty: "transform",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  chevronOpen: { transform: "rotate(180deg)" },
  row: { display: "grid", gridTemplateColumns: "repeat(7, 1fr)", justifyItems: "center", height: 31 },
  rowOfMonths: { gridTemplateColumns: "repeat(3, 1fr)", justifyItems: "stretch", height: 45 },
  weekdays: { alignItems: "center", height: 22, fontSize: 11, color: colors.muted },
  pick: {
    width: 30,
    height: 30,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", [ENABLED_HOVER]: colors.hover },
    font: "inherit",
    fontVariantNumeric: "tabular-nums",
    color: { default: colors.ink, ":disabled": colors.faint },
  },
  month: { width: "100%", height: 42 },
  today: { boxShadow: `inset 0 0 0 1px ${colors.lineStrong}` },
  picked: { backgroundColor: { default: colors.button, [ENABLED_HOVER]: colors.button }, boxShadow: "none", fontWeight: 500, color: colors.onButton },
});
