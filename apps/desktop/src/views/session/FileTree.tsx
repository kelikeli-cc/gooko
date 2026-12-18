// The changed files of a session as a folder tree: a flat WAI-ARIA tree (each row carries its level), one tab stop,
// ↑ ↓ move, → opens or steps in, ← closes or steps out, Home / End, * opens the siblings, typing jumps to a name.

import * as stylex from "@stylexjs/stylex";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { sx } from "@/components/ui/sx";
import { IconChevronRightMedium } from "@/icons/central";
import { colors, radii, typography } from "@/theme/tokens.stylex";
import { Icon } from "../../icon.tsx";

export type TreeNode = {
  /** Unique in the whole tree. */
  id: string;
  /** One line; long ones end in … with the full name on hover. */
  label: string;
  icon?: ReactNode;
  /** Shown instead of `icon` while the folder is open. */
  openIcon?: ReactNode;
  /** Quiet text at the end of the row, e.g. a count. */
  meta?: ReactNode;
  /** Present (even empty) on a folder. */
  children?: TreeNode[];
};

type Row = { node: TreeNode; depth: number; parent: string | null; pos: number; size: number };

const ROW = 26;
const PAD = 4;
const INDENT = 14;
const CHEVRON = 16;

export function FileTree({
  items,
  expanded,
  onExpandedChange,
  selected,
  onSelect,
  "aria-label": ariaLabel,
}: {
  items: TreeNode[];
  /** The ids of the open folders. */
  expanded: string[];
  onExpandedChange: (expanded: string[]) => void;
  selected: string | null;
  /** A row was picked by a click, Enter or Space. */
  onSelect: (id: string, node: TreeNode) => void;
  "aria-label": string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const open = useMemo(() => new Set(expanded), [expanded]);
  const byId = useMemo(() => index(items), [items]);
  const [focused, setFocused] = useState<string | null>(null);

  // The rows on screen, top to bottom.
  const rows = useMemo(() => {
    const out: Row[] = [];
    const walk = (list: TreeNode[], depth: number, parent: string | null) =>
      list.forEach((node, i) => {
        out.push({ node, depth, parent, pos: i + 1, size: list.length });
        if (node.children && open.has(node.id)) walk(node.children, depth + 1, node.id);
      });
    walk(items, 0, null);
    return out;
  }, [items, open]);

  const setOpen = (id: string, to: boolean) => {
    if (open.has(id) !== to) onExpandedChange(to ? [...expanded, id] : expanded.filter((x) => x !== id));
  };
  const focusRow = (id: string | null | undefined) => {
    if (id) root.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)?.focus();
  };
  const stop = (rows.find((r) => r.node.id === focused) ?? rows.find((r) => r.node.id === selected) ?? rows[0])?.node.id;
  const selectedParent = selected ? byId.get(selected)?.parent : undefined;

  // A folder closed around the focused row: the focus moves to the nearest row still shown.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the shown rows change
  useEffect(() => {
    const active = document.activeElement as HTMLElement | null;
    if (!active || !root.current?.contains(active)) return;
    const shown = new Set(rows.map((r) => r.node.id));
    let id: string | null | undefined = active.dataset.id;
    while (id && !shown.has(id)) id = byId.get(id)?.parent;
    if (id && id !== active.dataset.id) focusRow(id);
  }, [rows]);

  const typed = useRef({ text: "", at: 0 });
  const typeAhead = (key: string, from: number) => {
    const now = Date.now();
    const t = typed.current;
    t.text = now - t.at > 700 ? key : t.text + key;
    t.at = now;
    const q = t.text.toLocaleLowerCase();
    // The same letter again steps through the rows with that letter.
    const same = [...q].every((c) => c === q[0]);
    const needle = same ? q[0]! : q;
    for (let k = 0; k < rows.length; k++) {
      const r = rows[(from + (same ? 1 : 0) + k) % rows.length]!;
      if (r.node.label.toLocaleLowerCase().startsWith(needle)) return focusRow(r.node.id);
    }
  };

  const pick = (row: Row) => {
    onSelect(row.node.id, row.node);
    if (row.node.children) setOpen(row.node.id, !open.has(row.node.id));
  };

  const onKeyDown = (ev: KeyboardEvent<HTMLDivElement>) => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const at = rows.findIndex((r) => r.node.id === (ev.target as HTMLElement).dataset.id);
    const row = rows[at];
    if (!row) return;
    const isOpen = open.has(row.node.id);
    switch (ev.key) {
      case "ArrowDown":
        focusRow(rows[at + 1]?.node.id);
        break;
      case "ArrowUp":
        focusRow(rows[at - 1]?.node.id);
        break;
      case "Home":
        focusRow(rows[0]?.node.id);
        break;
      case "End":
        focusRow(rows.at(-1)?.node.id);
        break;
      case "ArrowRight":
        if (row.node.children && !isOpen) setOpen(row.node.id, true);
        else if (row.node.children) focusRow(row.node.children[0]?.id);
        break;
      case "ArrowLeft":
        if (row.node.children && isOpen) setOpen(row.node.id, false);
        else focusRow(row.parent);
        break;
      case "Enter":
        pick(row);
        break;
      case " ":
        onSelect(row.node.id, row.node);
        break;
      case "*": {
        const siblings = row.parent ? (byId.get(row.parent)?.node.children ?? []) : items;
        const add = siblings.filter((s) => s.children && !open.has(s.id)).map((s) => s.id);
        if (add.length) onExpandedChange([...expanded, ...add]);
        break;
      }
      default:
        if (ev.key.length === 1 && /\S/.test(ev.key)) typeAhead(ev.key, at);
        else return;
    }
    ev.preventDefault();
  };

  return (
    <div ref={root} role="tree" aria-label={ariaLabel} {...stylex.props(styles.tree)} onKeyDown={onKeyDown}>
      {rows.map((row) => {
        const { node, depth } = row;
        const folder = node.children !== undefined;
        const isOpen = folder && open.has(node.id);
        const isSelected = node.id === selected;
        const icon = isOpen && node.openIcon != null ? node.openIcon : node.icon;
        return (
          // biome-ignore lint/a11y/useKeyWithClickEvents: keys are handled on the tree
          <div
            key={node.id}
            role="treeitem"
            data-id={node.id}
            aria-level={depth + 1}
            aria-posinset={row.pos}
            aria-setsize={row.size}
            aria-expanded={folder ? isOpen : undefined}
            aria-selected={isSelected}
            tabIndex={node.id === stop ? 0 : -1}
            onFocus={() => setFocused(node.id)}
            onClick={() => pick(row)}
            {...stylex.props(styles.row, isSelected ? styles.rowSelected : styles.rowIdle)}
            style={{ paddingInlineStart: PAD + depth * INDENT }}
          >
            {Array.from({ length: depth }, (_, level) => (
              <span
                key={level}
                aria-hidden="true"
                {...stylex.props(styles.guide, level === depth - 1 && row.parent === selectedParent && styles.guideOn)}
                style={{ left: PAD + level * INDENT + CHEVRON / 2 }}
              />
            ))}
            <span aria-hidden="true" className={sx(styles.chevron, isOpen && styles.chevronOpen)}>
              {folder && <Icon icon={IconChevronRightMedium} size={12} />}
            </span>
            {icon != null && (
              <span aria-hidden="true" {...stylex.props(styles.icon, isSelected && styles.iconSelected)}>
                {icon}
              </span>
            )}
            <span {...stylex.props(styles.label)} title={node.label}>
              {node.label}
            </span>
            {node.meta != null && <span {...stylex.props(styles.meta)}>{node.meta}</span>}
          </div>
        );
      })}
    </div>
  );
}

