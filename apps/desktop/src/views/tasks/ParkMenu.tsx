// "Later": sets a task aside. An optional line on why, then when it
// comes back: later today, tomorrow morning, next week, or a time picked by hand.
import * as stylex from "@stylexjs/stylex";
import { type ComponentPropsWithRef, type KeyboardEvent, type ReactNode, useState } from "react";
import { Calendar } from "@/components/ui/Calendar";
import { DropdownMenu, type MenuItem } from "@/components/ui/Menu";
import { TextField } from "@/components/ui/TextField";
import { ClockField } from "../../components/ClockField.tsx";
import { regionLocale, useT } from "../../i18n.ts";
import { parseClock } from "../../routineCadence.ts";
import { workWeekStart } from "../../systemClock.ts";
import { formatMessageTime } from "../../time.ts";
import { newTaskPillStyles } from "./newTaskPill.styles.ts";
import { parkTimes, pickedTime, timeForDay } from "./taskList.ts";

/** The menu with the calendar in it. */
const PICKING_HEIGHT = 334;

const firstChoice = (field: HTMLElement) =>
  field.closest<HTMLElement>("[data-menu]")?.querySelector<HTMLElement>("[role^='menuitem']:not([aria-disabled='true'])");

/** Arrow down from the note moves into the choices; Enter in it does nothing on its own (a choice says when). */
function onFieldKeyDown(e: KeyboardEvent<HTMLInputElement>) {
  if (e.key === "Escape" || e.nativeEvent.isComposing) return;
  if (e.key === "ArrowDown") {
    e.preventDefault();
    firstChoice(e.currentTarget)?.focus();
  } else if (e.key === "Enter") {
    e.preventDefault();
  }
}

export function ParkMenu({
  title,
  onPark,
  onOpenChange,
  trigger,
}: {
  /** The task's title, for the menu's name. */
  title: string;
  onPark: (until: number, note: string | undefined) => void;
  onOpenChange?: (open: boolean) => void;
  trigger: (props: { open: boolean; triggerProps: ComponentPropsWithRef<"button"> }) => ReactNode;
}) {
  const t = useT();
  const [note, setNote] = useState("");
  const [picking, setPicking] = useState(false);
  const [day, setDay] = useState<string>();
  /** The time picked with it; until there is one, the day's own (`timeForDay`). */
  const [clock, setClock] = useState<string>();
  // Worked out as the menu opens, so the times are those of now.
  const [times, setTimes] = useState(() => parkTimes(undefined, workWeekStart(regionLocale())));
  const park = (until: number) => onPark(until, note.trim() || undefined);
  const time = clock ?? timeForDay(day ?? "");
  const pickedAt = day ? pickedTime(`${day}T${time}`) : undefined;
  const { later } = times;
  const items: MenuItem[] = picking
    ? [
        {
          label: pickedAt
            ? t("tasks.park.until", { when: formatMessageTime(pickedAt) })
            : day && parseClock(time)
              ? t("tasks.park.past")
              : t("tasks.park.pickFirst"),
          disabled: !pickedAt,
          onSelect: () => pickedAt && park(pickedAt),
        },
      ]
    : [
        ...(later ? [{ label: t("tasks.park.laterToday"), description: formatMessageTime(later), onSelect: () => park(later) }] : []),
        { label: t("tasks.park.tomorrow"), description: formatMessageTime(times.tomorrow), onSelect: () => park(times.tomorrow) },
        { label: t("tasks.park.nextWeek"), description: formatMessageTime(times.nextWeek), onSelect: () => park(times.nextWeek) },
        { label: t("tasks.park.pick"), keepOpen: true, onSelect: () => setPicking(true) },
      ];
  return (
    <DropdownMenu
      aria-label={t("tasks.park.menu", { title })}
      align="end"
      width={260}
      tallHeader={picking ? PICKING_HEIGHT : undefined}
      onOpenChange={(open) => {
        // Begun anew as it opens, not as it closes: it would change its size while it fades.
        if (open) {
          setTimes(parkTimes(undefined, workWeekStart(regionLocale())));
          setNote("");
          setPicking(false);
          setDay(undefined);
          setClock(undefined);
        }
        onOpenChange?.(open);
      }}
      header={
        <div {...stylex.props(newTaskPillStyles.menuHead)}>
          <TextField
            size="sm"
            aria-label={t("tasks.park.note")}
            placeholder={t("tasks.park.note")}
            value={note}
            maxLength={200}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={onFieldKeyDown}
          />
          {picking && (
            <>
              {/* It takes the focus as it appears: the choice that showed it goes away. */}
              <Calendar autoFocus min="today" value={day} onChange={setDay} />
              {/* Enter sets the task aside until then (the one choice left). */}
              <ClockField size="sm" aria-label={t("tasks.park.time")} value={time} onChange={setClock} onEnter={(field) => firstChoice(field)?.click()} />
            </>
          )}
        </div>
      }
      items={items}
      trigger={trigger}
    />
  );
}
