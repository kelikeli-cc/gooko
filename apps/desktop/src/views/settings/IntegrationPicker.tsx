// Choosing a model provider to sign in to (inside ModelLoginDialog): a searchable list on the left, signed-in ones
// first; the picked one, which points to the right, there with what signing in gives and its ways in. ↑ ↓ move from the search field,
// Enter takes the first way in.

import * as stylex from "@stylexjs/stylex";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Kbd } from "@/components/ui/Kbd";
import { IconCheckmark1, IconChevronRightMedium, IconMagnifyingGlass } from "@/icons/central";
import { colors, radii, shadows } from "@/theme/tokens.stylex";
import { ProviderMark } from "../../components/ProviderMark.tsx";
import { Icon } from "../../icon.tsx";

export type ProviderChoice = {
  id: string;
  name: string;
  /** Under the name in the list, e.g. the plan. */
  plan: string;
  /** Under the name on the right: how it signs in. */
  kind: string;
  description: string;
  /** The ways in, ticked off on the right. */
  ways: string[];
  connected: boolean;
};

export type IntegrationPickerText = {
  search: string;
  connected: string;
  available: string;
  count: (count: number, total: number) => string;
  move: string;
  enter: string;
  empty: string;
};

export function IntegrationPicker({
  items,
  appName,
  appIcon,
  initial,
  primary,
  secondary,
  text,
}: {
  items: ProviderChoice[];
  appName: string;
  appIcon: ReactNode;
  /** Picked at the start (the one picked last time). */
  initial?: string;
  primary: (item: ProviderChoice) => { label: string; onClick: () => void };
  secondary: (item: ProviderChoice) => { label: string; onClick: () => void } | undefined;
  text: IntegrationPickerText;
}) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState(initial ?? items[0]?.id);
  const list = useRef<HTMLDivElement>(null);
  const uid = useId();
  const optionId = (id: string) => `${uid}-${id}`;

  const shown = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    const hits = q ? items.filter((i) => `${i.name} ${i.plan}`.toLocaleLowerCase().includes(q)) : items;
    return [...hits.filter((i) => i.connected), ...hits.filter((i) => !i.connected)];
  }, [items, query]);
  const current = shown.find((i) => i.id === picked) ?? shown[0];

  useEffect(() => {
    if (current) list.current?.querySelector(`[data-id="${CSS.escape(current.id)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const at = current ? shown.indexOf(current) : -1;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = shown[Math.min(shown.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)))];
      if (next) setPicked(next.id);
    } else if (e.key === "Enter" && current) {
      e.preventDefault();
      primary(current).onClick();
    }
  };

  const group = (connected: boolean) => {
    const rows = shown.filter((i) => i.connected === connected);
    if (!rows.length) return null;
    return (
      // biome-ignore lint/a11y/useSemanticElements: a group of options inside a listbox
      <div role="group" aria-label={connected ? text.connected : text.available}>
        <div aria-hidden="true" {...stylex.props(styles.groupLabel)}>
          {connected ? text.connected : text.available}
        </div>
        {rows.map((item) => (
          // biome-ignore lint/a11y/useKeyWithClickEvents: the search field moves through the list
          <div
            key={item.id}
            id={optionId(item.id)}
            role="option"
            tabIndex={-1}
            aria-selected={item.id === current?.id}
            data-id={item.id}
            {...stylex.props(styles.row, item.id === current?.id && styles.rowOn)}
            // The focus stays in the search field, which has the arrow keys and Enter.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPicked(item.id)}
          >
            <span {...stylex.props(styles.tile, styles.tileSmall)}>
              <ProviderMark provider={item.id} size={16} />
            </span>
            <span {...stylex.props(styles.rowText)}>
              <span {...stylex.props(styles.rowName, item.id === current?.id && styles.rowNameOn)}>{item.name}</span>
              <span {...stylex.props(styles.rowPlan)}>{item.plan}</span>
            </span>
            {item.id === current?.id && <Icon icon={IconChevronRightMedium} size={14} className={stylex.props(styles.rowPoint).className} />}
          </div>
        ))}
      </div>
    );
  };

  const second = current ? secondary(current) : undefined;
  const first = current ? primary(current) : undefined;
  const connectedCount = items.filter((i) => i.connected).length;

  return (
    <div {...stylex.props(styles.picker)}>
      <label {...stylex.props(styles.search)}>
        <Icon icon={IconMagnifyingGlass} size={16} />
        <input
          data-autofocus=""
          type="search"
          value={query}
          placeholder={text.search}
          aria-label={text.search}
          role="combobox"
          aria-expanded="true"
          aria-controls={`${uid}-list`}
          aria-activedescendant={current ? optionId(current.id) : undefined}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          {...stylex.props(styles.searchInput)}
        />
      </label>
      <div {...stylex.props(styles.split)}>
        <div id={`${uid}-list`} ref={list} role="listbox" aria-label={text.search} {...stylex.props(styles.list)}>
          {shown.length ? (
            <>
              {group(true)}
              {group(false)}
            </>
          ) : (
            <p {...stylex.props(styles.empty)}>{text.empty}</p>
          )}
        </div>
        {current && first && (
          <section aria-label={current.name} {...stylex.props(styles.detail)}>
            <div aria-hidden="true" {...stylex.props(styles.hero)}>
              <span {...stylex.props(styles.ring, styles.ringOuter)} />
              <span {...stylex.props(styles.ring, styles.ringInner)} />
              <span {...stylex.props(styles.tile, styles.tileLarge, styles.appTile)}>{appIcon}</span>
              <span {...stylex.props(styles.swap)}>⇄</span>
              <span {...stylex.props(styles.tile, styles.tileLarge)}>
                <ProviderMark provider={current.id} size={30} />
              </span>
            </div>
            <div {...stylex.props(styles.detailBody)}>
              <h3 {...stylex.props(styles.detailTitle)}>
                {appName} + {current.name}
              </h3>
              <div {...stylex.props(styles.kindRow)}>
                <span>{current.kind}</span>
                {current.connected && <span {...stylex.props(styles.tag)}>{text.connected}</span>}
              </div>
              <p {...stylex.props(styles.description)}>{current.description}</p>
              <ul {...stylex.props(styles.ways)}>
                {current.ways.map((way) => (
                  <li key={way} {...stylex.props(styles.way)}>
                    <Icon icon={IconCheckmark1} size={14} />
                    {way}
                  </li>
                ))}
              </ul>
            </div>
            <div {...stylex.props(styles.actions)}>
              <Button onClick={first.onClick}>{first.label}</Button>
              {second && (
                <Button variant="secondary" onClick={second.onClick}>
                  {second.label}
                </Button>
              )}
            </div>
          </section>
        )}
      </div>
      <div {...stylex.props(styles.foot)}>
        <span {...stylex.props(styles.count)}>
          <span aria-hidden="true" {...stylex.props(styles.dot)} />
          {text.count(connectedCount, items.length)}
        </span>
        <span aria-hidden="true" {...stylex.props(styles.hints)}>
          <Kbd keys={["↑", "↓"]} />
          {text.move}
          <Kbd keys="↵" />
          {text.enter}
        </span>
      </div>
    </div>
  );
}

/** Seven providers and the start of the next, which says there are more; a short window takes from it. */
const LIST_HEIGHT = 428;

const styles = stylex.create({
  picker: { display: "flex", flexDirection: "column", flex: "1 1 auto", minWidth: 0, minHeight: 0 },
  search: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: 12,
    height: 48,
    paddingInline: 20,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.line,
    color: colors.muted,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    height: "100%",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.ink,
    font: "inherit",
    fontSize: 14,
    outline: "none",
    "::placeholder": { color: colors.faint },
    "::-webkit-search-cancel-button": { display: "none" },
  },
  split: { display: "grid", gridTemplateColumns: "264px minmax(0, 1fr)", flexGrow: 0, flexShrink: 1, flexBasis: LIST_HEIGHT, minHeight: 0 },
  list: { minHeight: 0, overflowY: "auto", padding: 8, borderRightWidth: 1, borderRightStyle: "solid", borderRightColor: colors.line, scrollbarWidth: "thin" },
  groupLabel: { paddingTop: 10, paddingBottom: 6, paddingInline: 12, fontSize: 11.5, fontWeight: 500, color: colors.muted },
  row: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    paddingBlock: 8,
    paddingInline: 12,
    borderRadius: radii.sm,
    // Much fainter than the picked row: passing over a row picks nothing.
    backgroundColor: { default: "transparent", ":hover": `color-mix(in srgb, ${colors.strong} 2.5%, transparent)` },
    userSelect: "none",
  },
  rowOn: { backgroundColor: { default: colors.select, ":hover": colors.select } },
  rowText: { display: "grid", flex: 1, minWidth: 0 },
  rowName: { overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis", fontSize: 13, lineHeight: "18px", color: colors.ink },
  rowNameOn: { fontWeight: 500, color: colors.strong },
  rowPoint: { flexShrink: 0, color: colors.muted },
  rowPlan: { overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis", fontSize: 12, lineHeight: "18px", color: colors.muted },
  tile: {
    display: "grid",
    flex: "none",
    placeItems: "center",
    backgroundColor: colors.card,
    boxShadow: shadows.control,
    color: colors.strong,
  },
  tileSmall: { width: 28, height: 28, borderRadius: 7 },
  tileLarge: { position: "relative", width: 44, height: 44, borderRadius: 10, overflow: "hidden" },
  appTile: { backgroundColor: "transparent", boxShadow: "none" },
  detail: { display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0, overflowY: "auto", padding: 12, scrollbarWidth: "thin" },
  hero: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 20,
    flexShrink: 0,
    // In a short window it gives its room to the buttons under it.
    height: { default: 136, "@media (max-height: 660px)": 88 },
    overflow: "hidden",
    borderRadius: radii.md,
    backgroundColor: colors.tray,
  },
  ring: {
    position: "absolute",
    top: "50%",
    left: "50%",
    borderRadius: "50%",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.line,
    transform: "translate(-50%, -50%)",
  },
  ringOuter: { width: 248, height: 248 },
  ringInner: { width: 144, height: 144 },
  swap: { position: "relative", fontSize: 16, color: colors.text },
  detailBody: { display: "grid", gap: 4, paddingTop: 20, paddingInline: 8, paddingBottom: 16, alignContent: "start" },
  detailTitle: { margin: 0, fontSize: 14, fontWeight: 500, lineHeight: "22px", color: colors.strong },
  kindRow: { display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, color: colors.muted },
  tag: { paddingInline: 6, borderRadius: radii.xs, backgroundColor: colors.tray, fontSize: 12, lineHeight: "18px", color: colors.text },
  description: { marginTop: 12, marginBottom: 8, fontSize: 13, lineHeight: "20px", color: colors.text },
  ways: { display: "grid", gap: 8, margin: 0, padding: 0, listStyle: "none" },
  way: { display: "flex", alignItems: "center", gap: 10, fontSize: 13, lineHeight: "20px", color: colors.muted },
  actions: { display: "flex", flexWrap: "wrap", gap: 8, marginTop: "auto", paddingInline: 8, paddingBottom: 8 },
  empty: { margin: 0, paddingBlock: 24, textAlign: "center", fontSize: 12.5, color: colors.muted },
  foot: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    height: 44,
    paddingInline: 20,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.line,
    fontSize: 12.5,
    color: colors.muted,
  },
  count: { display: "inline-flex", alignItems: "center", gap: 8 },
  dot: { width: 6, height: 6, borderRadius: "50%", backgroundColor: colors.ok },
  hints: { display: "inline-flex", alignItems: "center", gap: 6 },
});
