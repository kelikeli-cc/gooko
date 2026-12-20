// "Later": sets a task aside. An optional line on why, then when it
// comes back: later today, tomorrow morning, next week, a time picked by hand, or no time at all.
import * as stylex from "@stylexjs/stylex";
import { type ComponentPropsWithRef, type KeyboardEvent, type ReactNode, useCallback, useState } from "react";
import { DropdownMenu, type MenuItem } from "@/components/ui/Menu";
import { TextField } from "@/components/ui/TextField";
import { regionLocale, useT } from "../../i18n.ts";
import { workWeekStart } from "../../systemClock.ts";
import { formatMessageTime } from "../../time.ts";
import { newTaskPillStyles } from "./newTaskPill.styles.ts";
import { parkTimes, pickedTime } from "./taskList.ts";

/** Arrow down from a field moves into the choices; Enter in it does nothing on its own (a choice says when). */
function onFieldKeyDown(e: KeyboardEvent<HTMLInputElement>) {
  if (e.key === "Escape" || e.nativeEvent.isComposing) return;
  if (e.key === "ArrowDown") {
    e.preventDefault();
    e.currentTarget.closest<HTMLElement>("[data-menu]")?.querySelector<HTMLElement>("[role^='menuitem']:not([aria-disabled='true'])")?.focus();
  } else if (e.key === "Enter") {
    e.preventDefault();
    // With a time picked, Enter sets it aside until then (the first choice).
    if (e.currentTarget.type === "datetime-local")
      e.currentTarget.closest<HTMLElement>("[data-menu]")?.querySelector<HTMLElement>("[role^='menuitem']:not([aria-disabled='true'])")?.click();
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
  onPark: (until: number | undefined, note: string | undefined) => void;
  onOpenChange?: (open: boolean) => void;
  trigger: (props: { open: boolean; triggerProps: ComponentPropsWithRef<"button"> }) => ReactNode;
}) {
  const t = useT();
  const [note, setNote] = useState("");
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState("");
  // Worked out as the menu opens, so the times are those of now.
  const [times, setTimes] = useState(() => parkTimes(undefined, workWeekStart(regionLocale())));
  // The field for a time takes the focus as it appears (the choice that showed it goes away).
  const focusOnShow = useCallback((el: HTMLInputElement | null) => el?.focus({ preventScroll: true }), []);
  const park = (until?: number) => onPark(until, note.trim() || undefined);
  const pickedAt = pickedTime(picked);
  const items: MenuItem[] = [
    ...(picking
      ? [
          {
            label: pickedAt ? t("tasks.park.until", { when: formatMessageTime(pickedAt) }) : t("tasks.park.pickFirst"),
            disabled: !pickedAt,
            onSelect: () => park(pickedAt),
          },
        ]
      : []),
    ...(times.later
      ? [{ label: t("tasks.park.laterToday"), description: formatMessageTime(times.later), divider: picking, onSelect: () => park(times.later) }]
      : []),
    { label: t("tasks.park.tomorrow"), description: formatMessageTime(times.tomorrow), divider: picking && !times.later, onSelect: () => park(times.tomorrow) },
    { label: t("tasks.park.nextWeek"), description: formatMessageTime(times.nextWeek), onSelect: () => park(times.nextWeek) },
    ...(picking ? [] : [{ label: t("tasks.park.pick"), keepOpen: true, onSelect: () => setPicking(true) }]),
    { label: t("tasks.park.noTime"), divider: true, onSelect: () => park(undefined) },
  ];
  return (
    <DropdownMenu
      aria-label={t("tasks.park.menu", { title })}
      align="end"
      width={260}
      onOpenChange={(open) => {
        if (open) setTimes(parkTimes(undefined, workWeekStart(regionLocale())));
        else {
          setNote("");
          setPicking(false);
          setPicked("");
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
            <TextField
              size="sm"
              ref={focusOnShow}
              type="datetime-local"
              aria-label={t("tasks.park.pick")}
              value={picked}
              onChange={(e) => setPicked(e.target.value)}
              onKeyDown={onFieldKeyDown}
            />
          )}
        </div>
      }
      items={items}
      trigger={trigger}
    />
  );
}
