// A row of a settings list with its lesser actions in a menu: behind the quiet "···" at its end, and under a right click
// anywhere on the row. What a person came to the row for (a switch, a repair) stays beside it as a button.

import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useState } from "react";
import { IconButton } from "@/components/ui/IconButton";
import { ContextMenu, DropdownMenu, type DropdownMenuItem } from "@/components/ui/Menu";
import type { XStyle } from "@/components/ui/sx";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconDotGrid1x3Horizontal } from "@/icons/central";
import { menuRowMarker } from "@/theme/markers.stylex";
import { colors } from "@/theme/tokens.stylex";
import { useT } from "../../i18n.ts";
import { settingsStyles } from "./settings.styles.ts";

interface MenuRowProps {
  /** Whose menu it is. */
  name: string;
  /** None: a plain row. */
  items: DropdownMenuItem[];
  divided?: boolean;
  disabled?: boolean;
  /** Before the "···". */
  controls?: ReactNode;
  xstyle?: XStyle;
  children: ReactNode;
}

export function MenuRow({ name, items, divided, disabled, controls, xstyle, children }: MenuRowProps) {
  const [held, setHeld] = useState(false);
  const row = (
    <div {...stylex.props(menuRowMarker, settingsStyles.row, divided && settingsStyles.rowDivider, xstyle, held && styles.held)}>
      {children}
      <span {...stylex.props(settingsStyles.control, settingsStyles.controlWrap)}>
        {controls}
        <RowMenu name={name} items={items} disabled={disabled} />
      </span>
    </div>
  );
  if (items.length === 0 || disabled) return row;
  return (
    <ContextMenu aria-label={name} items={items} onOpenChange={setHeld}>
      {row}
    </ContextMenu>
  );
}

/** The "···" alone, for a row laid out in another way: under `menuRowMarker` it darkens with the pointer on the row. */
export function RowMenu({ name, items, disabled }: Pick<MenuRowProps, "name" | "items" | "disabled">) {
  const t = useT();
  if (items.length === 0) return null;
  return (
    <DropdownMenu
      aria-label={name}
      align="end"
      disabled={disabled}
      items={items}
      trigger={({ open, triggerProps }) => (
        <Tooltip content={t("session.more")} side="bottom">
          <IconButton
            icon={IconDotGrid1x3Horizontal}
            size="sm"
            label={t("session.more")}
            title=""
            {...triggerProps}
            xstyle={[styles.more, open && styles.moreOpen]}
          />
        </Tooltip>
      )}
    />
  );
}

const styles = stylex.create({
  held: { backgroundColor: colors.hover },
  more: {
    color: {
      default: colors.faint,
      ":hover:not(:disabled)": colors.ink,
      ":focus-visible": colors.ink,
      [stylex.when.ancestor(":hover", menuRowMarker)]: colors.muted,
      "@media (hover: none)": colors.muted,
    },
  },
  moreOpen: { color: colors.ink },
});
