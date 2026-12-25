// Choosing a model provider to sign in to (inside ModelLoginDialog): a searchable list on the left, signed-in ones
// first; the picked one, which points to the right, there with its ways in as buttons. ↑ ↓ move from the search field,
// Enter takes the first way in.

import * as stylex from "@stylexjs/stylex";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { fieldStyles } from "@/components/ui/field.styles";
import { Kbd } from "@/components/ui/Kbd";
import { IconChevronRightMedium, IconMagnifyingGlass } from "@/icons/central";
import { colors, radii, shadows } from "@/theme/tokens.stylex";
import { ProviderMark } from "../../components/ProviderMark.tsx";
import { Icon } from "../../icon.tsx";

export type ProviderChoice = {
  id: string;
  name: string;
  /** Under the name in the list, e.g. the plan. */
  plan: string;
  description: string;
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
  initial,
  primary,
  secondary,
  text,
}: {
  items: ProviderChoice[];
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
              <span {...stylex.props(styles.rowName)}>{item.name}</span>
              <span {...stylex.props(styles.rowPlan)}>{item.plan}</span>
            </span>
            {item.id === current?.id && <Icon icon={IconChevronRightMedium} size={12} className={stylex.props(styles.rowPoint).className} />}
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
        <Icon icon={IconMagnifyingGlass} />
        <input
          data-autofocus=""
          type="search"
          value={query}
          placeholder={text.search}
          aria-label={text.search}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={`${uid}-list`}
          aria-activedescendant={current ? optionId(current.id) : undefined}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          {...stylex.props(styles.searchInput)}
        />
      </label>
      {/* The focus stays in the field, so an empty list has to say so itself. */}
      <div role="status" {...stylex.props(fieldStyles.sr)}>
        {shown.length ? "" : text.empty}
      </div>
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
            <span aria-hidden="true" {...stylex.props(styles.tile, styles.tileLarge)}>
              <ProviderMark provider={current.id} size={28} />
            </span>
            <h3 {...stylex.props(styles.detailTitle)}>
              {current.name}
              {current.connected && <span {...stylex.props(styles.tag)}>{text.connected}</span>}
            </h3>
            <p {...stylex.props(styles.description)}>{current.description}</p>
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
          {connectedCount > 0 && <span aria-hidden="true" {...stylex.props(styles.dot)} />}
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
  groupLabel: { paddingTop: 10, paddingBottom: 6, paddingInline: 12, fontSize: 12, fontWeight: 500, color: colors.muted },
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
  rowName: { overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis", fontSize: 13, lineHeight: "18px", fontWeight: 500, color: colors.strong },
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
  tileLarge: { width: 52, height: 52, borderRadius: 12 },
  // In the middle of its half, a little above the center; the buttons stay in place from one provider to the next.
  detail: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    minWidth: 0,
    minHeight: 0,
    overflowY: "auto",
    paddingInline: 32,
    textAlign: "center",
    scrollbarWidth: "thin",
    "::before": { content: '""', flexGrow: 4, flexBasis: 16 },
    "::after": { content: '""', flexGrow: 5, flexBasis: 16 },
  },
  detailTitle: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginTop: 16,
    marginBottom: 0,
    fontSize: 16,
    fontWeight: 500,
    lineHeight: "24px",
    color: colors.strong,
  },
  tag: { paddingInline: 6, borderRadius: radii.xs, backgroundColor: colors.tray, fontSize: 12, fontWeight: 400, lineHeight: "18px", color: colors.text },
  description: { marginTop: 4, marginBottom: 24, fontSize: 13, lineHeight: "20px", color: colors.muted, textWrap: "balance" },
  actions: { display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 8 },
  empty: { margin: 0, paddingBlock: 24, textAlign: "center", fontSize: 12, color: colors.muted },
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
    fontSize: 12,
    color: colors.muted,
  },
  count: { display: "inline-flex", alignItems: "center", gap: 8 },
  dot: { width: 6, height: 6, borderRadius: "50%", backgroundColor: colors.ok },
  hints: { display: "inline-flex", alignItems: "center", gap: 6 },
});
