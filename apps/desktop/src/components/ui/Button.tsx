import * as stylex from "@stylexjs/stylex";
import type { ComponentPropsWithRef, ReactNode, SyntheticEvent } from "react";
import { colors, layout, shadows, typography } from "@/theme/tokens.stylex";
import { withClass, type XStyle } from "./sx.ts";

export type ButtonProps = ComponentPropsWithRef<"button"> & {
  /** primary: a dark chip · secondary: the card with a hairline shadow · ghost: text only · destructive: a light red fill */
  variant?: "primary" | "secondary" | "ghost" | "destructive";
  /** 24 · 28 · 32 high */
  size?: "sm" | "md" | "lg";
  /** A shimmer over the label; clicks do nothing. */
  loading?: boolean;
  icon?: ReactNode;
  iconRight?: ReactNode;
  /** Caller overrides; `"--btn-icon"` sets the icon color. */
  xstyle?: XStyle;
};

export function Button({
  variant = "primary",
  size = "md",
  loading = false,
  icon,
  iconRight,
  children,
  className,
  xstyle,
  disabled,
  onClick,
  onPointerEnter,
  type = "button",
  ...rest
}: ButtonProps) {
  // The shimmer copies the label, so it only works on plain text.
  const text = typeof children === "string" ? children : undefined;
  const hasLabel = children != null && children !== false && children !== "";
  const iconOnly = !hasLabel && Boolean(icon || iconRight);
  return (
    <button
      type={type}
      {...rest}
      {...withClass(
        className,
        stylex.props(
          styles.button,
          sizeStyles[size],
          variantStyles[variant],
          !iconOnly && Boolean(icon) && padStart[size],
          !iconOnly && Boolean(iconRight) && padEnd[size],
          iconOnly && iconOnlyStyles[size],
          loading && styles.loading,
          xstyle,
        ),
      )}
      disabled={disabled}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={(event) => {
        if (loading) {
          event.preventDefault();
          return;
        }
        onClick?.(event);
      }}
      onPointerEnter={(event) => {
        // A label cut short shows its full text on hover.
        const label = event.currentTarget.querySelector<HTMLElement>("[data-button-label]");
        if (label && text && !rest.title) label.title = label.scrollWidth > label.clientWidth + 1 ? text : "";
        onPointerEnter?.(event);
      }}
    >
      {icon && (
        <span {...stylex.props(styles.icon, size === "sm" && styles.iconSm)} aria-hidden="true" onErrorCapture={hideBroken}>
          {loading ? <LoadingRing /> : icon}
        </span>
      )}
      {hasLabel && (
        <span
          {...stylex.props(styles.label, loading && styles.labelLoading, loading && variant === "primary" && styles.labelLoadingSolid)}
          data-button-label=""
          data-text={text}
          dir="auto"
        >
          {children}
        </span>
      )}
      {iconRight && (
        <span {...stylex.props(styles.icon, size === "sm" && styles.iconSm)} aria-hidden="true" onErrorCapture={hideBroken}>
          {iconRight}
        </span>
      )}
    </button>
  );
}

/** An icon image that fails to load leaves an empty slot instead of a broken-image glyph. */
const hideBroken = (event: SyntheticEvent<HTMLElement>) => {
  if (event.target instanceof HTMLImageElement) event.target.style.visibility = "hidden";
};

const spin = stylex.keyframes({ to: { transform: "rotate(1turn)" } });
const sweep = stylex.keyframes({ from: { backgroundPosition: "100% 0" }, to: { backgroundPosition: "0% 0" } });

/** Shown in place of the left icon while loading. */
const LoadingRing = () => (
  <svg
    {...stylex.props(styles.ring)}
    aria-hidden="true"
    data-gooko-spinner=""
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
  >
    <circle cx="12" cy="12" r="8.5" opacity={0.2} />
    <path d="M12 3.5a8.5 8.5 0 0 1 8.5 8.5" />
  </svg>
);

const ENABLED_HOVER = ":hover:not(:disabled)";

