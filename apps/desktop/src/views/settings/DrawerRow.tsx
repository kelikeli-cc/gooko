// A row of a settings list with a drawer: a picture, two quiet lines, a few words of what the drawer holds, and the row's
// own controls. A press anywhere but on those opens it. Without a drawer it is the same row, and nothing to press.

import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useId, useState } from "react";
import { IconChevronDownMedium } from "@/icons/central";
import { rowHoverMarker } from "@/theme/markers.stylex";
import { colors, layout } from "@/theme/tokens.stylex";
import { Icon } from "../../icon.tsx";
import { settingsStyles } from "./settings.styles.ts";

interface DrawerRowProps {
  icon: ReactNode;
  /** The name and the line under it (`settingsStyles.label`). */
  label: ReactNode;
  /** Said beside the chevron. */
  meta?: ReactNode;
  controls?: ReactNode;
  divided?: boolean;
  /** The drawer. */
  children?: ReactNode;
}

export function DrawerRow({ icon, label, meta, controls, divided, children }: DrawerRowProps) {
  const [open, setOpen] = useState(false);
  const drawerId = useId();
  const text = <span {...stylex.props(styles.label)}>{label}</span>;
  return (
    <div {...stylex.props(divided && settingsStyles.rowDivider)}>
      <div {...stylex.props(styles.head)}>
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
            <span {...stylex.props(styles.meta)}>{meta}</span>
            <Icon icon={IconChevronDownMedium} size={12} className={stylex.props(styles.chevron, open && styles.chevronOpen).className} />
          </button>
        ) : (
          <div {...stylex.props(styles.trigger)}>
            {icon}
            {text}
          </div>
        )}
        {controls && <span {...stylex.props(settingsStyles.control)}>{controls}</span>}
      </div>
      {children && (
        <div id={drawerId} {...stylex.props(styles.body, open && styles.bodyOpen)} inert={!open}>
          <div {...stylex.props(styles.clip)}>
            <div {...stylex.props(styles.drawer)}>{children}</div>
          </div>
        </div>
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

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

const styles = stylex.create({
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 58,
    paddingTop: 0,
    paddingRight: 14,
    paddingBottom: 0,
    paddingLeft: 0,
  },
  trigger: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingTop: 11,
    paddingRight: 4,
    paddingBottom: 11,
    paddingLeft: 16,
    borderWidth: 0,
    backgroundColor: "transparent",
    textAlign: "left",
    color: "inherit",
  },
  chevron: {
    flexShrink: 0,
    color: {
      default: colors.faint,
      [stylex.when.ancestor(":hover", rowHoverMarker)]: colors.muted,
    },
    transitionProperty: { default: "rotate, color", [REDUCED_MOTION]: "none" },
    transitionDuration: "220ms, 140ms",
    transitionTimingFunction: `${layout.ease}, ease`,
  },
  chevronOpen: {
    rotate: "180deg",
  },
  label: {
    flex: 1,
    minWidth: 0,
  },
  meta: {
    flexShrink: 0,
    minWidth: 76,
    textAlign: "right",
    fontSize: 12,
    lineHeight: "17px",
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  body: {
    display: "grid",
    gridTemplateRows: "0fr",
    opacity: 0,
    transitionProperty: { default: "grid-template-rows, opacity", [REDUCED_MOTION]: "none" },
    transitionDuration: "240ms, 180ms",
    transitionTimingFunction: `${layout.ease}, ease`,
  },
  bodyOpen: {
    gridTemplateRows: "1fr",
    opacity: 1,
  },
  clip: {
    minHeight: 0,
    overflow: "hidden",
  },
  drawer: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
    paddingTop: 2,
    paddingRight: 16,
    paddingBottom: 14,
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
    fontSize: 12,
    color: colors.muted,
  },
});
