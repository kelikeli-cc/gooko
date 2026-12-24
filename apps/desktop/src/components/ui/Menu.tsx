import { ContextMenu as BaseContext } from "@base-ui/react/context-menu";
import { Menu } from "@base-ui/react/menu";
import type { BaseUIEvent } from "@base-ui/react/types";
import * as stylex from "@stylexjs/stylex";
import { type ComponentPropsWithRef, type ReactElement, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Icon } from "@/icon";
import { IconChevronRightMedium } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import { away, floatingStyles, Glide, Tick } from "./floating.tsx";
import { Glyph, type GlyphSource } from "./glyph.tsx";
import { sx } from "./sx.ts";

// Menus: a dropdown on a trigger (DropdownMenu) and the right-click menu of an area (ContextMenu). Both take a plain
// list of items; Base UI does the keyboard, focus, type-ahead, dismissal and placement.

export type MenuItem = {
  label: string;
  /** A second line in a lighter color. */
  description?: string;
  icon?: GlyphSource;
  /** Shows a check: the item is a choice. */
  checked?: boolean;
  /** One of a set (radio, the default) or on/off on its own (checkbox). */
  type?: "radio" | "checkbox";
  /** Red text and icon (Delete). */
  danger?: boolean;
  /** A shortcut shown at the end ("⌘C"); wire the keys up elsewhere. */
  shortcut?: string;
  /** A line above this item. */
  divider?: boolean;
  disabled?: boolean;
  /** The menu stays open after a pick (ticking several). */
  keepOpen?: boolean;
  onSelect?: () => void;
  /** Opens a menu of these beside it instead of doing something itself. */
  items?: MenuItem[];
  /** What the row turns into while Option is held, as in the Finder's menus: for something rarely needed. */
  option?: MenuItem;
};
export type DropdownMenuItem = MenuItem;
export type ContextMenuItem = MenuItem;

/** Whether Option is down while a menu is open: as the click that opened it says, then as the key goes down and up. */
function useOptionKey(onOpenChange: ((open: boolean) => void) | undefined) {
  const [open, setOpen] = useState(false);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!open) return;
    const read = (e: KeyboardEvent) => setHeld(e.altKey);
    const release = () => setHeld(false);
    window.addEventListener("keydown", read, true);
    window.addEventListener("keyup", read, true);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", read, true);
      window.removeEventListener("keyup", read, true);
      window.removeEventListener("blur", release);
    };
  }, [open]);
  return {
    held,
    onOpenChange: (next: boolean, { event }: { event: Event }) => {
      setOpen(next);
      // Not when it closes: the row picked would change its words as it fades.
      if (next) setHeld("altKey" in event && event.altKey === true);
      onOpenChange?.(next);
    },
  };
}

function Items({ items, hover = false, optionHeld }: { items: MenuItem[]; hover?: boolean; optionHeld: boolean }) {
  return items.map((usual, i) => {
    const item = (optionHeld && usual.option) || usual;
    // Of the usual row, so the highlight stays on it when Option changes what it does.
    const key = `${i}:${usual.label}`;
    const body = (
      <>
        {item.icon != null && (
          <span {...stylex.props(floatingStyles.icon, item.danger && floatingStyles.iconDanger, item.disabled && floatingStyles.iconDisabled)}>
            <Glyph icon={item.icon} size={16} />
          </span>
        )}
        <span {...stylex.props(floatingStyles.label)}>
          <span {...stylex.props(floatingStyles.text)}>{item.label}</span>
          {item.description && <span {...stylex.props(floatingStyles.desc)}>{item.description}</span>}
        </span>
        {item.shortcut && <kbd {...stylex.props(floatingStyles.trailing)}>{item.shortcut}</kbd>}
      </>
    );
    const rowClass = (on = false) =>
      sx(
        floatingStyles.item,
        item.description != null && floatingStyles.itemRich,
        item.danger && floatingStyles.itemDanger,
        item.disabled && floatingStyles.itemDisabled,
        on && floatingStyles.itemChecked,
        hover && !item.disabled && styles.hover,
      );
    const row = item.items ? (
      <Menu.SubmenuRoot key={key} disabled={item.disabled}>
        <Menu.SubmenuTrigger className={rowClass()}>
          {body}
          <span {...stylex.props(floatingStyles.more)}>
            <Icon icon={IconChevronRightMedium} size={12} />
          </span>
        </Menu.SubmenuTrigger>
        <Menu.Portal className={sx(floatingStyles.layer)}>
          <Menu.Positioner sideOffset={4} alignOffset={-4} collisionPadding={8} className={sx(floatingStyles.positioner)}>
            <Panel items={item.items} label={item.label} optionHeld={optionHeld} />
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.SubmenuRoot>
    ) : item.checked === undefined ? (
      <Menu.Item
        key={key}
        disabled={item.disabled}
        closeOnClick={!item.keepOpen}
        onClick={item.onSelect}
        data-danger={item.danger || undefined}
        className={rowClass()}
      >
        {body}
      </Menu.Item>
    ) : (
      <Menu.CheckboxItem
        key={key}
        role={item.type === "checkbox" ? "menuitemcheckbox" : "menuitemradio"}
        checked={item.checked}
        disabled={item.disabled}
        closeOnClick={!item.keepOpen}
        onCheckedChange={() => item.onSelect?.()}
        data-danger={item.danger || undefined}
        className={rowClass(item.checked)}
      >
        {body}
        <Menu.CheckboxItemIndicator className={sx(floatingStyles.mark)}>
          <Tick />
        </Menu.CheckboxItemIndicator>
      </Menu.CheckboxItem>
    );
    return usual.divider && i > 0 ? [<Menu.Separator key={`${key}:sep`} className={sx(floatingStyles.separator)} />, row] : row;
  });
}

