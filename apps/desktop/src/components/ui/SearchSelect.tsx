import { Combobox as Base } from "@base-ui/react/combobox";
import * as stylex from "@stylexjs/stylex";
import { useMemo, useState } from "react";
import { Icon } from "@/icon";
import { IconChevronDownMedium, IconMagnifyingGlass } from "@/icons/central";
import { colors, fontSize, layout, lineHeight, motion, radii } from "@/theme/tokens.stylex";
import { useUi } from "@/uiText";
import type { FieldControlProps } from "./Field.tsx";
import { fieldSizes, fieldStyles, fieldTrigger } from "./field.styles.ts";
import { away, floatingStyles, Glide, Tick } from "./floating.tsx";
import type { SelectOption } from "./Select.tsx";
import { sx, type XStyle } from "./sx.ts";

export type SearchSelectProps = FieldControlProps & {
  /** Options of one `group` follow each other, under its name. */
  options: readonly (SelectOption & { readonly group?: string })[];
  value: string | null;
  onChange: (value: string) => void;
  placeholder?: string;
  searchPlaceholder: string;
  /** What the list says when nothing matches. */
  emptyText: string;
  size?: "sm" | "md" | "lg";
  disabled?: boolean;
  "aria-label"?: string;
  xstyle?: XStyle;
};

/** Every word somewhere in its name, second line or value (a model by its provider or id). */
const matches = (option: SelectOption, query: string): boolean => {
  const text = `${option.label} ${option.description ?? ""} ${option.value}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
};

/** A `Select` for a list too long to read through: the same field, its list with a search field on top. */
export function SearchSelect({
  options,
  value,
  onChange,
  placeholder,
  searchPlaceholder,
  emptyText,
  size = "md",
  disabled,
  xstyle,
  ...rest
}: SearchSelectProps) {
  const labels = useUi();
  const [open, setOpen] = useState(false);
  const groups = useMemo(() => {
    const all: { value: string; items: SelectOption[] }[] = [];
    for (const { group = "", ...option } of options) {
      const last = all.at(-1);
      if (last?.value === group) last.items.push(option);
      else all.push({ value: group, items: [option] });
    }
    return all;
  }, [options]);
  const picked = options.find((o) => o.value === value) ?? null;
  return (
    <Base.Root
      items={groups}
      value={picked}
      onValueChange={(next: SelectOption | null) => next && onChange(next.value)}
      isItemEqualToValue={(a: SelectOption | null, b: SelectOption | null) => a?.value === b?.value}
      filter={matches}
      disabled={disabled}
      open={open}
      onOpenChange={setOpen}
      autoHighlight
    >
      <Base.Trigger
        {...rest}
        className={(s) => sx(fieldStyles.box, fieldSizes[size], fieldTrigger.box, s.open && fieldTrigger.open, disabled && fieldStyles.disabled, xstyle)}
      >
        <span {...stylex.props(fieldTrigger.value, !picked && fieldTrigger.placeholder)}>{picked?.label ?? placeholder ?? labels.choose}</span>
        <Base.Icon className={sx(styles.chevron, open && styles.chevronOpen)}>
          <Icon icon={IconChevronDownMedium} size={12} />
        </Base.Icon>
      </Base.Trigger>
      <Base.Portal className={sx(floatingStyles.layer)}>
        <Base.Positioner side="bottom" align="start" sideOffset={4} collisionPadding={8} className={sx(floatingStyles.positioner)}>
          <Base.Popup
            aria-label={rest["aria-label"] ?? searchPlaceholder}
            className={(s) => sx(floatingStyles.surface, styles.popup, away(s) && floatingStyles.away)}
          >
            <div {...stylex.props(styles.search)}>
              <span {...stylex.props(floatingStyles.icon, styles.searchIcon)}>
                <Icon icon={IconMagnifyingGlass} />
              </span>
              <Base.Input aria-label={searchPlaceholder} placeholder={searchPlaceholder} className={sx(fieldStyles.input)} />
            </div>
            <Base.Empty className={sx(styles.empty)}>{emptyText}</Base.Empty>
            <Base.List className={sx(floatingStyles.list)}>
              <Glide />
              <Base.Collection>
                {(group: (typeof groups)[number]) => (
                  <Base.Group key={group.value} items={group.items} className={sx(styles.group)}>
                    {group.value && <Base.GroupLabel className={sx(floatingStyles.title, styles.groupName)}>{group.value}</Base.GroupLabel>}
                    <Base.Collection>
                      {(o: SelectOption) => (
                        <Base.Item
                          key={o.value}
                          value={o}
                          disabled={o.disabled}
                          className={(s) =>
                            sx(floatingStyles.item, styles.option, s.selected && floatingStyles.itemChecked, s.disabled && floatingStyles.itemDisabled)
                          }
                        >
                          <span {...stylex.props(floatingStyles.label)}>
                            <span {...stylex.props(floatingStyles.text)}>{o.label}</span>
                            {o.description && <span {...stylex.props(floatingStyles.desc)}>{o.description}</span>}
                          </span>
                          <Base.ItemIndicator className={sx(floatingStyles.mark)}>
                            <Tick />
                          </Base.ItemIndicator>
                        </Base.Item>
                      )}
                    </Base.Collection>
                  </Base.Group>
                )}
              </Base.Collection>
            </Base.List>
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}

const styles = stylex.create({
  chevron: {
    display: "grid",
    flex: "none",
    placeItems: "center",
    width: 16,
    height: 16,
    marginInlineEnd: -2,
    color: colors.text,
    transitionProperty: "transform",
    transitionDuration: motion.panel,
    transitionTimingFunction: layout.ease,
  },
  chevronOpen: { transform: "rotate(180deg)" },
  // Its height stays while the search narrows the list, so the list does not jump about under the field.
  popup: { width: "var(--anchor-width)", maxWidth: "calc(100vw - 16px)", height: "min(320px, var(--available-height))", borderRadius: radii.md },
  search: {
    display: "flex",
    alignItems: "center",
    flex: "none",
    gap: 8,
    height: 32,
    marginBottom: 4,
    // To the popup's edges, whose padding is 4.
    marginInline: -4,
    paddingInline: 12,
    borderBottomWidth: "0.5px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.line,
  },
  searchIcon: { color: colors.muted },
  group: { display: "grid", gap: 2, minWidth: 0 },
  groupName: { paddingInline: 8 },
  option: { minHeight: 32, paddingBlock: 6, paddingInline: 8, gap: 8, borderRadius: 6 },
  empty: { paddingBlock: { default: 0, ":not(:empty)": 6 }, paddingInline: 8, fontSize: fontSize.small, lineHeight: lineHeight.small, color: colors.muted },
});
