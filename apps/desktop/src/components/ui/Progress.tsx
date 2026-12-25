import { Progress as Base } from "@base-ui/react/progress";
import * as stylex from "@stylexjs/stylex";
import { colors, layout, motion, radii } from "@/theme/tokens.stylex";
import { sx } from "./sx.ts";

export type ProgressProps = {
  value: number;
  max?: number;
  /** What it measures: its accessible name, the same all along. */
  label: string;
  /** How far it is, in words; without it, in percent. */
  valueText?: string;
  /** sm 3 px high · md 5 px */
  size?: "sm" | "md";
};

/** A bar that fills as something gets done. */
export function Progress({ value, max = 100, label, valueText, size = "sm" }: ProgressProps) {
  return (
    <Base.Root value={value} max={max} aria-label={label} getAriaValueText={valueText ? () => valueText : undefined}>
      <Base.Track className={sx(styles.track, size === "md" && styles.md)}>
        {/* Not Base.Indicator, which grows by its width: that lays the page out again on every step. */}
        <div {...stylex.props(styles.fill)} style={{ transform: `scaleX(${max > 0 ? value / max : 0})` }} />
      </Base.Track>
    </Base.Root>
  );
}

const styles = stylex.create({
  track: { height: 3, borderRadius: radii.pill, backgroundColor: colors.chip, overflow: "hidden" },
  md: { height: 5 },
  fill: {
    height: "100%",
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
    transformOrigin: "left center",
    transitionProperty: "transform",
    transitionDuration: motion.base,
    transitionTimingFunction: layout.ease,
  },
});
