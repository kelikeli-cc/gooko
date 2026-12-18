// Isolated floating scroll chrome (top history spinner, jump-to-bottom button, anchor return pill).
// Owns `away` and `nearTop` state locally so scrolling past thresholds never re-renders the heavy message list.

import * as stylex from "@stylexjs/stylex";
import { memo, type RefObject, useEffect, useImperativeHandle, useState } from "react";
import { Spinner } from "@/components/ui/Spinner";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowDown } from "@/icons/central";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { conversationStyles as styles } from "./conversation.styles.ts";

export interface ScrollChromeHandle {
  setScrollState(away: boolean, nearTop: boolean): void;
  setAway(away: boolean): void;
  reset(): void;
}

export const ConversationScrollChrome = memo(function ConversationScrollChrome({
  chromeRef,
  loadingHistory,
  anchorHasNewer,
  streaming,
  onScrollToBottom,
}: {
  chromeRef: RefObject<ScrollChromeHandle | null>;
  loadingHistory: boolean;
  anchorHasNewer?: boolean;
  streaming: boolean;
  onScrollToBottom: () => void;
}) {
  const t = useT();
  const [away, setAway] = useState(false);
  const [nearTop, setNearTop] = useState(false);
  const [showTopLoader, setShowTopLoader] = useState(false);

  useImperativeHandle(
    chromeRef,
    () => ({
      setScrollState(nextAway, nextNearTop) {
        setAway((prev) => (prev === nextAway ? prev : nextAway));
        setNearTop((prev) => (prev === nextNearTop ? prev : nextNearTop));
      },
      setAway(nextAway) {
        setAway((prev) => (prev === nextAway ? prev : nextAway));
      },
      reset() {
        setAway(false);
        setNearTop(false);
      },
    }),
    [],
  );

  // Delay the floating top spinner so local SQLite hits (~1ms) and fast prefetches remain completely invisible.
  useEffect(() => {
    if (!loadingHistory || !nearTop) {
      setShowTopLoader(false);
      return;
    }
    const timer = setTimeout(() => setShowTopLoader(true), 180);
    return () => clearTimeout(timer);
  }, [loadingHistory, nearTop]);

  return (
    <>
      {showTopLoader && (
        <div {...stylex.props(styles.earlierOverlay)} role="status" aria-live="polite" aria-label={t("chat.loading")}>
          <Spinner size={13} />
        </div>
      )}
      {anchorHasNewer ? (
        <button type="button" {...stylex.props(styles.anchorReturnPill)} onClick={onScrollToBottom}>
          <Icon icon={IconArrowDown} size={14} />
          <span>{t("search.backToLatest")}</span>
          {streaming && <span {...stylex.props(styles.jumpBottomDot)} aria-hidden="true" />}
        </button>
      ) : (
        // Always mounted so it fades out as well as in; `inert` keeps the hidden one out of Tab order and a11y tree.
        <Tooltip content={streaming ? t("chat.newMessages") : t("chat.jumpBottom")} side="top" disabled={!away}>
          <button
            type="button"
            {...stylex.props(styles.jumpBottom, !away && styles.jumpBottomHidden)}
            data-streaming={streaming ? "true" : undefined}
            aria-label={streaming ? t("chat.newMessages") : t("chat.jumpBottom")}
            inert={!away}
            onClick={onScrollToBottom}
          >
            <Icon icon={IconArrowDown} size={15} />
            {streaming && <span {...stylex.props(styles.jumpBottomDot)} aria-hidden="true" />}
          </button>
        </Tooltip>
      )}
    </>
  );
});
