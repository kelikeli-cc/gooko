import { Select as Base } from "@base-ui/react/select";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { UiIcon } from "@/icon";
import { IconChevronDownMedium } from "@/icons/central";
import { colors, layout, shadows } from "@/theme/tokens.stylex";
import { useUi } from "@/uiText";
import { fieldSizes, fieldStyles } from "./field.styles.ts";
import { away, floatingStyles, Glide, Tick } from "./floating.tsx";
import { sx, type XStyle } from "./sx.ts";

export type SelectOption = {
  value: string;
  label: string;
  /** A quiet second line in the list. */
  description?: string;
  icon?: ReactNode;
  disabled?: boolean;
};

export type SelectProps = {
  options: SelectOption[];
  value: string | null;
  onChange: (value: string) => void;
  placeholder?: string;
  size?: "sm" | "md" | "lg";
  disabled?: boolean;
  /** Before the value in the field only, saying what it picks where there is no label (a globe for the language). */
  icon?: ReactNode;
  "aria-label"?: string;
  xstyle?: XStyle;
};

/** Pick one from a list: a field that opens its list under it (above when there's no room), the picked one checked. */
export function Select({ options, value, onChange, placeholder, size = "md", disabled, icon, xstyle, ...rest }: SelectProps) {
  const labels = useUi();
  const picked = options.find((o) => o.value === value);
  const lead = picked?.icon ?? icon;
  const resolvedPlaceholder = placeholder ?? labels.choose;
  return (
    <Base.Root
      value={value}
      onValueChange={(next) => next != null && onChange(next as string)}
      items={options.map((o) => ({ value: o.value, label: o.label }))}
      disabled={disabled}
    >
      <Base.Trigger
        aria-label={rest["aria-label"]}
        className={(s) => sx(fieldStyles.box, fieldSizes[size], styles.trigger, s.open && styles.triggerOpen, disabled && styles.disabled, xstyle)}
      >
        {lead != null && <span {...stylex.props(floatingStyles.icon)}>{lead}</span>}
        <span {...stylex.props(styles.value, !picked && styles.placeholder)}>{picked?.label ?? resolvedPlaceholder}</span>
        <Base.Icon className={(s) => sx(styles.chevron, s.open && styles.chevronOpen)}>
          <UiIcon icon={IconChevronDownMedium} size={16} />
        </Base.Icon>
      </Base.Trigger>
      <Base.Portal className={sx(floatingStyles.layer)}>
        <Base.Positioner alignItemWithTrigger={false} side="bottom" align="start" sideOffset={4} collisionPadding={8} className={sx(floatingStyles.positioner)}>
          <Base.Popup className={(s) => sx(floatingStyles.surface, styles.popup, away(s) && floatingStyles.away)}>
            <Base.List className={sx(floatingStyles.list)}>
              <Glide />
              {options.map((o) => (
                <Base.Item
                  key={o.value}
                  value={o.value}
                  disabled={o.disabled}
                  className={(s) => sx(floatingStyles.item, styles.option, s.selected && floatingStyles.itemChecked, s.disabled && floatingStyles.itemDisabled)}
                >
                  {o.icon != null && <span {...stylex.props(floatingStyles.icon, o.disabled && floatingStyles.iconDisabled)}>{o.icon}</span>}
                  <span {...stylex.props(floatingStyles.label)}>
                    <Base.ItemText className={sx(floatingStyles.text)}>{o.label}</Base.ItemText>
                    {o.description && <span {...stylex.props(floatingStyles.desc)}>{o.description}</span>}
                  </span>
                  <Base.ItemIndicator className={sx(floatingStyles.mark)}>
                    <Tick />
                  </Base.ItemIndicator>
                </Base.Item>
              ))}
            </Base.List>
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}

const styles = stylex.create({
  trigger: {
    width: "100%",
    gap: 8,
    margin: 0,
    borderWidth: 0,
    font: "inherit",
    color: colors.ink,
    textAlign: "start",
    // Not the field's text cursor: a button, so the cursor layer (arrow, or the hand when it is on) decides.
    cursor: null,
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: 2,
  },
  triggerOpen: { boxShadow: { default: shadows.fieldFocus, ":hover": shadows.fieldFocus } },
  disabled: { opacity: 0.55 },
  value: { flex: 1, minWidth: 0, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" },
  placeholder: { color: colors.faint },
  chevron: {
    display: "grid",
    flex: "none",
    placeItems: "center",
    width: 16,
    height: 16,
    marginInlineEnd: -2,
    color: colors.text,
    transitionProperty: "transform",
    transitionDuration: "240ms",
    transitionTimingFunction: layout.ease,
  },
  chevronOpen: { transform: "rotate(180deg)" },
  popup: { minWidth: "var(--anchor-width)", maxWidth: "min(420px, calc(100vw - 16px))", borderRadius: 10 },
  option: { minHeight: 32, paddingBlock: 6, paddingInline: 8, gap: 8, borderRadius: 6 },
});
