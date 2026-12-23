// The copy, quote and save-as-task buttons under a message: quiet until the message is hovered or focused, then a check for a
// moment after copying (no toast; docs/design-system.md, feedback rules).

import * as stylex from "@stylexjs/stylex";
import { useContext } from "react";
import { IconButton } from "@/components/ui/IconButton";
import { Tooltip } from "@/components/ui/Tooltip";
import { useCopyFeedback } from "@/components/ui/useCopyFeedback";
import { IconArrowCornerUpLeft, IconCheckCircle2, IconCheckmark2, IconSquareBehindSquare1 } from "@/icons/central";
import { messageHoverMarker } from "@/theme/markers.stylex";
import { colors, radii } from "@/theme/tokens.stylex";
import { useT } from "../../i18n.ts";
import { NewTaskActionContext } from "../tasks/newTaskContext.ts";
import { QuoteActionsContext, wholeMessage } from "./quoting.ts";

export function MessageCopy({
  text,
  seq,
  rest = "dim",
}: {
  text: string;
  /** The entry a quote of it leads back to. */
  seq?: number;
  /** At rest: faint, or hidden until hovered. */
  rest?: "dim" | "hidden";
}) {
  const t = useT();
  const { copied, copy } = useCopyFeedback();
  const saveAsTask = useContext(NewTaskActionContext);
  const { quote } = useContext(QuoteActionsContext);
  const label = copied ? t("tool.copied") : t("composer.copy");
  return (
    <span {...stylex.props(styles.group)}>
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
      {quote && seq !== undefined && text.trim() && (
        <Tooltip content={t("chat.quote")} side="bottom">
          <IconButton
            icon={IconArrowCornerUpLeft}
            label={t("chat.quote")}
            title=""
            size="sm"
            iconSize={14}
            xstyle={[styles.button, rest === "hidden" && styles.hidden]}
            onClick={(event) => quote({ text: wholeMessage(event.currentTarget, text), ...(seq ? { seq } : {}) })}
          />
        </Tooltip>
      )}
      {saveAsTask && text.trim() && (
        <Tooltip content={t("tasks.saveFromMessage")} side="bottom">
          <IconButton
            icon={IconCheckCircle2}
            label={t("tasks.saveFromMessage")}
            title=""
            size="sm"
            iconSize={14}
            xstyle={[styles.button, rest === "hidden" && styles.hidden]}
            onClick={() => saveAsTask(text)}
          />
        </Tooltip>
      )}
    </span>
  );
}

const styles = stylex.create({
  group: {
    display: "inline-flex",
    alignItems: "center",
    gap: 2,
  },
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
