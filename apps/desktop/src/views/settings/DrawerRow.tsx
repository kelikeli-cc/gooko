// A row of a settings list with a drawer: a picture, two quiet lines, a few words of what the drawer holds, and the row's
// own controls. A press anywhere but on those opens it. Without a drawer it is the same row, and nothing to press.

import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useId, useState } from "react";
import { Fold, FoldChevron } from "@/components/ui/Fold";
import { ContextMenu, type DropdownMenuItem } from "@/components/ui/Menu";
import { menuRowMarker, rowHoverMarker } from "@/theme/markers.stylex";
import { colors, focusRing, fontSize, lineHeight } from "@/theme/tokens.stylex";
import { settingsStyles } from "./settings.styles.ts";

interface DrawerRowProps {
  icon: ReactNode;
  /** The name and the line under it (`settingsStyles.label`). */
  label: ReactNode;
  /** Said beside the chevron. */
  meta?: ReactNode;
  controls?: ReactNode;
  /** Under a right click too; its “···” (`RowMenu`) is among the controls. */
  menu?: { name: string; items: DropdownMenuItem[] };
  divided?: boolean;
  /** The drawer. */
  children?: ReactNode;
}

export function DrawerRow({ icon, label, meta, controls, menu, divided, children }: DrawerRowProps) {
  const [open, setOpen] = useState(false);
  const [held, setHeld] = useState(false);
  const drawerId = useId();
  const text = <span {...stylex.props(styles.label)}>{label}</span>;
  const head = (
    <div {...stylex.props(menuRowMarker, styles.head, held && styles.held)}>
      {children ? (
        <button
          type="button"
          {...stylex.props(styles.trigger, rowHoverMarker)}
          aria-expanded={open}
          aria-controls={drawerId}
          onClick={() => setOpen((v) => !v)}
        >
          {icon}
          {text}
          {meta && <span {...stylex.props(styles.meta)}>{meta}</span>}
          <FoldChevron open={open} down xstyle={styles.chevron} />
        </button>
      ) : (
        <div {...stylex.props(styles.trigger)}>
          {icon}
          {text}
        </div>
      )}
      {controls && <span {...stylex.props(settingsStyles.control)}>{controls}</span>}
    </div>
  );
  return (
    <div {...stylex.props(divided && settingsStyles.rowDivider)}>
      {menu && menu.items.length > 0 ? (
        <ContextMenu aria-label={menu.name} items={menu.items} onOpenChange={setHeld}>
          {head}
        </ContextMenu>
      ) : (
        head
      )}
      {children && (
        <Fold id={drawerId} open={open}>
          <div {...stylex.props(styles.drawer)}>{children}</div>
        </Fold>
      )}
    </div>
  );
}

/** One line of the drawer: what it is, and its value or control. */
export function DrawerSetting({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div {...stylex.props(styles.setting)}>
      <span {...stylex.props(styles.settingLabel)}>{label}</span>
      {children}
    </div>
  );
}

const styles = stylex.create({
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 60,
    paddingTop: 0,
    paddingRight: 16,
    paddingBottom: 0,
    paddingLeft: 0,
  },
  held: { backgroundColor: colors.hover },
  trigger: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingTop: 12,
    paddingRight: 4,
    paddingBottom: 12,
    paddingLeft: 16,
    borderWidth: 0,
    backgroundColor: "transparent",
    outlineOffset: focusRing.inside,
    textAlign: "left",
    color: "inherit",
  },
  chevron: {
    color: {
      default: colors.faint,
      [stylex.when.ancestor(":hover", rowHoverMarker)]: colors.muted,
    },
  },
  label: {
    flex: 1,
    minWidth: 0,
  },
  meta: {
    flexShrink: 0,
    minWidth: 76,
    textAlign: "right",
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  drawer: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
    paddingTop: 2,
    paddingRight: 16,
    paddingBottom: 16,
    paddingLeft: 16,
  },
  setting: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
  },
  settingLabel: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
});
