import { Tooltip as Base } from "@base-ui/react/tooltip";
import * as stylex from "@stylexjs/stylex";
import type { ReactElement, ReactNode } from "react";
import { colors } from "@/theme/tokens.stylex";
import { away, floatingStyles, tooltipAway } from "./floating.tsx";
import { sx, type XStyle } from "./sx.ts";

export type TooltipProps = {
  content: ReactNode;
  /** A key or chord shown after the text (⌘K). */
  shortcut?: string;
  /** The trigger: an element that takes a ref and spreads the props it is given. */
  children: ReactElement;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  /** Wait before it shows on hover; the provider's when not given. */
  delay?: number;
  disabled?: boolean;
  xstyle?: XStyle;
};

/** Waits and grouping for every tooltip in the window: once one is open, the next shows at once. */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <Base.Provider delay={500} closeDelay={0} timeout={300}>
      {children}
    </Base.Provider>
  );
}

/**
 * A small dark label for one control: on hover after a short wait, at once under keyboard focus; gone on Escape,
 * on leave and on a click. Never put buttons or links in it.
 */
/**
 * Focus given back to the trigger by something closing (a menu after Escape or a pick, a popover): it came from an
 * element on its way out or already gone. A tooltip opening then would take the next Escape (meant for the dialog the
 * menu sat in) and show a label the person didn't ask for.
 */
function focusReturned(event: Event | undefined) {
  const from = (event as FocusEvent | undefined)?.relatedTarget;
  return !(from instanceof Element) || !from.isConnected || from.closest("[data-ending-style]") != null;
}

export function Tooltip({ content, shortcut, children, side = "top", align = "center", delay, disabled, xstyle }: TooltipProps) {
  const empty = content == null || typeof content === "boolean" || content === "";
  return (
    <Base.Root
      disabled={disabled || empty}
      onOpenChange={(open, details) => {
        if (open && details.reason === "trigger-focus" && focusReturned(details.event)) details.cancel();
      }}
    >
      <Base.Trigger render={children} delay={delay} />
      <Base.Portal>
        <Base.Positioner side={side} align={align} sideOffset={6} collisionPadding={8} className={sx(floatingStyles.positioner)}>
          <Base.Popup
            className={(s) =>
              sx(floatingStyles.tooltip, away(s) && tooltipAway[s.side as keyof typeof tooltipAway], s.instant != null && styles.instant, xstyle)
            }
          >
            <span {...stylex.props(styles.text)} dir="auto">
              {content}
            </span>
            {shortcut && <kbd {...stylex.props(styles.keys)}>{shortcut}</kbd>}
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}

const styles = stylex.create({
  instant: { transitionDuration: "0s" },
  text: { minWidth: 0, overflowWrap: "anywhere" },
  keys: {
    flex: "none",
    margin: 0,
    font: "inherit",
    fontFeatureSettings: '"tnum"',
    letterSpacing: "0.02em",
    color: colors.onTooltip,
    opacity: 0.6,
    whiteSpace: "nowrap",
  },
});
