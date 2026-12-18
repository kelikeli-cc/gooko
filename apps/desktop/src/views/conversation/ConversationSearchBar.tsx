// Lightweight in-conversation ⌘F search bar: queries server FTS5 scoped to the current conversation,
// shows match count (e.g. 3 / 18), and steps cleanly through matches with ↑/↓ and Enter/Shift+Enter.

import * as stylex from "@stylexjs/stylex";
import { type KeyboardEvent, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { IconButton } from "@/components/ui/IconButton";
import { Spinner } from "@/components/ui/Spinner";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconChevronDownMedium, IconChevronTopMedium, IconCrossMedium, IconMagnifyingGlass } from "@/icons/central";
import { colors, radii, shadows, typography } from "@/theme/tokens.stylex";
import type { GookoClient, SearchMessageHit } from "../../client.ts";
import { modalIsOpen } from "../../components/focusTrap.ts";
import { HighlightedSnippet } from "../../components/HighlightedSnippet.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { isPrimaryModifier } from "../../keys.ts";
import { searchTerms, useSearchHighlights } from "./useSearchHighlights.ts";

export interface ConversationSearchBarProps {
  client: GookoClient;
  conversationId: string;
  focusTick?: number;
  onJumpToSeq: (seq: number) => void;
  onClose: () => void;
}

export function ConversationSearchBar({ client, conversationId, focusTick = 0, onJumpToSeq, onClose }: ConversationSearchBarProps) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement>(null);
  const barRef = useRef<HTMLElement>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<readonly SearchMessageHit[]>([]);
  // The query `hits` answer (the input runs ahead of them while the next search is on its way).
  const [hitsQuery, setHitsQuery] = useState("");
  const [total, setTotal] = useState(0);
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [offline, setOffline] = useState(false);
  const reqIdRef = useRef(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: focusTick re-focuses and selects the input whenever ⌘F is pressed while already open
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusTick]);

  useEffect(() => {
    const trimmed = query.trim();
    const myId = ++reqIdRef.current;
    if (!trimmed) {
      setHits([]);
      setTotal(0);
      setIndex(0);
      setLoading(false);
      setOffline(false);
      return;
    }
    setLoading(true);
    const timer = window.setTimeout(() => {
      void client
        .search({
          query: trimmed,
          scope: "conversation",
          conversationId,
          kinds: ["message"],
          limit: 200,
        })
        .then((res) => {
          if (reqIdRef.current !== myId) return;
          setHits(res.messages);
          setHitsQuery(trimmed);
          setTotal(res.totalMessages ?? res.messages.length);
          setOffline(Boolean(res.offline));
          setIndex(0);
          setLoading(false);
          if (res.messages[0]) {
            onJumpToSeq(res.messages[0].seq);
          }
        })
        .catch(() => {
          if (reqIdRef.current !== myId) return;
          setHits([]);
          setTotal(0);
          setLoading(false);
        });
    }, 140);
    return () => {
      reqIdRef.current += 1;
      window.clearTimeout(timer);
    };
  }, [client, conversationId, query, onJumpToSeq]);

  // `hits` are sorted newest-first (seq DESC): index 0 is newest (bottom of chat), higher index is older (upward in chat).
  const step = useCallback(
    (delta: number) => {
      if (loading || hits.length === 0) return;
      const next = (index + delta + hits.length) % hits.length;
      setIndex(next);
      const hit = hits[next];
      if (hit) onJumpToSeq(hit.seq);
    },
    [loading, hits, index, onJumpToSeq],
  );

  const onSearchWinKey = useEffectEvent((e: globalThis.KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || inputRef.current?.closest("[inert]")) return;
    if (modalIsOpen()) return;
    if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (isPrimaryModifier(e) && !e.altKey && e.key.toLowerCase() === "g") {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
    }
  });

  // Window-level Esc (closes even after clicking into chat) and ⌘G / ⌘⇧G (Find Next / Prev).
  useEffect(() => {
    const onWinKey = (e: globalThis.KeyboardEvent) => onSearchWinKey(e);
    window.addEventListener("keydown", onWinKey);
    return () => window.removeEventListener("keydown", onWinKey);
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === "Enter") {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      step(1);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      step(-1);
    }
  };

  const trimmed = query.trim();
  const terms = useMemo(() => (trimmed && hits.length > 0 ? searchTerms(hitsQuery, hits) : []), [trimmed, hitsQuery, hits]);
  useSearchHighlights(barRef, terms);
  const capped = total > hits.length;
  const activeHit = !loading ? hits[index] : undefined;
  const counterText = !trimmed ? "" : loading ? "" : hits.length === 0 ? t("search.noMatches") : `${index + 1} / ${hits.length}${capped ? "+" : ""}`;

  return (
    <search ref={barRef} {...stylex.props(styles.bar)} aria-label={t("search.inConversation")}>
      <div {...stylex.props(styles.row)}>
        <Icon icon={IconMagnifyingGlass} size={14} className={stylex.props(styles.icon).className} />
        <input
          ref={inputRef}
          type="text"
          value={query}
          placeholder={t("search.inConversationPlaceholder")}
          aria-label={t("search.inConversation")}
          {...stylex.props(styles.input)}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {query && (
          <Tooltip content={t("common.clear")} side="bottom">
            <IconButton
              icon={IconCrossMedium}
              size="sm"
              label={t("common.clear")}
              title=""
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
            />
          </Tooltip>
        )}
        {offline && trimmed && !loading && (
          <Badge size="sm" tone="warning">
            {t("search.offlineBadge")}
          </Badge>
        )}
        {loading ? <Spinner size={12} /> : counterText ? <span {...stylex.props(styles.counter)}>{counterText}</span> : null}
        <div {...stylex.props(styles.divider)} aria-hidden="true" />
        <Tooltip content={t("search.prevMatch")} shortcut="↑" side="bottom">
          <IconButton
            icon={IconChevronTopMedium}
            size="sm"
            label={t("search.prevMatch")}
            title=""
            disabled={loading || hits.length === 0}
            onClick={() => step(1)}
          />
        </Tooltip>
        <Tooltip content={t("search.nextMatch")} shortcut="↓" side="bottom">
          <IconButton
            icon={IconChevronDownMedium}
            size="sm"
            label={t("search.nextMatch")}
            title=""
            disabled={loading || hits.length === 0}
            onClick={() => step(-1)}
          />
        </Tooltip>
        <Tooltip content={t("common.close")} shortcut="Esc" side="bottom">
          <IconButton icon={IconCrossMedium} size="sm" label={t("common.close")} title="" onClick={onClose} />
        </Tooltip>
      </div>
      {activeHit?.snippet && (
        <div {...stylex.props(styles.snippet)} dir="auto">
          <HighlightedSnippet text={activeHit.snippet} spans={activeHit.highlights} />
        </div>
      )}
    </search>
  );
}

