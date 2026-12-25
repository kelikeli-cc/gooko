import * as stylex from "@stylexjs/stylex";
import { colors, layout, overlay, radii, shadows, zIndex } from "../theme/tokens.stylex.ts";

const dropFade = stylex.keyframes({
  from: { opacity: 0 },
  to: { opacity: 1 },
});

const dropLift = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(6px) scale(0.97)" },
  to: { opacity: 1, transform: "translateY(0) scale(1)" },
});

// Shared StyleX styles for chat media strips, inline file links, user attachments, and drag-and-drop overlay.
export const mediaStyles = stylex.create({
  /** On a picture's or poster's lower corner: a video's length, "Long image". */
  cornerLabel: {
    position: "absolute",
    right: 6,
    bottom: 6,
    paddingBlock: 1,
    paddingInline: 5,
    borderRadius: radii.xs,
    backgroundColor: overlay.scrim,
    fontSize: 11,
    color: overlay.ink,
    pointerEvents: "none",
  },
  imgStrip: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    marginTop: 6,
  },
  imgMore: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: 48,
    height: 156,
    paddingBlock: 0,
    paddingInline: 12,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: {
      default: colors.tray,
      ":hover": colors.hover,
    },
    boxShadow: `inset 0 0 0 0.5px ${colors.line}`,
    color: {
      default: colors.text,
      ":hover": colors.ink,
    },
    fontSize: 13,
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
    transitionProperty: "background-color, color",
    transitionDuration: "140ms",
    transitionTimingFunction: "ease",
  },
  /** A file named in text looks like any other link there (`.gooko-prose a`), with its mark before it. */
  fileLink: {
    color: {
      default: colors.link,
      ":hover": "var(--link-hover)",
      ":focus-visible": "var(--link-hover)",
    },
    textDecorationLine: "underline",
    textDecorationStyle: "dashed",
    textDecorationThickness: 1,
    textUnderlineOffset: 3,
    textDecorationColor: {
      default: "transparent",
      ":hover": "color-mix(in srgb, currentColor 60%, transparent)",
      ":focus-visible": "color-mix(in srgb, currentColor 60%, transparent)",
    },
    transitionProperty: "color, text-decoration-color",
    transitionDuration: "120ms",
    transitionTimingFunction: "ease",
  },
  userAttachments: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 8,
    marginBottom: 6,
  },
  dropOverlay: {
    position: "absolute",
    inset: 0,
    zIndex: zIndex.header,
    display: "flex",
    padding: 14,
    backgroundColor: `color-mix(in srgb, ${colors.panel} 92%, transparent)`,
    pointerEvents: "none",
    animationName: {
      default: dropFade,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "150ms",
    animationTimingFunction: "ease",
    animationFillMode: "both",
  },
  dropFrame: {
    flex: 1,
    display: "grid",
    placeItems: "center",
    padding: 24,
    borderRadius: radii.lg,
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderColor: `color-mix(in srgb, ${colors.ink} 16%, transparent)`,
    backgroundColor: `color-mix(in srgb, ${colors.tray} 42%, transparent)`,
  },
  dropHint: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 8,
    maxWidth: 360,
    textAlign: "center",
    animationName: {
      default: dropLift,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "180ms",
    animationTimingFunction: layout.ease,
    animationFillMode: "both",
  },
  dropHintIcon: {
    display: "grid",
    placeItems: "center",
    width: 48,
    height: 48,
    marginBottom: 4,
    borderRadius: radii.lg,
    backgroundColor: colors.card,
    boxShadow: shadows.pop,
    color: colors.ink,
  },
  dropHintTitle: {
    fontSize: 14,
    fontWeight: 500,
    letterSpacing: "-0.01em",
    color: colors.strong,
  },
  dropHintDesc: {
    fontSize: 12,
    lineHeight: 1.5,
    color: colors.muted,
    textWrap: "balance",
  },
});
