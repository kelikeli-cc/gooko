import { Slider as Base } from "@base-ui/react/slider";
import * as stylex from "@stylexjs/stylex";
import { colors, shadows } from "@/theme/tokens.stylex";
import { sx, type XStyle } from "./sx.ts";

export type SliderProps = {
  value: number;
  onValueChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  "aria-label": string;
  xstyle?: XStyle;
};

/** One value along a line: drag the thumb, or the arrow keys once it has focus. */
export function Slider({ value, onValueChange, min = 0, max = 100, step = 1, disabled, xstyle, ...rest }: SliderProps) {
  return (
    <Base.Root
      value={value}
      onValueChange={(next) => onValueChange(next)}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      className={sx(styles.root, disabled && styles.disabled, xstyle)}
    >
      <Base.Control className={sx(styles.control)}>
        <Base.Track className={sx(styles.track)}>
          <Base.Indicator className={sx(styles.indicator)} />
          <Base.Thumb aria-label={rest["aria-label"]} className={sx(styles.thumb)} />
        </Base.Track>
      </Base.Control>
    </Base.Root>
  );
}

const styles = stylex.create({
  root: { display: "block", width: "100%" },
  disabled: { opacity: 0.5 },
  control: { display: "flex", alignItems: "center", width: "100%", paddingBlock: 8, touchAction: "none", userSelect: "none" },
  track: { position: "relative", width: "100%", height: 4, borderRadius: 999, backgroundColor: colors.lineStrong },
  indicator: { height: "100%", borderRadius: 999, backgroundColor: colors.button },
  thumb: {
    width: 16,
    height: 16,
    borderRadius: 999,
    backgroundColor: colors.knob,
    boxShadow: shadows.thumb,
    outline: { default: "none", ":has(:focus-visible)": `2px solid ${colors.focus}` },
    outlineOffset: 2,
  },
});
