// What a sent message replies to, over its bubble: two muted lines at most, a click away from the original.

import * as stylex from "@stylexjs/stylex";
import { useContext } from "react";
import { IconTextQuote } from "@/icons/central";
import { colors, fontSize, lineHeight, motion } from "@/theme/tokens.stylex";
import type { MessageQuote } from "../../../../../src/protocol.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { QuoteActionsContext } from "./quoting.ts";

export function QuotedPassage({ quote }: { quote: MessageQuote }) {
  const t = useT();
  const { jumpTo } = useContext(QuoteActionsContext);
  const { seq } = quote;
  const inner = (
    <>
      <span {...stylex.props(styles.icon)} aria-hidden="true">
        <Icon icon={IconTextQuote} />
      </span>
      <span {...stylex.props(styles.text)}>{quote.text}</span>
    </>
  );
  if (!seq || !jumpTo) return <div {...stylex.props(styles.line)}>{inner}</div>;
  return (
    <button type="button" {...stylex.props(styles.line, styles.link)} aria-label={t("chat.quoteOpen", { text: quote.text })} onClick={() => jumpTo(seq)}>
      {inner}
    </button>
  );
}

const styles = stylex.create({
  line: {
    display: "flex",
    alignItems: "flex-start",
    gap: 6,
    maxWidth: "100%",
    padding: 0,
    paddingInline: 4,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.muted,
    fontFamily: "inherit",
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    textAlign: "start",
  },
  link: {
    color: { default: colors.muted, ":hover": colors.ink },
    transitionProperty: "color",
    transitionDuration: motion.fast,
  },
  icon: { display: "grid", flex: "none", alignItems: "center", height: lineHeight.body, opacity: 0.8 },
  text: {
    display: "-webkit-box",
    minWidth: 0,
    overflow: "hidden",
    overflowWrap: "anywhere",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
  },
});
