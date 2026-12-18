import * as stylex from "@stylexjs/stylex";
import type { ComponentPropsWithRef } from "react";
import { withClass, type XStyle } from "./sx.ts";

export type SpinnerProps = Omit<ComponentPropsWithRef<"svg">, "children" | "width" | "height" | "viewBox"> & {
  size?: number;
  /** Announced as a status; without it the spinner is decoration. */
  label?: string;
  xstyle?: XStyle;
};

/** A ring that turns while something runs. It keeps turning (slowly) under reduced motion: it is the only sign of work. */
export function Spinner({ size = 14, label, className, xstyle, ...rest }: SpinnerProps) {
  return (
    // biome-ignore lint/a11y/noSvgWithoutTitle: named by aria-label when it has a label, else hidden
    <svg
      {...rest}
      {...withClass(className, stylex.props(styles.spinner, xstyle))}
      data-gooko-spinner=""
      viewBox="0 0 16 16"
      width={size}
      height={size}
      {...(label ? { role: "status", "aria-label": label } : { "aria-hidden": true })}
    >
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity="0.18" strokeWidth="1.8" />
      <path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

const spin = stylex.keyframes({ to: { rotate: "360deg" } });

const styles = stylex.create({
  spinner: {
    display: "inline-block",
    flex: "none",
    verticalAlign: "middle",
    animationName: spin,
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
    animationDuration: { default: "800ms", "@media (prefers-reduced-motion: reduce)": "2400ms" },
  },
});