const isDanger = (row: HTMLElement) => row.hasAttribute("data-danger");

/** Keyboard handler for a search field inside `DropdownMenu`'s `header`: keeps typing/IME out of menu type-ahead and hands ArrowDown/Enter to the first enabled item. */
export function onMenuSearchKeyDown(radioOnly = false) {
  return (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") return;
    // Stop propagation before checking IME composition so CJK composition keys never trigger Base UI type-ahead.
    e.stopPropagation();
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    const menu = e.currentTarget.closest<HTMLElement>("[data-menu]");
    const selector = radioOnly ? "[role='menuitemradio']:not([aria-disabled='true'])" : "[role^='menuitem']:not([aria-disabled='true'])";
    if (e.key === "ArrowDown") {
      e.preventDefault();
      menu?.querySelector<HTMLElement>(selector)?.focus();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      menu?.querySelector<HTMLElement>(selector)?.click();
    }
  };
}

/** Keeps typing inside a menu header input (search, branch, date) from bubbling to Base UI's menu type-ahead. */
function shieldHeaderInput(e: ReactKeyboardEvent<HTMLDivElement>) {
  if (e.key === "Escape") return;
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) e.stopPropagation();
}

type PanelProps = {
  items: MenuItem[];
  optionHeld: boolean;
  title?: string;
  header?: ReactNode;
  empty?: ReactNode;
  width?: number | string;
  tallHeader?: number;
  label?: string;
};

