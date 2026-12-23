// The copy button under a message: quiet until the message is hovered or focused, then a check for a moment after
// copying (no toast; docs/design-system.md, feedback rules).

import * as stylex from "@stylexjs/stylex";
import { IconButton } from "@/components/ui/IconButton";
import { Tooltip } from "@/components/ui/Tooltip";
import { useCopyFeedback } from "@/components/ui/useCopyFeedback";
import { IconCheckmark2, IconSquareBehindSquare1 } from "@/icons/central";
import { messageHoverMarker } from "@/theme/markers.stylex";
import { colors, radii } from "@/theme/tokens.stylex";
import { useT } from "../../i18n.ts";

export function MessageCopy({ text, rest = "dim" }: { text: string /** At rest: faint, or hidden until hovered. */; rest?: "dim" | "hidden" }) {
  const t = useT();
  const { copied, copy } = useCopyFeedback();
  const label = copied ? t("tool.copied") : t("composer.copy");
  return (
    <Tooltip content={label} side="bottom">
      <IconButton
        icon={copied ? IconCheckmark2 : IconSquareBehindSquare1}
        label={label}
        title=""
        size="sm"
        iconSize={14}
        xstyle={[styles.button, rest === "hidden" && styles.hidden, copied && styles.copied]}
        onClick={() => void copy(text)}
      />
    </Tooltip>
  );
}

const styles = stylex.create({
  button: {
    flexShrink: 0,
    width: 22,
    height: 22,
    padding: 0,
    borderRadius: radii.sm,
    color: { default: colors.muted, ":hover": colors.ink },
    opacity: {
      default: 0.55,
      ":focus-visible": 1,
      [stylex.when.ancestor(":hover", messageHoverMarker)]: 1,
      [stylex.when.ancestor(":focus-within", messageHoverMarker)]: 1,
    },
    transitionProperty: "opacity, background-color, color",
    transitionDuration: "140ms",
  },
  hidden: {
    opacity: {
      default: 0,
      ":focus-visible": 1,
      [stylex.when.ancestor(":hover", messageHoverMarker)]: 1,
      [stylex.when.ancestor(":focus-within", messageHoverMarker)]: 1,
    },
  },
  copied: { opacity: 1, color: { default: colors.ok, ":hover": colors.ok } },
});
