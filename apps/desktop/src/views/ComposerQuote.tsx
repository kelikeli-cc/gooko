// What the message being written replies to: one quiet line at the top of the composer card, removed with its cross.

import * as stylex from "@stylexjs/stylex";
import { useCallback, useState, useSyncExternalStore } from "react";
import { IconButton } from "@/components/ui/IconButton";
import { IconCrossMedium, IconTextQuote } from "@/icons/central";
import { colors, controlHeight, fontSize, layout, lineHeight, motion } from "@/theme/tokens.stylex";
import type { MessageQuote } from "../client.ts";
import { draftStore } from "../drafts.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";

/** The draft's quote (`draftStore`), out of sight once its message is on its way (`setSendingQuote`), as its words are. */
export function useDraftQuote(draftKey: string | undefined) {
  const subscribe = useCallback((listener: () => void) => (draftKey ? draftStore.subscribe(listener) : () => undefined), [draftKey]);
  const stored = useSyncExternalStore(subscribe, () => (draftKey ? draftStore.getQuote(draftKey) : undefined));
  const [sending, setSendingQuote] = useState<MessageQuote>();
  const setQuote = useCallback((quote: MessageQuote | undefined) => draftKey && draftStore.setQuote(draftKey, quote), [draftKey]);
  return { draftQuote: stored === sending ? undefined : stored, setQuote, setSendingQuote };
}

export function ComposerQuote({ quote, onRemove }: { quote?: MessageQuote /** None: it stays, as in a queued message. */; onRemove?: () => void }) {
  const t = useT();
  if (!quote) return null;
  return (
    <div role="note" aria-label={t("composer.quote")} {...stylex.props(styles.bar, !onRemove && styles.fixed)}>
      <span {...stylex.props(styles.icon)} aria-hidden="true">
        <Icon icon={IconTextQuote} />
      </span>
      <span {...stylex.props(styles.text)} title={quote.text}>
        {quote.text}
      </span>
      {onRemove && <IconButton icon={IconCrossMedium} label={t("composer.removeQuote")} size="sm" iconSize={12} xstyle={styles.remove} onClick={onRemove} />}
    </div>
  );
}

const arrive = stylex.keyframes({ from: { opacity: 0, transform: "translateY(3px)" } });

const styles = stylex.create({
  bar: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    minHeight: controlHeight.lg,
    marginTop: 6,
    marginInline: 6,
    paddingLeft: 10,
    paddingRight: 4,
    borderRadius: 12,
    backgroundColor: colors.chip,
    color: colors.muted,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    animationName: arrive,
    animationDuration: motion.base,
    animationTimingFunction: layout.ease,
  },
  fixed: { paddingRight: 10 },
  icon: { display: "grid", flex: "none" },
  text: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  // Its corner follows the bar's, 4 px in.
  remove: { borderRadius: 8 },
});