function Panel({ items, optionHeld, title, header, empty, width, tallHeader, label }: PanelProps) {
  const popup = useRef<HTMLDivElement>(null);
  // A header's field (a search) takes the focus on opening, so typing filters; Base UI would put it on the list.
  const hasHeader = header != null;
  useEffect(() => {
    if (!hasHeader) return;
    const frame = requestAnimationFrame(() => {
      const fields = popup.current?.querySelectorAll<HTMLElement>("input, textarea") ?? [];
      [...fields].find((el) => !el.closest("[role='menu']"))?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [hasHeader]);
  return (
    <Menu.Popup
      // What the app looks for to tell a menu is open (the menu role sits on the list inside).
      ref={popup}
      data-menu=""
      className={(s) => sx(floatingStyles.surface, hasHeader && styles.withHeader, away(s) && floatingStyles.away)}
      style={{
        ...(width != null ? { width, maxWidth: "calc(100vw - 16px)" } : {}),
        // Never more than half the window: one side of the trigger always has that much.
        ...(tallHeader != null ? { minHeight: `min(${tallHeader}px, calc(50vh - 40px))` } : {}),
      }}
    >
      {title && <span {...stylex.props(floatingStyles.title)}>{title}</span>}
      {header != null && (
        // biome-ignore lint/a11y/noStaticElementInteractions: shields header inputs from Base UI menu type-ahead
        <div onKeyDown={shieldHeaderInput}>{header}</div>
      )}
      {/* The menu role is on the list, so a header (a search field) isn't inside a menu. */}
      <Menu.List aria-label={label ?? title} className={sx(floatingStyles.list, hasHeader && styles.listUnderHeader)}>
        <Glide danger={isDanger} />
        {items.length === 0 && empty != null ? (
          <span {...stylex.props(floatingStyles.empty)}>{empty}</span>
        ) : (
          <Items items={items} hover={tallHeader != null} optionHeld={optionHeld} />
        )}
      </Menu.List>
    </Menu.Popup>
  );
}

export type DropdownMenuProps = {
  /** Draws the trigger: spread `triggerProps` (they carry the ref and the handlers) on a button. */
  trigger: (props: { open: boolean; triggerProps: ComponentPropsWithRef<"button"> }) => ReactNode;
  items: MenuItem[];
  align?: "start" | "end";
  side?: "bottom" | "top";
  /** A small heading above the items. */
  title?: string;
  /** Anything above the items (a search field). */
  header?: ReactNode;
  onOpenChange?: (open: boolean) => void;
  width?: number | string;
  /**
   * The menu's height while its header holds something to work in (a calendar, a time). It then moves to the side of the
   * trigger that has room for it, and the pointer passing over an item leaves the focus where the person is typing.
   */
  tallHeader?: number;
  /** Shown when there are no items. */
  empty?: ReactNode;
  /** The trigger doesn't open it (set this, not the button's own `disabled`, which `triggerProps` overrides). */
  disabled?: boolean;
  "aria-label"?: string;
};

export function DropdownMenu({
  trigger,
  items,
  align = "start",
  side = "bottom",
  title,
  header,
  onOpenChange,
  width,
  tallHeader,
  empty,
  disabled,
  ...rest
}: DropdownMenuProps) {
  const option = useOptionKey(onOpenChange);
  return (
    <Menu.Root disabled={disabled} highlightItemOnHover={tallHeader == null} onOpenChange={option.onOpenChange}>
      <Menu.Trigger render={(props, state) => trigger({ open: state.open, triggerProps: props as ComponentPropsWithRef<"button"> }) as ReactElement} />
      <Menu.Portal className={sx(floatingStyles.layer)}>
        <Menu.Positioner side={side} align={align} sideOffset={6} collisionPadding={8} className={sx(floatingStyles.positioner)}>
          <Panel
            items={items}
            optionHeld={option.held}
            title={title}
            header={header}
            empty={empty}
            width={width}
            tallHeader={tallHeader}
            label={rest["aria-label"]}
          />
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

export type ContextMenuProps = {
  /** The area it opens on: one element that takes a ref and spreads the props it is given. */
  children: ReactElement;
  /** The items, or a function that builds them for the element under the pointer. No items: it doesn't open. */
  items: MenuItem[] | ((target: HTMLElement) => MenuItem[]);
  title?: string;
  "aria-label"?: string;
  onOpenChange?: (open: boolean) => void;
  width?: number | string;
};

export function ContextMenu({ children, items, title, onOpenChange, width, ...rest }: ContextMenuProps) {
  const [shown, setShown] = useState<MenuItem[]>([]);
  const option = useOptionKey(onOpenChange);
  return (
    <BaseContext.Root onOpenChange={option.onOpenChange}>
      <BaseContext.Trigger
        render={children}
        onContextMenu={(e) => {
          const next = typeof items === "function" ? items(e.target as HTMLElement) : items;
          // Nothing to offer here: let an enclosing menu (or nothing) take the click.
          if (next.length === 0) (e as BaseUIEvent<typeof e>).preventBaseUIHandler();
          else setShown(next);
        }}
      />
      <BaseContext.Portal className={sx(floatingStyles.layer)}>
        <BaseContext.Positioner collisionPadding={8} className={sx(floatingStyles.positioner)}>
          <Panel items={typeof items === "function" ? shown : items} optionHeld={option.held} title={title} width={width} label={rest["aria-label"]} />
        </BaseContext.Positioner>
      </BaseContext.Portal>
    </BaseContext.Root>
  );
}

const styles = stylex.create({
  // Where the pointer does not move the highlight (`tallHeader`).
  hover: { backgroundColor: { default: null, ":hover": colors.hover } },
  // Its rows scroll under a header; where a tall header (a calendar) leaves them no room, the header does, and they stay in sight.
  withHeader: { overflowY: "auto", scrollbarWidth: "thin" },
  listUnderHeader: {
    position: "sticky",
    bottom: 0,
    minHeight: 36,
    backgroundColor: colors.popover,
    // Over the padding under it, where what scrolls by would show.
    boxShadow: `0 4px 0 ${colors.popover}`,
  },
});
