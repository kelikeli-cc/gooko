// A conversation's history beside it: search its messages, or look through the media, files and links in it, on any day.
// The lists are the server's (`conversations.records.list`). ⌘F opens it; a pick goes to the message in the chat.

import * as stylex from "@stylexjs/stylex";
import { type KeyboardEvent, memo, type RefObject, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { DatePicker } from "@/components/ui/DatePicker";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconButton } from "@/components/ui/IconButton";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Spinner } from "@/components/ui/Spinner";
import { TextField } from "@/components/ui/TextField";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowDown, IconArrowUp, IconCalendar1, IconCrossMedium, IconMagnifyingGlass } from "@/icons/central";
import type { RecordKind } from "../../../../../src/protocol.ts";
import type { GookoClient } from "../../client.ts";
import { modalIsOpen } from "../../components/focusTrap.ts";
import { ImageLightbox } from "../../components/LazyImageLightbox.tsx";
import { dayOf } from "../../days.ts";
import { showFile } from "../../files/previewStore.ts";
import { fileResolver, isVideoMime } from "../../files/resolver.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { isPrimaryModifier } from "../../keys.ts";
import { fullDate, monthName } from "../../time.ts";
import { galleryEntry } from "../conversation/galleryCatalog.ts";
import { searchTerms, useSearchHighlights } from "../conversation/useSearchHighlights.ts";
import { FileRow, LinkRow, MediaCell, MessageRow, sourceOf } from "./HistoryRows.tsx";
import { historyStyles as styles } from "./history.styles.ts";
import { byDay, byMonth, daySpan, EMPTY_SEARCH, type HistorySearch, isNarrowed } from "./historySearch.ts";
import { type RecordOf, useConversationRecords } from "./useConversationRecords.ts";
import { useDayName } from "./useDayName.ts";

const TYPING_PAUSE_MS = 140;
const KINDS = ["message", "media", "file", "link"] as const satisfies readonly RecordKind[];
const NO_TERMS: readonly string[] = [];

export interface ConversationHistoryProps {
  client: GookoClient;
  conversationId: string;
  /** What to call the one who answers (an assistant's own chat). */
  assistantName?: string;
  /** The conversation is working on an answer: the lists are asked for again once it has one. */
  running: boolean;
  /** Changes when ⌘F is pressed: back to the search field, its words selected. */
  focusTick: number;
  /** What was looked for when the panel last closed on a pick; kept up to date here. */
  remembered: RefObject<HistorySearch | undefined>;
  /** Where the messages are: the words found are marked there. */
  chat: RefObject<HTMLElement | null>;
  /** The panel lies over the chat: only a pick goes there, not each step through the results. */
  floating?: boolean;
  onGoTo: (seq: number) => void;
  onClose: () => void;
}

