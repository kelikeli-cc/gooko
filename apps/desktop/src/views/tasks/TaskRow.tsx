// A task row on the "For you" page: its mark, title, one muted line, what it is filed under at the end, and under
// the pointer two buttons (done and later, or what fits a task set aside or done) beside its "…" menu.
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useState } from "react";
import { IconButton } from "@/components/ui/IconButton";
import { DropdownMenu, type MenuItem } from "@/components/ui/Menu";
import { Spinner } from "@/components/ui/Spinner";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowCornerUpLeft, IconCheckmark1, IconClock, IconDotGrid1x3Horizontal, IconEyeOpen } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import type { TaskInfo } from "../../../../../src/protocol.ts";
import { useT } from "../../i18n.ts";
import { ParkMenu } from "./ParkMenu.tsx";
import { markOf, type TaskMarkKind } from "./sidebarTasks.ts";
import { rowStyles } from "./taskRow.styles.ts";

export function TaskList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} {...stylex.props(rowStyles.list)}>
      {children}
    </ul>
  );
}

/** The mark before a task's title: red dot (stuck on you), hollow circle (your turn), small dot (new reply), spinner. */
export function TaskMark({ mark }: { mark: TaskMarkKind }) {
  if (mark === "running") return <Spinner size={12} />;
  if (mark === "none") return null;
  return <span aria-hidden="true" {...stylex.props(styles.mark, MARK[mark])} />;
}

export function TaskRow({
  task,
  second,
  who,
  menu,
  onOpen,
  onDone,
  doneDisabled,
  doneTooltip,
  onPark,
  onUnpark,
  onReopen,
}: {
  task: TaskInfo;
  /** Concise muted line under the title. */
  second?: string;
  /** Right-aligned context metadata (project / assistant / relative time). */
  who?: string;
  menu: MenuItem[];
  onOpen: () => void;
  onDone?: () => void;
  doneDisabled?: boolean;
  doneTooltip?: string;
  /** "Later", where it is offered (`canPark`). */
  onPark?: (until: number | undefined, note: string | undefined) => void;
  /** Set aside: "Look now" takes the place of "Later". */
  onUnpark?: () => void;
  /** Done: reopened (or brought back, when it was done automatically). */
  onReopen?: () => void;
}) {
  const t = useT();
  // Its menus are drawn outside the row: while one is open the row keeps its buttons and its highlight.
  const [menuOpen, setMenuOpen] = useState(false);
  const [parkOpen, setParkOpen] = useState(false);
  const held = menuOpen || parkOpen;
  const done = task.attention === "done";
  const reopenLabel = task.auto ? t("tasks.restore") : t("tasks.reopen");
  return (
    <li {...stylex.props(stylex.defaultMarker(), rowStyles.row)}>
      <button type="button" data-inbox-row="" onClick={onOpen} {...stylex.props(rowStyles.main, held && rowStyles.mainOn)}>
        <span {...stylex.props(rowStyles.markBox)}>
          <TaskMark mark={markOf(task)} />
        </span>
        <span {...stylex.props(rowStyles.text)}>
          <span dir="auto" {...stylex.props(rowStyles.title, done && rowStyles.titleDone)}>
            {task.title}
          </span>
          {second && (
            <span dir="auto" {...stylex.props(rowStyles.second)}>
              {second}
            </span>
          )}
        </span>
        {who && <span {...stylex.props(rowStyles.meta, held && rowStyles.metaAway)}>{who}</span>}
      </button>
      <span {...stylex.props(rowStyles.actions, held && rowStyles.actionsOn)}>
        {done && onReopen && (
          <Tooltip content={reopenLabel} side="top">
            <IconButton icon={IconArrowCornerUpLeft} size="sm" label={reopenLabel} title="" onClick={onReopen} />
          </Tooltip>
        )}
        {!done && onDone && (
          <Tooltip content={doneTooltip ?? t("tasks.markDone")} side="top">
            <span {...stylex.props(styles.tipWrap)}>
              <IconButton icon={IconCheckmark1} size="sm" label={t("tasks.markDone")} title="" disabled={doneDisabled} onClick={onDone} />
            </span>
          </Tooltip>
        )}
        {!done && onUnpark && (
          <Tooltip content={t("tasks.unpark")} side="top">
            <IconButton icon={IconEyeOpen} size="sm" label={t("tasks.unpark")} title="" onClick={onUnpark} />
          </Tooltip>
        )}
        {!done && onPark && (
          <ParkMenu
            title={task.title}
            onPark={onPark}
            onOpenChange={setParkOpen}
            trigger={({ open, triggerProps }) => (
              <Tooltip content={t("tasks.park.action")} side="top">
                <IconButton {...triggerProps} icon={IconClock} size="sm" label={t("tasks.park.action")} title="" pressed={open} />
              </Tooltip>
            )}
          />
        )}
        <DropdownMenu
          aria-label={t("tasks.menu", { title: task.title })}
          align="end"
          onOpenChange={setMenuOpen}
          items={menu}
          trigger={({ open, triggerProps }) => (
            <IconButton {...triggerProps} icon={IconDotGrid1x3Horizontal} size="sm" label={t("tasks.menu", { title: task.title })} title="" pressed={open} />
          )}
        />
      </span>
    </li>
  );
}

const styles = stylex.create({
  mark: { boxSizing: "border-box", width: 6, height: 6, borderRadius: "50%" },
  tipWrap: { display: "inline-flex" },
});

const MARK = stylex.create({
  blocked: { width: 7, height: 7, backgroundColor: colors.danger },
  yours: { width: 8, height: 8, borderWidth: 1.5, borderStyle: "solid", borderColor: colors.muted, backgroundColor: "transparent" },
  news: { width: 5, height: 5, backgroundColor: colors.muted },
  running: {},
  none: {},
  done: { backgroundColor: colors.faint },
});