const styles = stylex.create({
  bar: {
    position: "absolute",
    top: 10,
    right: 16,
    zIndex: 14,
    display: "flex",
    flexDirection: "column",
    width: "min(360px, calc(100% - 32px))",
    borderRadius: radii.md,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: colors.lineStrong,
      ":focus-within": colors.focus,
    },
    backgroundColor: colors.panel,
    boxShadow: shadows.card,
    overflow: "hidden",
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: 4,
    height: 36,
    paddingLeft: 10,
    paddingRight: 5,
  },
  snippet: {
    paddingTop: 5,
    paddingRight: 10,
    paddingBottom: 6,
    paddingLeft: 10,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.line,
    fontSize: 12,
    lineHeight: 1.45,
    color: colors.muted,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  icon: {
    flexShrink: 0,
    color: colors.muted,
  },
  input: {
    flex: 1,
    minWidth: 0,
    height: "100%",
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.ink,
    fontSize: 13,
    outline: "none",
    "::placeholder": {
      color: colors.muted,
    },
  },
  counter: {
    flexShrink: 0,
    fontSize: 11.5,
    fontFamily: typography.mono,
    fontVariantNumeric: "tabular-nums",
    color: colors.muted,
    paddingInline: 4,
    whiteSpace: "nowrap",
  },
  divider: {
    width: 1,
    height: 16,
    backgroundColor: colors.line,
    marginInline: 2,
    flexShrink: 0,
  },
});
