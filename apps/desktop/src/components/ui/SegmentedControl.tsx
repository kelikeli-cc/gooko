import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Tabs } from "@base-ui/react/tabs";
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { useRegionLocale } from "@/i18n";
import { colors, layout, radii, shadows } from "@/theme/tokens.stylex";
import { sx, type XStyle } from "./sx.ts";

export type SegmentOption<T extends string = string> = {
  value: T;
  label?: ReactNode;
  icon?: ReactNode;
  count?: number | string;
  disabled?: boolean;
};

export type SegmentedControlProps<T extends string = string> = {
  options: SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  size?: "sm" | "md";
  /** `tray`: a gray track with the picked one raised. `underline`: tabs over a hairline. */
  variant?: "tray" | "underline";
  fullWidth?: boolean;
  /** `tabs` when it switches what is shown below (a tab list), `radio` when it picks a setting. */
  kind?: "radio" | "tabs";
  disabled?: boolean;
  "aria-label"?: string;
  xstyle?: XStyle;
};

/** Pick one of a few: the highlight glides to the picked one; scrolls sideways when there are too many. */
export function SegmentedControl<T extends string = string>({
  options,
  value,
  onChange,
  size = "md",
  variant = "tray",
  fullWidth = false,
  kind = "radio",
  disabled = false,
  xstyle,
  ...rest
}: SegmentedControlProps<T>) {
  const lang = useRegionLocale();
  const sm = size === "sm";
  const underline = variant === "underline";
  const track = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const fade = useEdgeFade(scroller);
  const pill = usePill(track, value, `${options.map((o) => `${o.value}:${o.count ?? ""}`).join("|")}:${size}:${fullWidth}:${lang}`);

  const optionClass = (on: boolean, off: boolean) =>
    sx(
      styles.option,
      sm ? styles.optionSm : styles.optionMd,
      underline ? (sm ? styles.underlineOptionSm : styles.underlineOption) : null,
      fullWidth && styles.optionFull,
      on && styles.optionOn,
      underline && !on && styles.underlineHover,
      off && styles.optionOff,
    );
  const content = (o: SegmentOption<T>, on: boolean) => (
    <span {...stylex.props(styles.content, sm && styles.contentSm)}>
      {o.icon != null && <span {...stylex.props(styles.icon, sm && styles.iconSm, on && styles.iconOn)}>{o.icon}</span>}
      {(o.label != null || !o.icon) && <span dir="auto">{o.label ?? o.value}</span>}
      {o.count != null && o.count !== "" && (
        <span {...stylex.props(styles.count, sm && styles.countSm, on && styles.countOn)}>
          {typeof o.count === "number" ? o.count.toLocaleString(lang) : o.count}
        </span>
      )}
    </span>
  );
  const indicator = (
    <span
      aria-hidden="true"
      {...stylex.props(styles.pill, underline ? styles.pillUnderline : styles.pillTray, pill.ready && styles.pillGlide)}
      style={{ transform: `translateX(${pill.x}px)`, width: pill.w, opacity: pill.w ? 1 : 0 }}
    />
  );
  const trackClass = sx(styles.track, fullWidth && styles.trackFull, underline && !fullWidth && styles.trackUnderline);

  return (
    <div
      {...stylex.props(
        styles.root,
        sm ? styles.rootSm : styles.rootMd,
        fullWidth && styles.rootFull,
        underline ? styles.rootUnderline : styles.rootTray,
        disabled && styles.disabled,
        xstyle,
      )}
    >
      <div ref={scroller} {...stylex.props(styles.scroller, underline && styles.scrollerUnderline)} style={fade.style} onScroll={fade.update}>
        {kind === "tabs" ? (
          <Tabs.Root value={value} onValueChange={(v) => onChange(v as T)}>
            <Tabs.List ref={track} activateOnFocus aria-label={rest["aria-label"]} className={trackClass}>
              {indicator}
              {options.map((o) => (
                <Tabs.Tab
                  key={o.value}
                  value={o.value}
                  disabled={o.disabled || disabled}
                  data-segment={o.value}
                  className={(s) => optionClass(s.active, s.disabled)}
                >
                  {content(o, o.value === value)}
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.Root>
        ) : (
          <RadioGroup
            ref={track}
            value={value}
            onValueChange={(v) => onChange(v as T)}
            disabled={disabled}
            aria-label={rest["aria-label"]}
            className={trackClass}
          >
            {indicator}
            {options.map((o) => (
              <Radio.Root key={o.value} value={o.value} disabled={o.disabled} data-segment={o.value} className={(s) => optionClass(s.checked, s.disabled)}>
                {content(o, o.value === value)}
              </Radio.Root>
            ))}
          </RadioGroup>
        )}
      </div>
    </div>
  );
}

/** Where the highlight sits: under the picked option, kept there as things resize; glides only after the first place. */
function usePill(track: RefObject<HTMLDivElement | null>, value: string, shape: string) {
  const [pill, setPill] = useState({ x: 0, w: 0, ready: false });
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the picked one or the options change
  useLayoutEffect(() => {
    const t = track.current;
    if (!t) return;
    const place = () => {
      const el = [...t.querySelectorAll<HTMLElement>("[data-segment]")].find((b) => b.dataset.segment === value);
      setPill((p) => {
        const x = el?.offsetLeft ?? 0;
        const w = el?.offsetWidth ?? 0;
        return p.x === x && p.w === w ? p : { x, w, ready: p.w > 0 };
      });
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(t);
    return () => ro.disconnect();
  }, [value, shape]);
  return pill;
}

/** Fades whichever edge has more to scroll to. */
function useEdgeFade(scroller: RefObject<HTMLDivElement | null>) {
  const [edges, setEdges] = useState({ start: false, end: false });
  const update = () => {
    const s = scroller.current;
    if (!s) return;
    const max = s.scrollWidth - s.clientWidth;
    const start = s.scrollLeft > 1;
    const end = s.scrollLeft < max - 1;
    setEdges((e) => (e.start === start && e.end === end ? e : { start, end }));
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured once, then on resize
  useLayoutEffect(() => {
    const s = scroller.current;
    if (!s) return;
    update();
    const ro = new ResizeObserver(update);
    ro.observe(s);
    if (s.firstElementChild) ro.observe(s.firstElementChild);
    return () => ro.disconnect();
  }, []);
  const mask =
    edges.start || edges.end
      ? `linear-gradient(to right, transparent, black ${edges.start ? 24 : 0}px, black calc(100% - ${edges.end ? 24 : 0}px), transparent)`
      : undefined;
  return { style: mask ? { maskImage: mask } : undefined, update };
}

const styles = stylex.create({
  root: {
    display: "inline-flex",
    maxWidth: "100%",
    minWidth: 0,
    verticalAlign: "middle",
    fontWeight: 500,
    color: colors.text,
  },
  rootSm: { fontSize: 12, lineHeight: "16px" },
  rootMd: { fontSize: 13, lineHeight: "20px" },
  rootFull: { display: "flex", width: "100%" },
  rootTray: { borderRadius: 8, backgroundColor: colors.tray },
  rootUnderline: { boxShadow: `inset 0 -0.5px 0 ${colors.line}` },
  disabled: { opacity: 0.5, pointerEvents: "none" },
  scroller: {
    position: "relative",
    flex: 1,
    minWidth: 0,
    padding: 2,
    overflowX: "auto",
    overflowY: "hidden",
    borderRadius: "inherit",
    overscrollBehaviorX: "contain",
    scrollbarWidth: "none",
  },
  scrollerUnderline: { padding: 0 },
  track: { position: "relative", display: "flex", width: "max-content", minWidth: "100%", userSelect: "none" },
  trackFull: { display: "grid", gridAutoFlow: "column", gridAutoColumns: "minmax(0, 1fr)" },
  trackUnderline: { gap: 20 },
  option: {
    position: "relative",
    zIndex: 1,
    display: "flex",
    flex: "none",
    alignItems: "center",
    justifyContent: "center",
    margin: 0,
    borderWidth: 0,
    borderRadius: 6,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    color: "inherit",
    font: "inherit",
    whiteSpace: "nowrap",
    overflow: "clip",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: -2,
    transitionProperty: "color, background-color",
    transitionDuration: "90ms",
  },
  optionSm: { height: 20, paddingBlock: 0, paddingInline: 8 },
  optionMd: { height: 24, paddingBlock: 0, paddingInline: 10 },
  underlineOption: { height: 34, paddingInline: 2 },
  underlineOptionSm: { height: 30, paddingInline: 2 },
  optionFull: { minWidth: 0 },
  optionOn: { color: colors.ink, backgroundColor: { default: "transparent", ":hover": "transparent" } },
  underlineHover: { backgroundColor: { default: "transparent", ":hover": "transparent" }, color: { default: "inherit", ":hover": colors.ink } },
  optionOff: { opacity: 0.4 },
  content: { display: "inline-flex", flex: "none", alignItems: "center", gap: 6, minWidth: 0 },
  contentSm: { gap: 5 },
  icon: { display: "grid", placeItems: "center", width: 16, height: 16, overflow: "hidden", color: colors.muted },
  iconSm: { width: 14, height: 14 },
  iconOn: { color: colors.ink },
  count: {
    display: "inline-grid",
    placeItems: "center",
    minWidth: 16,
    height: 16,
    paddingBlock: 0,
    paddingInline: 4,
    borderRadius: radii.xs,
    backgroundColor: colors.chipHover,
    fontSize: 11,
    lineHeight: "16px",
    fontVariantNumeric: "tabular-nums",
    color: colors.text,
  },
  countSm: { minWidth: 14, height: 14, paddingInline: 3, borderRadius: 4, fontSize: 10, lineHeight: "14px" },
  countOn: { backgroundColor: colors.card, boxShadow: `0 0 0 0.5px ${colors.line}`, color: colors.ink },
  pill: { position: "absolute", left: 0, zIndex: 0, pointerEvents: "none" },
  pillTray: { top: 0, bottom: 0, borderRadius: 6, backgroundColor: colors.raised, boxShadow: shadows.control },
  pillUnderline: { bottom: 0, height: 1.5, borderRadius: "1.5px 1.5px 0 0", backgroundColor: colors.ink },
  // The width follows the glide, so the pill never shows a jump between options of different widths.
  pillGlide: {
    transitionProperty: "transform, width, opacity",
    transitionDuration: "200ms, 200ms, 120ms",
    transitionTimingFunction: layout.ease,
  },
});