export function ConversationHistory({
  client,
  conversationId,
  assistantName,
  running,
  focusTick,
  remembered,
  chat,
  floating = false,
  onGoTo,
  onClose,
}: ConversationHistoryProps) {
  const t = useT();
  const dayName = useDayName();
  const [search, setSearch] = useState<HistorySearch>(() => remembered.current ?? EMPTY_SEARCH);
  const [text, setText] = useState(search.query);
  const [composing, setComposing] = useState(false);
  /** The message last gone to (its `seq`: a new answer moves the rows down). */
  const [activeSeq, setActiveSeq] = useState<number>();
  const input = useRef<HTMLInputElement>(null);
  const viewport = useRef<HTMLDivElement>(null);

  const change = useCallback(
    (part: Partial<HistorySearch>) => {
      const next = { ...(remembered.current ?? EMPTY_SEARCH), ...part };
      remembered.current = next;
      setSearch(next);
      setActiveSeq(undefined);
      viewport.current?.scrollTo({ top: 0 });
    },
    [remembered],
  );

  // An input method's half-typed letters are not looked for.
  useEffect(() => {
    if (composing || text === search.query) return;
    const timer = window.setTimeout(() => change({ query: text }), text.trim() ? TYPING_PAUSE_MS : 0);
    return () => window.clearTimeout(timer);
  }, [text, composing, search.query, change]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: focusTick is ⌘F pressed again
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, [focusTick]);

  const found = useConversationRecords(client, conversationId, search, running);
  const messages = useMemo(() => found.records.filter((record) => record.kind === "message"), [found.records]);
  const media = useMemo(() => found.records.filter((record) => record.kind === "media"), [found.records]);
  const query = search.query.trim();
  // One string: another page with the same words in it does not read the whole chat again.
  const words = useMemo(() => (found.asked && messages.length > 0 ? searchTerms(found.asked, messages).join("\n") : ""), [found.asked, messages]);
  const terms = useMemo(() => (words ? words.split("\n") : NO_TERMS), [words]);
  useSearchHighlights(chat, terms);

  // Found by words, few come from the same day: each row says its own then.
  const days = useMemo(() => (query || search.day ? undefined : byDay(messages)), [messages, query, search.day]);
  const active = messages.findIndex(({ seq }) => seq === activeSeq);
  const pick = useCallback(
    (seq: number) => {
      setActiveSeq(seq);
      onGoTo(seq);
    },
    [onGoTo],
  );

  /** Newest first: down is back in time. */
  const step = (delta: number) => {
    const seq = messages[Math.max(0, Math.min(messages.length - 1, active + delta))]?.seq;
    if (found.stale || seq === undefined) return;
    viewport.current?.querySelector(`[data-history-seq="${seq}"]`)?.scrollIntoView({ block: "nearest" });
    if (floating) setActiveSeq(seq);
    else pick(seq);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (e.key === "Enter" && floating) {
      e.preventDefault();
      const chosen = messages[Math.max(0, active)];
      if (chosen && !found.stale) pick(chosen.seq);
    } else if (e.key === "Enter" || e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      step(e.key === "ArrowUp" || (e.key === "Enter" && e.shiftKey) ? -1 : 1);
    }
  };

  const onWindowKey = useEffectEvent((e: globalThis.KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || modalIsOpen()) return;
    if (!isPrimaryModifier(e) || e.altKey || e.key.toLowerCase() !== "g") return;
    e.preventDefault();
    step(e.shiftKey ? -1 : 1);
  });
  useEffect(() => {
    const handler = (e: globalThis.KeyboardEvent) => onWindowKey(e);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const end = useMoreAtEnd(viewport, found.more);
  const tabs = useMemo(() => KINDS.map((value) => ({ value, label: t(`history.tab.${value}`) })), [t]);
  const span = search.day ? daySpan(search.day) : undefined;
  const dayLabel = span ? fullDate(span.sinceMs) : undefined;
  const narrowed = isNarrowed(search);

  const messageRow = (record: RecordOf<"message">) => (
    <MessageRow key={record.seq} record={record} assistantName={assistantName} active={record.seq === activeSeq} underDay={days !== undefined} onPick={pick} />
  );

  const empty = () => {
    if (found.pending) return null;
    if (found.offline && !(search.kind === "message" && query))
      return <EmptyState bare icon={null} title={t("history.offline")} text={t("history.offlineHint")} />;
    if (found.error) return <EmptyState bare icon={null} title={t("history.failed")} text={found.error} />;
    return <EmptyState bare icon={null} title={narrowed ? t("search.emptyTitle") : t(`history.empty.${search.kind}`)} />;
  };

  return (
    <aside
      {...stylex.props(styles.panel)}
      aria-label={t("history.title")}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing) return;
        e.preventDefault();
        onClose();
      }}
    >
      <search {...stylex.props(styles.search)}>
        <TextField
          ref={input}
          xstyle={styles.field}
          prefix={
            <span {...stylex.props(styles.fieldIcon)}>
              <Icon icon={IconMagnifyingGlass} />
            </span>
          }
          suffix={
            query ? (
              <span {...stylex.props(styles.fieldEnd)}>
                {found.stale && <Spinner size={12} />}
                {messages.length > 0 && (
                  <>
                    <Tooltip content={t("history.previous")} shortcut="⇧⌘G" side="bottom">
                      <IconButton size="sm" icon={IconArrowUp} label={t("history.previous")} title="" disabled={active <= 0} onClick={() => step(-1)} />
                    </Tooltip>
                    <Tooltip content={t("history.next")} shortcut="⌘G" side="bottom">
                      <IconButton
                        size="sm"
                        icon={IconArrowDown}
                        label={t("history.next")}
                        title=""
                        disabled={active === messages.length - 1}
                        onClick={() => step(1)}
                      />
                    </Tooltip>
                  </>
                )}
              </span>
            ) : undefined
          }
          placeholder={t("history.placeholder")}
          aria-label={t("history.placeholder")}
          clearable
          spellCheck={false}
          autoComplete="off"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onKeyDown={onKeyDown}
        />
        <DatePicker
          aria-label={t("history.byDay")}
          tooltip={t("history.byDay")}
          align="end"
          max="today"
          value={search.day}
          onChange={(day) => change({ day })}
          trigger={({ open, triggerProps }) => (
            <IconButton {...triggerProps} icon={IconCalendar1} label={t("history.byDay")} title="" pressed={open || search.day !== undefined} />
          )}
        />
        {/* Beside the chat, the button in the header right above closes it. */}
        {floating && (
          <Tooltip content={t("common.close")} shortcut="Esc" side="bottom">
            <IconButton icon={IconCrossMedium} label={t("common.close")} title="" onClick={onClose} />
          </Tooltip>
        )}
      </search>
      {dayLabel && (
        <button
          type="button"
          {...stylex.props(styles.dayChip)}
          aria-label={t("history.clearDay", { day: dayLabel })}
          onClick={() => change({ day: undefined })}
        >
          {dayLabel}
          <Icon icon={IconCrossMedium} size={12} />
        </button>
      )}
      <div {...stylex.props(styles.tabs)}>
        <SegmentedControl<RecordKind>
          variant="underline"
          kind="tabs"
          size="sm"
          aria-label={t("history.title")}
          value={search.kind}
          onChange={(kind) => change({ kind })}
          options={tabs}
          xstyle={styles.tabList}
        />
      </div>
      {found.indexing && <p {...stylex.props(styles.note)}>{t("search.indexing", found.indexing)}</p>}
      {found.offline && found.records.length > 0 && <p {...stylex.props(styles.note)}>{t("search.offlineBadge")}</p>}
      <ScrollArea fade={search.kind !== "message"} fill viewportRef={viewport} xstyle={styles.scroll}>
        <div {...stylex.props(styles.list, search.kind === "message" && days && styles.listByDay, found.stale && styles.stale)}>
          {found.records.length === 0 ? (
            <div {...stylex.props(styles.empty)}>{empty()}</div>
          ) : search.kind === "media" ? (
            <MediaGrid client={client} records={media} onGoTo={onGoTo} />
          ) : days && messages.length > 0 ? (
            days.map((group) => (
              <section key={group.at}>
                <h2 {...stylex.props(styles.dayName)}>{dayName(dayOf(group.at))}</h2>
                {group.records.map(messageRow)}
              </section>
            ))
          ) : (
            found.records.map((record) =>
              record.kind === "message" ? (
                messageRow(record)
              ) : record.kind === "file" ? (
                <FileRow key={record.file.id} client={client} record={record} onGoTo={onGoTo} />
              ) : record.kind === "link" ? (
                <LinkRow key={record.url} record={record} onGoTo={onGoTo} />
              ) : null,
            )
          )}
          <div ref={end} {...stylex.props(styles.end)} />
        </div>
      </ScrollArea>
    </aside>
  );
}

