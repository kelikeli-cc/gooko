import * as stylex from "@stylexjs/stylex";
import {
  type ComponentPropsWithRef,
  createContext,
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { colors } from "@/theme/tokens.stylex";
import { useUi } from "@/uiText";
import { withClass, type XStyle } from "./sx.ts";

// Panes side by side (or stacked) with a draggable line between them. Sizes are percentages of the group; a pane keeps
// its share when another one appears or goes, the newcomer starts at its defaultSize.

type Config = { defaultSize: number; min: number; max: number };
type Group = {
  horizontal: boolean;
  sizes: Record<string, number>;
  register: (id: string, config: Config) => () => void;
  /** Moves the line after `before` so that pane gets `size` (clamped by both neighbours' limits). */
  setBefore: (before: string, size: number) => void;
  configOf: (id: string) => Config | undefined;
  /** How small and large the pane `before` can get, given its neighbour after the line. */
  rangeOf: (before: string) => { lo: number; hi: number } | undefined;
  dragging: (on: boolean) => void;
};

const Ctx = createContext<Group | null>(null);

/** Passes the element on to a caller's ref too (the component keeps its own for dragging). */
const setRef = (ref: React.Ref<HTMLDivElement> | undefined, node: HTMLDivElement | null) => {
  if (typeof ref === "function") ref(node);
  else if (ref) ref.current = node;
};
const PANEL = "data-panel";

const panesOf = (group: HTMLElement | null) => (group ? [...group.children].filter((c) => c.hasAttribute(PANEL)).map((c) => c.getAttribute(PANEL) ?? "") : []);
const neighbour = (el: Element, dir: "previousElementSibling" | "nextElementSibling") => {
  let n = el[dir];
  while (n && !n.hasAttribute(PANEL)) n = n[dir];
  return n?.getAttribute(PANEL) ?? undefined;
};
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export type ResizablePanelGroupProps = ComponentPropsWithRef<"div"> & {
  direction?: "horizontal" | "vertical";
  /** After a drag or a key: the panes' sizes in order, rounded to 0.01. */
  onLayout?: (sizes: number[]) => void;
  xstyle?: XStyle;
};

export function ResizablePanelGroup({ direction = "horizontal", onLayout, className, xstyle, children, ref, ...rest }: ResizablePanelGroupProps) {
  const el = useRef<HTMLDivElement | null>(null);
  const configs = useRef(new Map<string, Config>()).current;
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const [resizing, setResizing] = useState(false);
  const [version, setVersion] = useState(0);
  const sizesRef = useRef(sizes);
  sizesRef.current = sizes;
  const layout = useRef(onLayout);
  layout.current = onLayout;

  // Fit the shares to the panes there are now: kept ones keep their ratio, new ones start at their default.
  // biome-ignore lint/correctness/useExhaustiveDependencies: version changes when a pane comes or goes
  useLayoutEffect(() => {
    const ids = panesOf(el.current);
    if (!ids.length) return;
    const cur = sizesRef.current;
    const added = ids.filter((id) => cur[id] == null);
    const addedTotal = added.reduce((s, id) => s + (configs.get(id)?.defaultSize ?? 0), 0);
    const kept = ids.filter((id) => cur[id] != null);
    const keptTotal = kept.reduce((s, id) => s + cur[id], 0) || 1;
    const room = Math.max(0, 100 - addedTotal);
    const next = Object.fromEntries(ids.map((id) => [id, cur[id] != null ? (cur[id] * room) / keptTotal : (configs.get(id)?.defaultSize ?? 0)]));
    const total = Object.values(next).reduce((a, b) => a + b, 0) || 1;
    for (const id of ids) next[id] = (next[id] * 100) / total;
    if (ids.length !== Object.keys(cur).length || ids.some((id) => Math.abs((cur[id] ?? -1) - next[id]) > 0.01)) setSizes(next);
  }, [version]);

  const register = useCallback(
    (id: string, config: Config) => {
      configs.set(id, config);
      setVersion((v) => v + 1);
      return () => {
        configs.delete(id);
        setSizes(({ [id]: _, ...others }) => others);
        setVersion((v) => v + 1);
      };
    },
    [configs],
  );

  const group = useMemo<Group>(
    () => ({
      horizontal: direction === "horizontal",
      sizes,
      register,
      configOf: (id) => configs.get(id),
      dragging: setResizing,
      rangeOf: (before) => {
        const ids = panesOf(el.current);
        const after = ids[ids.indexOf(before) + 1];
        const cur = sizesRef.current;
        if (!after || cur[before] == null || cur[after] == null) return undefined;
        const pair = cur[before] + cur[after];
        const a = configs.get(before);
        const b = configs.get(after);
        return { lo: Math.max(a?.min ?? 0, pair - (b?.max ?? 100)), hi: Math.min(a?.max ?? 100, pair - (b?.min ?? 0)) };
      },
      setBefore: (before, size) => {
        const ids = panesOf(el.current);
        const at = ids.indexOf(before);
        const after = ids[at + 1];
        if (at < 0 || !after) return;
        const cur = sizesRef.current;
        const pair = (cur[before] ?? 0) + (cur[after] ?? 0);
        const a = configs.get(before);
        const b = configs.get(after);
        const lo = Math.max(a?.min ?? 0, pair - (b?.max ?? 100));
        const hi = Math.min(a?.max ?? 100, pair - (b?.min ?? 0));
        const nextBefore = clamp(size, lo, hi);
        if (Math.abs(nextBefore - (cur[before] ?? 0)) < 0.01) return;
        const next = { ...cur, [before]: nextBefore, [after]: pair - nextBefore };
        sizesRef.current = next;
        setSizes(next);
        layout.current?.(ids.map((id) => Math.round((next[id] ?? 0) * 100) / 100));
      },
    }),
    [direction, sizes, register, configs],
  );

  return (
    <Ctx value={group}>
      <div
        {...rest}
        ref={(node) => {
          el.current = node;
          setRef(ref, node);
        }}
        {...withClass(className, stylex.props(styles.group, direction === "vertical" && styles.vertical, resizing && styles.resizing, xstyle))}
      >
        {children}
      </div>
    </Ctx>
  );
}

export type ResizablePanelProps = ComponentPropsWithRef<"div"> & {
  id: string;
  defaultSize: number;
  minSize?: number;
  maxSize?: number;
  xstyle?: XStyle;
};

export function ResizablePanel({ id, defaultSize, minSize = 0, maxSize = 100, className, style, xstyle, children, ...rest }: ResizablePanelProps) {
  const group = useContext(Ctx);
  useLayoutEffect(() => group?.register(id, { defaultSize, min: minSize, max: maxSize }), [group?.register, id, defaultSize, minSize, maxSize]);
  const size = group?.sizes[id] ?? defaultSize;
  return (
    <div {...rest} id={id} {...{ [PANEL]: id }} {...withClass(className, stylex.props(styles.panel, xstyle))} style={{ flex: `${size} 1 0px`, ...style }}>
      {children}
    </div>
  );
}

export type ResizableHandleProps = ComponentPropsWithRef<"div"> & { xstyle?: XStyle };

export function ResizableHandle({ className, xstyle, "aria-label": ariaLabel, ref, ...rest }: ResizableHandleProps) {
  const labels = useUi();
  const group = useContext(Ctx);
  const self = useRef<HTMLDivElement | null>(null);
  const start = useRef<{ pos: number; px: number; size: number; before: string } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [before, setBefore] = useState<string>();
  useLayoutEffect(() => {
    if (self.current) setBefore(neighbour(self.current, "previousElementSibling"));
  });
  if (!group) return null;
  const { horizontal } = group;
  const config = before ? group.configOf(before) : undefined;
  const range = before ? group.rangeOf(before) : undefined;
  const now = before ? group.sizes[before] : undefined;

  const down = (e: PointerEvent<HTMLDivElement>) => {
    const el = self.current;
    const parent = el?.parentElement;
    if (e.button !== 0 || !el || !parent || !before) return;
    e.preventDefault();
    el.focus({ preventScroll: true });
    const px = [...parent.children]
      .filter((c) => c.hasAttribute(PANEL))
      .reduce((s, c) => s + (horizontal ? (c as HTMLElement).offsetWidth : (c as HTMLElement).offsetHeight), 0);
    start.current = { pos: horizontal ? e.clientX : e.clientY, px: Math.max(1, px), size: group.sizes[before] ?? 0, before };
    el.setPointerCapture(e.pointerId);
    setDragging(true);
    group.dragging(true);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const s = start.current;
    if (!s) return;
    group.setBefore(s.before, s.size + (((horizontal ? e.clientX : e.clientY) - s.pos) / s.px) * 100);
  };
  const up = () => {
    if (!start.current) return;
    start.current = null;
    setDragging(false);
    group.dragging(false);
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!before || now == null) return;
    const step = e.shiftKey ? 10 : 5;
    const back = horizontal ? "ArrowLeft" : "ArrowUp";
    const forward = horizontal ? "ArrowRight" : "ArrowDown";
    if (e.key === back || e.key === forward) {
      e.preventDefault();
      group.setBefore(before, now + (e.key === forward ? step : -step));
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      group.setBefore(before, e.key === "Home" ? 0 : 100);
    }
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable, draggable separator has no native element
    <div
      {...rest}
      ref={(node) => {
        self.current = node;
        setRef(ref, node);
      }}
      {...withClass(className, stylex.props(styles.handle, horizontal ? styles.handleH : styles.handleV, dragging && styles.handleActive, xstyle))}
      role="separator"
      tabIndex={0}
      aria-orientation={horizontal ? "vertical" : "horizontal"}
      aria-label={ariaLabel ?? labels.resize}
      aria-controls={before}
      aria-valuenow={now != null ? Math.round(now) : undefined}
      aria-valuemin={Math.round(range?.lo ?? config?.min ?? 0)}
      aria-valuemax={Math.round(range?.hi ?? config?.max ?? 100)}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onLostPointerCapture={up}
      onDoubleClick={() => before && config && group.setBefore(before, config.defaultSize)}
      onKeyDown={key}
    />
  );
}

