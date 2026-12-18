import * as stylex from "@stylexjs/stylex";
import type { ComponentPropsWithRef } from "react";
import { colors, layout } from "@/theme/tokens.stylex";
import { useUi } from "@/uiText";
import { withClass, type XStyle } from "./sx.ts";

type Length = number | string;

export type SkeletonProps = Omit<ComponentPropsWithRef<"span">, "children"> & {
  width?: Length;
  height?: Length;
  radius?: Length;
  /** Sits in a box one text line tall (or this tall), the bar centered in it. */
  line?: boolean | Length;
  xstyle?: XStyle;
};

/** The shape of something still loading. Every skeleton sweeps at the same time, so a list breathes as one. */
export function Skeleton({ width = "100%", height = 12, radius, line, className, style, xstyle, ...rest }: SkeletonProps) {
  const bar = (
    <span
      {...(line ? {} : rest)}
      {...withClass(line ? undefined : className, stylex.props(styles.bar, !line && xstyle))}
      style={{ width, height, borderRadius: radius, ...(line ? null : style) }}
      aria-hidden="true"
    />
  );
  if (!line) return bar;
  return (
    <span {...rest} {...withClass(className, stylex.props(styles.line, xstyle))} style={{ height: line === true ? "1lh" : line, ...style }} aria-hidden="true">
      {bar}
    </span>
  );
}

export type LoadingProps = Omit<ComponentPropsWithRef<"div">, "role"> & {
  label?: string;
  xstyle?: XStyle;
};

/** Wraps skeletons: announced as busy, and shown only after 150 ms so a quick load never flashes them. */
export function Loading({ label, className, xstyle, children, ...rest }: LoadingProps) {
  const labels = useUi();
  return (
    <div {...rest} {...withClass(className, stylex.props(styles.loading, xstyle))} role="status" aria-busy="true" aria-label={label ?? labels.loading}>
      {children}
    </div>
  );
}

const sweep = stylex.keyframes({ "60%": { translate: "100% 0" }, "100%": { translate: "100% 0" } });
const fadeIn = stylex.keyframes({ from: { opacity: 0 } });

const styles = stylex.create({
  bar: {
    position: "relative",
    display: "block",
    flex: "none",
    maxWidth: "100%",
    overflow: "hidden",
    borderRadius: 6,
    backgroundColor: colors.skeleton,
    "::after": {
      content: '""',
      position: "absolute",
      inset: 0,
      backgroundImage: `linear-gradient(90deg, transparent, ${colors.skeletonSheen}, transparent)`,
      translate: "-100% 0",
      animationName: sweep,
      animationDuration: "2.2s",
      animationTimingFunction: layout.ease,
      animationIterationCount: "infinite",
      display: { default: "block", "@media (prefers-reduced-motion: reduce)": "none" },
    },
  },
  line: {
    display: "flex",
    alignItems: "center",
    minWidth: 0,
    maxWidth: "100%",
  },
  loading: {
    animationName: fadeIn,
    animationDuration: "300ms",
    animationTimingFunction: "ease",
    animationDelay: "150ms",
    animationFillMode: "both",
  },
});