/** A mark at the end of the list: `more` runs while it is near the visible part. */
function useMoreAtEnd(viewport: RefObject<HTMLElement | null>, more: (() => void) | undefined): RefObject<HTMLDivElement | null> {
  const end = useRef<HTMLDivElement>(null);
  const load = useEffectEvent(() => more?.());
  // Watched again after each page: one that does not fill the panel leaves the mark in sight.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `more` is new after each page
  useEffect(() => {
    if (!end.current) return;
    const observer = new IntersectionObserver(([entry]) => entry?.isIntersecting && load(), { root: viewport.current, rootMargin: "400px" });
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [viewport, more]);
  return end;
}

const MediaGrid = memo(function MediaGrid({
  client,
  records,
  onGoTo,
}: {
  client: GookoClient;
  records: readonly RecordOf<"media">[];
  onGoTo: (seq: number) => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<string>();
  const months = useMemo(() => byMonth(records), [records]);
  const pictures = useMemo(() => records.flatMap(({ file }) => galleryEntry(file, (id, opts) => fileResolver.fileUrl(id, opts)) ?? []), [records]);
  const show = useCallback(({ file }: RecordOf<"media">) => {
    if (isVideoMime(file.mediaType)) showFile(sourceOf(file), { as: "video" });
    else setOpen(`file:${file.id}`);
  }, []);
  return (
    <div ref={grid}>
      {months.map((group) => (
        <section key={group.at} {...stylex.props(styles.month)}>
          <h2 {...stylex.props(styles.monthName)}>{monthName(group.at)}</h2>
          <div {...stylex.props(styles.grid)}>
            {group.records.map((record) => (
              <MediaCell key={record.file.id} record={record} onOpen={show} onGoTo={onGoTo} />
            ))}
          </div>
        </section>
      ))}
      {open && (
        <ImageLightbox
          open
          onOpenChange={(next) => !next && setOpen(undefined)}
          client={client}
          items={pictures}
          activeId={open}
          onActiveIdChange={setOpen}
          origin={(id) => grid.current?.querySelector<HTMLElement>(`[data-history-file="${id}"]`)}
        />
      )}
    </div>
  );
});