function index(items: TreeNode[]) {
  const byId = new Map<string, { node: TreeNode; parent: string | null }>();
  const walk = (list: TreeNode[], parent: string | null) => {
    for (const node of list) {
      byId.set(node.id, { node, parent });
      if (node.children) walk(node.children, node.id);
    }
  };
  walk(items, null);
  return byId;
}

const styles = stylex.create({
  tree: {
    fontSize: 12.5,
    lineHeight: "20px",
    color: colors.ink,
  },
  row: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: 4,
    height: ROW,
    paddingInlineEnd: PAD,
    borderRadius: radii.sm,
    userSelect: "none",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: -2,
    transitionProperty: "background-color",
    transitionDuration: "90ms",
  },
  rowIdle: { backgroundColor: { default: "transparent", ":hover": colors.wash } },
  rowSelected: { backgroundColor: colors.select },
  // A thin line under each open folder's chevron, darker beside the selected row.
  guide: { position: "absolute", top: 0, bottom: 0, width: 1, backgroundColor: colors.line, pointerEvents: "none" },
  guideOn: { backgroundColor: colors.lineStrong },
  chevron: {
    display: "grid",
    flex: "none",
    placeItems: "center",
    width: CHEVRON,
    height: CHEVRON,
    color: colors.faint,
    transitionProperty: "transform",
    transitionDuration: "200ms",
  },
  chevronOpen: { transform: "rotate(90deg)" },
  icon: { display: "grid", flex: "none", placeItems: "center", width: 16, height: 16, marginInlineEnd: 4, color: colors.muted },
  iconSelected: { color: colors.ink },
  label: {
    flex: "1 1 auto",
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    fontFamily: typography.mono,
    fontSize: 12,
  },
  meta: {
    flex: "none",
    maxWidth: "45%",
    marginInlineStart: 8,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    fontSize: 12,
    lineHeight: "16px",
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
});
