import * as stylex from "@stylexjs/stylex";
import type { ComponentPropsWithRef } from "react";
import { useRegionLocale } from "@/i18n";
import { colors, layout, typography } from "@/theme/tokens.stylex";
import { Glyph, type GlyphSource } from "./glyph.tsx";
import { withClass, type XStyle } from "./sx.ts";

export type BadgeTone = "neutral" | "info" | "success" | "warning" | "danger" | "purple";

export type BadgeProps = ComponentPropsWithRef<"span"> & {
  tone?: BadgeTone;
  size?: "sm" | "md";
  /** A status dot before the label. */
  dot?: boolean;
  /** The dot pulses: something is happening now. */
  live?: boolean;
  icon?: GlyphSource;
  /** Shows a round count instead of a label ("99+" above max). */
  count?: number;
  max?: number;
  xstyle?: XStyle;
};

/** A small label for a state that needs the person (docs/design-system.md §3): soft tints, never shouting. */
export function Badge({ tone = "neutral", size = "sm", dot, live, icon, count, max = 99, className, xstyle, children, ...rest }: BadgeProps) {
  const lang = useRegionLocale();
  const isCount = typeof count === "number" && Number.isFinite(count);
  const lead = isCount ? null : live || dot ? "dot" : icon != null && icon !== false ? "icon" : null;
  if (!isCount && !lead && (children == null || children === false || children === "")) return null;
  const md = size === "md";
  return (
    <span
      {...rest}
      {...withClass(
        className,
        stylex.props(styles.badge, toneStyles[tone], md && styles.md, lead && (md ? styles.leadMd : styles.lead), isCount && styles.count, xstyle),
      )}
    >
      {lead === "dot" && <span {...stylex.props(styles.dot, dotTones[tone], live && styles.live)} aria-hidden="true" />}
      {lead === "icon" && (
        <span {...stylex.props(styles.icon, md && styles.iconMd)} aria-hidden="true">
          <Glyph icon={icon} size={md ? 16 : 14} />
        </span>
      )}
      {isCount ? formatCount(count, max, lang) : <span {...stylex.props(styles.label)}>{children}</span>}
    </span>
  );
}

const numberFormats = new Map<string, Intl.NumberFormat>();
const numberFormatFor = (lang: string) => {
  let fmt = numberFormats.get(lang);
  if (!fmt) {
    fmt = new Intl.NumberFormat(lang);
    numberFormats.set(lang, fmt);
  }
  return fmt;
};
const formatCount = (count: number, max: number, lang: string) => {
  const fmt = numberFormatFor(lang);
  const n = Math.max(0, Math.floor(count));
  const top = Math.max(0, Math.floor(max));
  return n > top ? `${fmt.format(top)}+` : fmt.format(n);
};

const pulse = stylex.keyframes({
  "0%": { transform: "scale(1)", opacity: 0.5 },
  "70%": { transform: "scale(2.6)", opacity: 0 },
  "100%": { transform: "scale(2.6)", opacity: 0 },
});

const styles = stylex.create({
  badge: {
    display: "inline-flex",
    flex: "none",
    alignItems: "center",
    gap: 4,
    maxWidth: "100%",
    height: 18,
    paddingBlock: 0,
    paddingInline: 6,
    borderRadius: 4,
    fontFamily: typography.sans,
    fontSize: 11,
    fontWeight: 500,
    "--icon-stroke": 1.75,
    lineHeight: "16px",
    whiteSpace: "nowrap",
    verticalAlign: "middle",
    fontVariantNumeric: "tabular-nums",
  },
  md: { height: 20, paddingInline: 7, gap: 5, borderRadius: 5, fontSize: 12 },
  lead: { paddingInlineStart: 4 },
  leadMd: { paddingInlineStart: 5 },
  count: { justifyContent: "center", minWidth: 18, paddingInline: 5, borderRadius: 999 },
  label: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" },
  dot: {
    position: "relative",
    flex: "none",
    width: 6,
    height: 6,
    marginBlock: 0,
    marginInline: 1,
    borderRadius: "50%",
    backgroundColor: "currentColor",
  },
  live: {
    "::after": {
      content: '""',
      position: "absolute",
      inset: 0,
      borderRadius: "inherit",
      backgroundColor: "inherit",
      animationName: pulse,
      animationDuration: "1.8s",
      animationTimingFunction: layout.ease,
      animationIterationCount: "infinite",
      opacity: { default: null, "@media (prefers-reduced-motion: reduce)": 0 },
    },
  },
  icon: { display: "grid", flex: "none", placeItems: "center", width: 14, height: 14 },
  iconMd: { width: 16, height: 16 },
});

const dotTones = stylex.create({
  neutral: { backgroundColor: colors.hint },
  info: {},
  success: {},
  warning: { backgroundColor: colors.dotWait },
  danger: {},
  purple: {},
});

const toneStyles = stylex.create({
  neutral: { backgroundColor: colors.chip, color: colors.text },
  info: { backgroundColor: `color-mix(in srgb, ${colors.accent} 6%, transparent)`, color: colors.accent },
  success: { backgroundColor: `color-mix(in srgb, ${colors.ok} 8%, transparent)`, color: colors.ok },
  warning: { backgroundColor: `color-mix(in srgb, ${colors.warn} 8%, transparent)`, color: colors.warn },
  danger: { backgroundColor: `color-mix(in srgb, ${colors.danger} 7%, transparent)`, color: colors.danger },
  purple: { backgroundColor: `color-mix(in srgb, ${colors.merged} 11%, transparent)`, color: colors.merged },
});