const styles = stylex.create({
  group: { display: "flex", width: "100%", height: "100%", minWidth: 0, minHeight: 0, overflow: "hidden" },
  vertical: { flexDirection: "column" },
  // While dragging: no text selection, and the panes don't take the pointer.
  resizing: { userSelect: "none" },
  panel: { position: "relative", display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0, overflow: "hidden" },
  handle: {
    position: "relative",
    zIndex: 1,
    flex: "none",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    touchAction: "none",
    userSelect: "none",
    borderStyle: "solid",
    borderWidth: 0,
    borderColor: { default: colors.line, ":hover": colors.faint, ":focus-visible": colors.faint },
    transitionProperty: "border-color",
    transitionDuration: "150ms",
    transitionDelay: { default: "0ms", ":hover": "120ms" },
    // A wider invisible strip takes the pointer.
    "::after": { content: '""', position: "absolute" },
  },
  handleH: {
    width: 0,
    borderInlineStartWidth: 0.5,
    cursor: "col-resize",
    "::after": { top: 0, bottom: 0, left: -6, right: -6 },
  },
  handleV: {
    height: 0,
    borderTopWidth: 0.5,
    cursor: "row-resize",
    "::after": { left: 0, right: 0, top: -6, bottom: -6 },
  },
  handleActive: { borderColor: colors.faint, transitionDelay: "0ms" },
});
