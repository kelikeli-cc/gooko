// What a heading or a row folds away: the part that opens under it, and the chevron that says it does.
import * as stylex from "@stylexjs/stylex";
import type { ComponentPropsWithRef } from "react";
import { IconChevronDownMedium, IconChevronRightMedium } from "@/icons/central";
import { layout, motion } from "@/theme/tokens.stylex";
import { Icon } from "../../icon.tsx";
import { sx, type XStyle } from "./sx.ts";

/** `down`: points down and turns over, for one at the end of a row; else it points at what follows and turns down. */
export function FoldChevron({ open, down, xstyle }: { open: boolean; down?: boolean; xstyle?: XStyle }) {
  return (
    <Icon
      icon={down ? IconChevronDownMedium : IconChevronRightMedium}
      size={12}
      className={sx(styles.chevron, xstyle, open && (down ? styles.turnedOver : styles.turnedDown))}
    />
  );
}

/** Opens to the height of what it holds. Closed, it stays in the page, out of reach of Tab and of a screen reader. */
export function Fold({
  open,
  xstyle,
  clip,
  children,
  ...rest
}: Omit<ComponentPropsWithRef<"div">, "className" | "style" | "inert"> & {
  open: boolean;
  xstyle?: XStyle;
  /** For the part that cuts off what does not fit yet: say, room for the focus rings at its edge. */
  clip?: XStyle;
}) {
  return (
    <div {...rest} {...stylex.props(styles.fold, open && styles.foldOpen, xstyle)} inert={!open}>
      <div {...stylex.props(styles.clip, clip)}>{children}</div>
    </div>
  );
}

const styles = stylex.create({
  chevron: {
    flexShrink: 0,
    transitionProperty: "transform, color, opacity",
    transitionDuration: `${motion.base}, ${motion.fast}, ${motion.fast}`,
    transitionTimingFunction: `${layout.ease}, ease, ease`,
  },
  turnedDown: { transform: "rotate(90deg)" },
  turnedOver: { transform: "rotate(180deg)" },
  fold: {
    display: "grid",
    gridTemplateRows: "0fr",
    opacity: 0,
    transitionProperty: "grid-template-rows, opacity",
    transitionDuration: `${motion.panel}, ${motion.base}`,
    transitionTimingFunction: `${layout.ease}, ease`,
  },
  foldOpen: { gridTemplateRows: "1fr", opacity: 1 },
  clip: { minWidth: 0, minHeight: 0, overflow: "hidden" },
});
