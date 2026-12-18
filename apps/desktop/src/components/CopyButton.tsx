// Compact copy button: an IconButton whose icon turns into a check for a moment after copying.

import * as stylex from "@stylexjs/stylex";
import { IconButton } from "@/components/ui/IconButton";
import { Tooltip } from "@/components/ui/Tooltip";
import { useCopyFeedback } from "@/components/ui/useCopyFeedback";
import { IconCheckmark2, IconSquareBehindSquare1 } from "@/icons/central";
import { useT } from "../i18n.ts";
import { rowHoverMarker } from "../theme/markers.stylex.ts";
import { colors, radii } from "../theme/tokens.stylex.ts";

export function CopyButton({ value, label }: { value: string; label: string }) {
  const t = useT();
  const { copied: done, copy } = useCopyFeedback();
  const text = done ? t("session.copied") : label;
  return (
    <Tooltip content={text} side="top">
      <IconButton
        icon={done ? IconCheckmark2 : IconSquareBehindSquare1}
        label={text}
        title=""
        size="sm"
        iconSize={13}
        xstyle={[styles.button, done && styles.done]}
        data-done={done || undefined}
        onClick={() => void copy(value)}
      />
    </Tooltip>
  );
}

const styles = stylex.create({
  button: {
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    width: 22,
    height: 22,
    marginTop: -1,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
    opacity: {
      default: 0.55,
      ":hover": 1,
      ":focus-visible": 1,
      [stylex.when.ancestor(":hover", rowHoverMarker)]: 1,
    },
    transitionProperty: "opacity, background-color, color",
    transitionDuration: "140ms, 120ms, 120ms",
    transitionTimingFunction: "ease",
  },
  done: {
    opacity: 1,
    color: {
      default: colors.ok,
      ":hover": colors.ok,
    },
  },
});
