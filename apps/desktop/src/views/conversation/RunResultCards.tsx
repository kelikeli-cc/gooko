// How the runs an assistant was told about ended, for the person to read right where it was told:
// - Plain completed/stopped/error runs without screenshots or pending questions sit as a quiet, borderless single line
//   (matching NotesLine and TurnProcess) that expands into a left-rail quote on click.
// - Runs carrying screenshots or awaiting a decision (`asking` / `questions`) open directly so visuals and questions
//   are visible at a glance.

import * as stylex from "@stylexjs/stylex";
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { IconArrowUpRight, IconChevronRightMedium } from "@/icons/central";
import { rowHoverMarker, turnHeadMarker } from "@/theme/markers.stylex";
import { colors, layout, radii } from "@/theme/tokens.stylex";
import type { ConversationPrSummary, FileObject, RunResultCard } from "../../../../../src/protocol.ts";
import { type GookoClient, useClient } from "../../client.ts";
import { useClock } from "../../clock.ts";
import { Markdown } from "../../components/Markdown.tsx";
import { PrMark } from "../../components/PrMark.tsx";
import type { ProcessImage } from "../../components/TurnProcess.tsx";
import { isRenderableInlineImageMime } from "../../files/resolver.ts";
import { plainPreview, prStateKey, prTone } from "../../format.ts";
import { type PlainMessageKey, useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { conversationStyles } from "./conversation.styles.ts";
import { usePersistedOpen } from "./expandState.tsx";
import { ToolImageStrip } from "./ToolImageStrip.tsx";

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

const STATE_KEY: Record<RunResultCard["state"], PlainMessageKey> = {
  done: "chat.resultDone",
  asking: "chat.resultAsking",
  error: "chat.resultError",
  stopped: "chat.resultStopped",
};

function hasEmbeddedImages(card: Pick<RunResultCard, "files" | "embeddedFileIds">): boolean {
  if (!card.files || !card.embeddedFileIds?.length) return false;
  return card.embeddedFileIds.some((id) => {
    const file = card.files?.[id];
    return Boolean(file && isRenderableInlineImageMime(file.mediaType));
  });
}

/** Whether a result card warrants expanded presentation by default (visuals or pending questions). */
export function isExpandedRunCard(card: Pick<RunResultCard, "state" | "galleryIds" | "questions" | "files" | "embeddedFileIds">): boolean {
  return card.state === "asking" || Boolean(card.galleryIds?.length) || Boolean(card.questions?.length) || hasEmbeddedImages(card);
}

/** About six lines of the reply in expanded mode; the rest one click away. */
const CLAMP_PX = 150;

export const RunResultCards = memo(function RunResultCards({
  client,
  cards,
  itemId,
  highlighted,
  onOpen,
}: {
  client: GookoClient;
  cards: readonly RunResultCard[];
  itemId: string;
  highlighted?: boolean;
  onOpen?: (conversationId: string) => void;
}) {
  return (
    <div {...stylex.props(styles.list, highlighted && conversationStyles.msgJumpHighlight)} data-item-id={itemId}>
      {cards.map((card, index) => (
        <ResultCard key={`${card.conversationId}-${card.at}`} client={client} card={card} stateKey={`result:${itemId}:${index}`} onOpen={onOpen} />
      ))}
    </div>
  );
});

function ResultCard({
  client,
  card,
  stateKey,
  onOpen,
}: {
  client: GookoClient;
  card: RunResultCard;
  stateKey: string;
  onOpen?: (conversationId: string) => void;
}) {
  const t = useT();
  const clock = useClock();
  const known = useClient(client, () => client.conversations);
  const live = known.find((c) => c.id === card.conversationId);
  const [open, setOpen] = usePersistedOpen(stateKey);
  const [everOpened, setEverOpened] = useState(open);
  if (open && !everOpened) setEverOpened(true);
  const images = useMemo<ProcessImage[]>(() => {
    if (!card.galleryIds?.length || !card.files) return [];
    const out: ProcessImage[] = [];
    for (let i = 0; i < card.galleryIds.length; i++) {
      const id = card.galleryIds[i]!;
      const file = card.files[id];
      if (file) out.push({ key: `${id}-${i}`, file, source: "path" });
    }
    return out;
  }, [card.galleryIds, card.files]);
  const expandedByDefault = isExpandedRunCard(card);
  const title = live?.title || card.title;
  const pr = card.kind === "session" ? live?.pr : undefined;
  // A task's conversation can be opened whether or not it is finished; a removed assistant's is not linked.
  const target = live || card.kind === "session" ? card.conversationId : undefined;
  const files = card.files;

  if (!expandedByDefault) {
    const snippet = plainPreview(card.reply);
    const hasDetail = Boolean(card.reply.trim());
    const showPreview = Boolean(snippet) && !open;
    return (
      <div {...stylex.props(styles.compactCard)}>
        <div {...stylex.props(styles.compactHead, rowHoverMarker)}>
          <button
            type="button"
            {...stylex.props(styles.compactToggle, !hasDetail && styles.compactStatic, hasDetail && turnHeadMarker)}
            aria-expanded={hasDetail ? open : undefined}
            disabled={!hasDetail}
            onClick={() => hasDetail && setOpen((v) => !v)}
          >
            {card.state !== "done" && <span {...stylex.props(styles.dot, card.state === "error" ? styles.dotError : styles.dotMuted)} aria-hidden="true" />}
            <span {...stylex.props(styles.compactTitle, showPreview && styles.compactTitleWithPreview)}>{title}</span>
            {card.state !== "done" && <span {...stylex.props(styles.meta, card.state === "error" && styles.error)}>{t(STATE_KEY[card.state])}</span>}
            {pr && (
              <span {...stylex.props(styles.meta)} title={`PR #${pr.number} · ${t(prStateKey(prTone(pr)))}`}>
                <PrMark number={pr.number} tone={prTone(pr)} />
              </span>
            )}
            {showPreview && (
              <>
                <span {...stylex.props(styles.sep)} aria-hidden="true">
                  ·
                </span>
                <span {...stylex.props(styles.compactPreview)}>{snippet}</span>
              </>
            )}
            <span {...stylex.props(styles.compactTime)}>{clock.time(card.at)}</span>
            {hasDetail && <Icon icon={IconChevronRightMedium} size={11} className={stylex.props(styles.chevron, open && styles.chevronOpen).className} />}
          </button>
          {target && onOpen && (
            <button
              type="button"
              {...stylex.props(styles.openBtn, open && styles.openBtnVisible)}
              title={t("chat.notesOpen")}
              aria-label={t("chat.notesOpen")}
              onClick={() => onOpen(target)}
            >
              <Icon icon={IconArrowUpRight} size={12} />
            </button>
          )}
        </div>
        {hasDetail && (
          <div {...stylex.props(styles.compactBodyWrap, open && styles.compactBodyWrapOpen)} inert={!open}>
            <div {...stylex.props(styles.compactBodyClip)}>
              {everOpened && (
                <div {...stylex.props(styles.compactBody)}>
                  <Markdown client={client} files={files}>
                    {card.reply}
                  </Markdown>
                  {card.cut && <span {...stylex.props(styles.note)}>{t("chat.resultCut")}</span>}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <ExpandedResultCard
      client={client}
      card={card}
      title={title}
      pr={pr}
      target={target}
      files={files}
      images={images}
      open={open}
      setOpen={setOpen}
      stateKey={stateKey}
      onOpen={onOpen}
    />
  );
}

function ExpandedResultCard({
  client,
  card,
  title,
  pr,
  target,
  files,
  images,
  open,
  setOpen,
  stateKey,
  onOpen,
}: {
  client: GookoClient;
  card: RunResultCard;
  title: string;
  pr: ConversationPrSummary | undefined;
  target: string | undefined;
  files: Readonly<Record<string, FileObject>> | undefined;
  images: readonly ProcessImage[];
  open: boolean;
  setOpen: (next: boolean | ((v: boolean) => boolean)) => void;
  stateKey: string;
  onOpen?: (conversationId: string) => void;
}) {
  const t = useT();
  const clock = useClock();
  const body = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  // Whether the reply runs past the clamp, open or not (it grows as its pictures load).
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const measure = () => setOverflows(el.scrollHeight > CLAMP_PX + 1);
    measure();
    const observer = new ResizeObserver(measure);
    for (const child of Array.from(el.children)) observer.observe(child);
    return () => observer.disconnect();
  }, []);
  const clamped = !open;
  return (
    <div {...stylex.props(styles.card)}>
      <div {...stylex.props(styles.head)}>
        {target && onOpen ? (
          <button type="button" {...stylex.props(styles.title, styles.titleLink)} title={t("chat.notesOpen")} onClick={() => onOpen(target)}>
            <span {...stylex.props(styles.titleText)}>{title}</span>
            <Icon icon={IconArrowUpRight} size={12} />
          </button>
        ) : (
          <span {...stylex.props(styles.title)}>
            <span {...stylex.props(styles.titleText)}>{title}</span>
          </span>
        )}
        <span {...stylex.props(styles.meta, card.state === "error" && styles.error, card.state === "asking" && styles.asking)}>{t(STATE_KEY[card.state])}</span>
        {pr && (
          <span {...stylex.props(styles.meta)} title={`PR #${pr.number} · ${t(prStateKey(prTone(pr)))}`}>
            <PrMark number={pr.number} tone={prTone(pr)} />
          </span>
        )}
        <span {...stylex.props(styles.meta)}>{clock.time(card.at)}</span>
      </div>
      {card.reply && (
        <>
          <div ref={body} {...stylex.props(styles.body, clamped && styles.bodyClamped, clamped && overflows && styles.bodyFaded)}>
            <Markdown client={client} files={files}>
              {card.reply}
            </Markdown>
          </div>
          {(overflows || open) && (
            <button type="button" {...stylex.props(styles.more)} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              {open ? t("chat.resultShowLess") : t("chat.resultShowAll")}
            </button>
          )}
          {open && card.cut && <span {...stylex.props(styles.note)}>{t("chat.resultCut")}</span>}
        </>
      )}
      {card.questions?.length ? (
        <ul {...stylex.props(styles.questions)}>
          {card.questions.map((question, index) => (
            <li key={`${index}:${question}`}>{question}</li>
          ))}
        </ul>
      ) : null}
      {images.length > 0 && <ToolImageStrip images={images} client={client} stateKey={`${stateKey}:images`} />}
    </div>
  );
}

const styles = stylex.create({
  list: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    width: "100%",
    minWidth: 0,
  },
  compactCard: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
    minWidth: 0,
  },
  compactHead: {
    display: "flex",
    alignItems: "center",
    gap: 2,
    minWidth: 0,
    minHeight: 26,
  },
  compactToggle: {
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    display: "flex",
    alignItems: "center",
    gap: 6,
    paddingBlock: 3,
    paddingLeft: 0,
    paddingRight: 4,
    borderWidth: 0,
    backgroundColor: "transparent",
    borderRadius: radii.xs,
    textAlign: "left",
    fontSize: 12.5,
    lineHeight: "18px",
    color: colors.muted,
    transitionProperty: "color",
    transitionDuration: "140ms",
  },
  compactStatic: {
    cursor: "default",
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: "50%",
    flexShrink: 0,
  },
  dotMuted: {
    backgroundColor: colors.faint,
  },
  dotError: {
    backgroundColor: colors.danger,
  },
  compactTitle: {
    flexShrink: 1,
    minWidth: 0,
    fontWeight: 500,
    color: {
      default: colors.text,
      [stylex.when.ancestor(":hover", turnHeadMarker)]: colors.ink,
    },
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    transitionProperty: "color",
    transitionDuration: "140ms",
  },
  compactTitleWithPreview: {
    maxWidth: "35%",
  },
  sep: {
    flexShrink: 0,
    color: colors.faint,
  },
  compactPreview: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    color: colors.muted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  compactTime: {
    marginLeft: "auto",
    paddingLeft: 8,
    flexShrink: 0,
    fontSize: 11.5,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  chevron: {
    flexShrink: 0,
    color: {
      default: colors.faint,
      [stylex.when.ancestor(":hover", turnHeadMarker)]: colors.muted,
    },
    transitionProperty: { default: "rotate, color", [REDUCED_MOTION]: "none" },
    transitionDuration: "180ms, 140ms",
    transitionTimingFunction: `${layout.ease}, ease`,
  },
  chevronOpen: {
    rotate: "90deg",
  },
  openBtn: {
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 24,
    height: 24,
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
      default: 0,
      ":hover": 1,
      ":focus-visible": 1,
      [stylex.when.ancestor(":hover", rowHoverMarker)]: 1,
      [stylex.when.ancestor(":focus-within", rowHoverMarker)]: 1,
    },
    transitionProperty: "opacity, background-color, color",
    transitionDuration: "120ms",
  },
  openBtnVisible: {
    opacity: 1,
  },
  compactBodyWrap: {
    display: "grid",
    gridTemplateRows: "0fr",
    opacity: 0,
    transitionProperty: { default: "grid-template-rows, opacity", [REDUCED_MOTION]: "none" },
    transitionDuration: "220ms, 160ms",
    transitionTimingFunction: `${layout.ease}, ease`,
  },
  compactBodyWrapOpen: {
    gridTemplateRows: "1fr",
    opacity: 1,
  },
  compactBodyClip: {
    minHeight: 0,
    overflow: "hidden",
  },
  compactBody: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    marginTop: 6,
    marginBottom: 4,
    paddingTop: 2,
    paddingBottom: 2,
    paddingLeft: 14,
    borderLeftWidth: 2,
    borderLeftStyle: "solid",
    borderLeftColor: colors.line,
    fontSize: 13,
  },
  card: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 6,
    width: "100%",
    minWidth: 0,
    paddingLeft: 14,
    borderLeftWidth: 2,
    borderLeftStyle: "solid",
    borderLeftColor: colors.line,
  },
  head: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    columnGap: 8,
    rowGap: 2,
    maxWidth: "100%",
    minWidth: 0,
    fontSize: 12.5,
    lineHeight: "18px",
  },
  title: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    minWidth: 0,
    maxWidth: "100%",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontSize: "inherit",
    lineHeight: "inherit",
    color: colors.text,
  },
  titleLink: {
    color: {
      default: colors.text,
      ":hover": colors.ink,
    },
  },
  titleText: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  meta: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  error: { color: colors.danger },
  asking: { color: colors.warn },
  body: {
    width: "100%",
    minWidth: 0,
  },
  bodyClamped: {
    maxHeight: CLAMP_PX,
    overflow: "hidden",
  },
  bodyFaded: {
    maskImage: "linear-gradient(to bottom, black 70%, transparent)",
  },
  more: {
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontSize: 12,
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
  },
  note: {
    fontSize: 12,
    color: colors.muted,
  },
  questions: {
    margin: 0,
    paddingLeft: 18,
    fontSize: 13,
    color: colors.text,
  },
});
