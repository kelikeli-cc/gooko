// Collapsible user message bubble: folds tall pasted logs/prompts past ~10 rendered lines with a soft bubble-matched
// fade. The fade says there is more; the chevron on it shows while the message is hovered or focused, and the whole
// faded strip opens it (iOS, with no hover, keeps its visible pill). Zero overhead for short messages.

import * as stylex from "@stylexjs/stylex";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconChevronDownMedium } from "@/icons/central";
import { MentionText } from "../../components/MentionChip.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { mightNeedUserMessageCollapse, shouldCollapseUserMessageHeight } from "../../turnFolding.ts";
import { conversationStyles as styles } from "./conversation.styles.ts";
import { usePersistedOpen } from "./expandState.tsx";

export interface CollapsibleUserBubbleProps {
  readonly text: string;
  readonly fromAssistant?: boolean;
  readonly highlighted?: boolean;
  readonly stateKey?: string;
}

export const CollapsibleUserBubble = memo(function CollapsibleUserBubble({ text, fromAssistant, highlighted, stateKey }: CollapsibleUserBubbleProps) {
  const t = useT();
  const candidate = mightNeedUserMessageCollapse(text);
  const [collapsible, setCollapsible] = useState(false);
  const [expanded, setExpanded] = usePersistedOpen(stateKey);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);

  // Measure synchronously before paint so tall messages never flash uncollapsed, and re-measure on pane resize.
  // biome-ignore lint/correctness/useExhaustiveDependencies: text changes can alter rendered scrollHeight
  useLayoutEffect(() => {
    if (!candidate) {
      setCollapsible(false);
      return;
    }
    const el = textRef.current;
    if (!el) return;
    const measure = () => {
      const next = shouldCollapseUserMessageHeight(el.scrollHeight);
      setCollapsible((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [candidate, text]);

  // Auto-expand when jumped to via search so matched lines inside the folded region become immediately visible.
  useEffect(() => {
    if (highlighted && collapsible) setExpanded(true);
  }, [highlighted, collapsible, setExpanded]);

  const collapsed = collapsible && !expanded;

  const handleToggle = () => {
    if (expanded) {
      setExpanded(false);
      // If the reader scrolled far down an expanded message before collapsing it, pull the bubble's top back into view.
      requestAnimationFrame(() => {
        const bubble = bubbleRef.current;
        if (!bubble) return;
        const scroller = bubble.closest("[data-chat-scroll]");
        if (!scroller) return;
        const bRect = bubble.getBoundingClientRect();
        const sRect = scroller.getBoundingClientRect();
        if (bRect.top < sRect.top + 16) {
          bubble.scrollIntoView({ block: "nearest" });
        }
      });
    } else {
      setExpanded(true);
    }
  };

  const toggle = (
    <button
      type="button"
      aria-expanded={expanded}
      aria-label={expanded ? t("tool.showLess") : t("tool.showAll")}
      onClick={handleToggle}
      {...stylex.props(
        styles.msgUserToggle,
        collapsed ? styles.msgUserToggleOver : styles.msgUserToggleUnder,
        fromAssistant && styles.msgUserToggleFromAssistant,
      )}
    >
      <Icon icon={IconChevronDownMedium} size={12} className={stylex.props(styles.msgUserToggleIcon, expanded && styles.msgUserToggleIconOpen).className} />
    </button>
  );

  return (
    <div ref={bubbleRef} {...stylex.props(styles.msgUser, fromAssistant && styles.msgUserFromAssistant)}>
      <div ref={textRef} {...stylex.props(styles.msgUserText, collapsed && styles.msgUserTextCollapsed)}>
        <MentionText text={text} />
        {collapsed && <div aria-hidden="true" {...stylex.props(styles.msgUserFade, fromAssistant && styles.msgUserFadeFromAssistant)} />}
        {collapsed && toggle}
      </div>
      {collapsible && expanded && toggle}
    </div>
  );
});