const styles = stylex.create({
  button: {
    "--btn-icon": "currentColor",
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    margin: 0,
    borderWidth: 0,
    borderRadius: 6,
    fontFamily: typography.sans,
    fontWeight: 500,
    letterSpacing: 0,
    maxWidth: "100%",
    minWidth: 0,
    whiteSpace: "nowrap",
    textDecoration: "none",
    userSelect: "none",
    overflow: "clip",
    transform: { default: null, ":active:not(:disabled)": "scale(0.97)" },
    opacity: { default: null, ":disabled": 0.4 },
    transitionProperty: "background-color, color, transform, opacity",
    transitionDuration: "140ms, 140ms, 160ms, 140ms",
    transitionTimingFunction: `ease, ease, ${layout.ease}, ease`,
    outline: { default: null, ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: 2,
  },
  loading: { transform: "none" },
  icon: {
    display: "grid",
    placeItems: "center",
    flex: "none",
    width: 16,
    height: 16,
    overflow: "hidden",
    color: "var(--btn-icon)",
    transitionProperty: "color",
    transitionDuration: "140ms",
  },
  iconSm: { width: 14, height: 14 },
  ring: {
    display: "block",
    width: "100%",
    height: "100%",
    animationName: spin,
    animationDuration: { default: "900ms", "@media (prefers-reduced-motion: reduce)": "2.4s" },
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
  // A label too long for its parent ends in "…"; the full text shows on hover.
  label: {
    position: "relative",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  // Loading: a light band sweeps across a copy of the dimmed label.
  labelLoading: {
    color: "color-mix(in srgb, currentColor 50%, transparent)",
    "::after": {
      content: 'attr(data-text) / ""',
      position: "absolute",
      inset: 0,
      whiteSpace: "nowrap",
      color: "transparent",
      backgroundImage: `linear-gradient(90deg, transparent 38%, ${colors.shine} 50%, transparent 62%)`,
      backgroundPosition: "100% 0",
      backgroundSize: "300% 100%",
      backgroundRepeat: "no-repeat",
      backgroundClip: "text",
      pointerEvents: "none",
      animationName: { default: sweep, "@media (prefers-reduced-motion: reduce)": "none" },
      animationDuration: "1040ms",
      animationTimingFunction: "linear",
      animationIterationCount: "infinite",
    },
  },
  labelLoadingSolid: {
    "::after": {
      backgroundImage: `linear-gradient(90deg, transparent 38%, ${colors.onButton} 50%, transparent 62%)`,
    },
  },
});

const sizeStyles = stylex.create({
  sm: { height: 24, paddingBlock: 0, paddingInline: 8, gap: 4, fontSize: 12, lineHeight: "16px" },
  md: { height: 28, paddingBlock: 0, paddingInline: 10, gap: 6, fontSize: 13, lineHeight: "20px" },
  lg: { height: 32, paddingBlock: 0, paddingInline: 12, gap: 6, fontSize: 13, lineHeight: "20px" },
});

// An icon sits closer to the edge than the text, so both look evenly spaced.
const padStart = stylex.create({ sm: { paddingInlineStart: 6 }, md: { paddingInlineStart: 8 }, lg: { paddingInlineStart: 10 } });
const padEnd = stylex.create({ sm: { paddingInlineEnd: 6 }, md: { paddingInlineEnd: 8 }, lg: { paddingInlineEnd: 10 } });
const iconOnlyStyles = stylex.create({
  sm: { width: 24, paddingInline: 0 },
  md: { width: 28, paddingInline: 0 },
  lg: { width: 32, paddingInline: 0 },
});

const variantStyles = stylex.create({
  primary: {
    backgroundColor: { default: colors.button, [ENABLED_HOVER]: colors.buttonHover },
    color: colors.onButton,
  },
  secondary: {
    "--btn-icon": colors.muted,
    backgroundColor: colors.card,
    color: colors.ink,
    boxShadow: { default: shadows.control, [ENABLED_HOVER]: shadows.controlHover },
  },
  ghost: {
    "--btn-icon": { default: colors.muted, [ENABLED_HOVER]: colors.ink },
    backgroundColor: { default: "transparent", [ENABLED_HOVER]: colors.wash },
    color: { default: colors.text, [ENABLED_HOVER]: colors.ink },
  },
  destructive: {
    backgroundColor: {
      default: `color-mix(in srgb, ${colors.danger} 8%, transparent)`,
      [ENABLED_HOVER]: `color-mix(in srgb, ${colors.danger} 12%, transparent)`,
    },
    color: colors.danger,
  },
});
