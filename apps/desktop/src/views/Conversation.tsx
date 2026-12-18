// One conversation rendered from Pi's session entries: user messages, grouped assistant turns (unified collapsible
// thinking + tool process bars, Streamdown answers, deduplicated tool images, receipts), Gooko's notes, and hover actions.

import * as stylex from "@stylexjs/stylex";
import {
  Fragment,
  memo,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { EmptyState } from "@/components/ui/EmptyState";
import { HoverCard } from "@/components/ui/HoverCard";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconBubble2, IconChevronRightMedium } from "@/icons/central";
import { messageHoverMarker } from "@/theme/markers.stylex";
import { sharedStyles } from "@/theme/shared.styles";
import { darkBubbleThemes, lightBubbleThemes } from "@/theme/tokens.stylex";
import type { DockNext, ProjectedEntry, RetryStatus } from "../../../../src/protocol.ts";
import { isLongTermId, parseAssistantConversationId } from "../../../../src/shared/conversation-ids.ts";
import { buildSystemTrigger, isSystemSender, isTriggerIntent, type ParsedSystemTrigger } from "../../../../src/shared/timeline-events.ts";
import { liveTurnStartedAt } from "../../../../src/shared/turn-start.ts";
import type { AvatarSpec, ConversationView, GookoClient, QueuedMessage } from "../client.ts";
import { ImageGalleryProvider } from "../components/imageGallery.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { TurnEndLine } from "../components/TurnEndLine.tsx";
import { type ProcessStep, TurnProcess } from "../components/TurnProcess.tsx";
import type { AnsweredItem } from "../decisions.ts";
import { fileResolver, humanizeGookoUris } from "../files/resolver.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { copyableMarkdown } from "../markdownBreaks.ts";
import { isShownInTurn, receiptLabel, shownReceipts } from "../receipts.ts";
import { useIsDark } from "../theme.ts";
import {
  assembleTurnBase,
  mergeTurnDraft,
  type RunningTools,
  runningToolsOf,
  type TurnSegment,
  turnDurationOf,
  turnStopNote,
  visibleTurnSegments,
} from "../turnAssembly.ts";
import { flattenFoldedTimeline, foldTurnSegments } from "../turnFolding.ts";
import { AnchorKeeper } from "./conversation/anchorKeeper.ts";
import { CompactionItem } from "./conversation/CompactionItem.tsx";
import { ConversationScrollChrome, type ScrollChromeHandle } from "./conversation/ConversationScrollChrome.tsx";
import { CompactionStatus, InterruptedStatus, TurnStatus } from "./conversation/ConversationStatuses.tsx";
import { conversationStyles as styles } from "./conversation/conversation.styles.ts";
import { linkTurnDecisions } from "./conversation/decisionTimeline.ts";
import { EntryBoundary, Gap } from "./conversation/EntryBoundary.tsx";
import { ConversationExpandProvider, useConversationExpandStore } from "./conversation/expandState.tsx";
import { extractGalleryCatalog } from "./conversation/galleryCatalog.ts";
import { glideToBottom, glideToRow } from "./conversation/glideToBottom.ts";
import { MessageCopy } from "./conversation/MessageCopy.tsx";
import { NoticeEntryRow } from "./conversation/NoticeItem.tsx";
import { PendingNotes } from "./conversation/PendingNotes.tsx";
import { PendingSteerBubbles } from "./conversation/PendingSteerBubbles.tsx";
import { AskPreviewContent, DecisionReceiptCard, ReceiptPreviewContent, receiptIcon } from "./conversation/PreviewCards.tsx";
import { initialRenderFrom, revealOlder, windowEntries } from "./conversation/renderWindow.ts";
import { type Rhythm, rhythmChain, runCardReplies } from "./conversation/rhythm.ts";
import { getRememberedScrollPosition, RememberScrollPosition, ROW_ID_ATTR, restoreViewportAnchor, rowSelector } from "./conversation/scrollMemory.ts";
import { type SendingMessage, sendingEntry } from "./conversation/sendingEcho.ts";
import { StandaloneTriggerLine } from "./conversation/systemTriggers.tsx";
import { ToolImageStrip } from "./conversation/ToolImageStrip.tsx";
import { linkSystemTriggers, type TriggerTimelineItem } from "./conversation/triggerLinking.ts";
import { createTurnStabilizerCache, pruneTurnStabilizerCache, rememberedTurnIds, rememberTurnIds, stabilizeTurnSlice } from "./conversation/turnMemo.ts";
import { MessageTimestamp, UserItem } from "./conversation/UserItem.tsx";
import { useReaderScroll } from "./conversation/useReaderScroll.ts";
import { useRevealSteps } from "./conversation/useRevealSteps.ts";
import type { SettingsSection } from "./Sidebar.tsx";

type ProjectedAssistantEntry = Extract<ProjectedEntry, { readonly kind: "assistant" }>;
type ProjectedToolResultEntry = Extract<ProjectedEntry, { readonly kind: "tool_result" }>;
type ProjectedUserEntry = Extract<ProjectedEntry, { readonly kind: "user" }>;
type ProjectedNoticeEntry = Extract<ProjectedEntry, { readonly kind: "notice" }>;
type ProjectedCompactionEntry = Extract<ProjectedEntry, { readonly kind: "compaction" }>;
type ProjectedTriggerEntry = Extract<ProjectedEntry, { readonly kind: "trigger" }>;

const EMPTY_ENTRIES: readonly ProjectedAssistantEntry[] = [];

type DraftParts = ConversationView["draft"]["parts"];

type DisplayItem =
  | { kind: "notice"; id: string; entry: ProjectedNoticeEntry }
  | { kind: "compaction"; id: string; entry: ProjectedCompactionEntry }
  | { kind: "trigger"; id: string; entry: ProjectedTriggerEntry; trigger: ParsedSystemTrigger; absorb: boolean; timestamp?: number }
  | { kind: "user"; id: string; entry: ProjectedUserEntry }
  | { kind: "assistant"; id: string; entries: ProjectedAssistantEntry[] };

type BubbleTone = keyof typeof lightBubbleThemes | "session";

function resolveBubbleTone(id: string, kind?: "main" | "assistant" | "session" | "run", avatar?: AvatarSpec): BubbleTone {
  if (kind === "main") return "main";
  const assistant = parseAssistantConversationId(id);
  if (kind === "assistant" || assistant) {
    if (avatar?.kind === "preset" && avatar.id === "starlight") return "a2";
    // Seeded by the person and the assistant, not by how its id is spelled, so its color stays (ChatTextLayout.swift too).
    const slug = assistant ? `${assistant.userId}:${assistant.slug}` : id;
    let hash = 0;
    for (let i = 0; i < slug.length; i++) hash = (hash * 31 + slug.charCodeAt(i)) >>> 0;
    return `a${hash % 6}` as keyof typeof lightBubbleThemes;
  }
  return "session";
}

/** Memoized assistant turn: merges consecutive assistant entries (tool rounds + final answer) into one cohesive block. */
const AssistantTurnItem = memo(function AssistantTurnItem({
  entries,
  results,
  draftParts,
  streaming,
  retry,
  isLatest,
  atWindowEdge = false,
  pendingAskCallId,
  answeredItems,
  absorbedAnswerItems,
  triggers,
  triggerTimestamp,
  liveStartedAt,
  next,
  onQuickReply,
  onRevealDecision,
  client,
  onOpenSettings,
  itemId,
  highlighted,
  revealSeq,
}: {
  entries: readonly ProjectedAssistantEntry[];
  results: ReadonlyMap<string, ProjectedToolResultEntry>;
  /** What is streaming now (`LiveDraft.parts`). */
  draftParts?: DraftParts;
  streaming: boolean;
  retry?: RetryStatus;
  isLatest: boolean;
  /** The last turn of a history window with newer entries not loaded. */
  atWindowEdge?: boolean;
  pendingAskCallId?: string;
  answeredItems?: readonly AnsweredItem[];
  absorbedAnswerItems?: readonly AnsweredItem[];
  triggers?: readonly TriggerTimelineItem[];
  triggerTimestamp?: number;
  /** When the live turn began (`liveTurnStartedAt`): its head and a thought with nothing to quote yet count from it. */
  liveStartedAt?: number;
  /** The quick replies offered under the latest turn (`Dock.next`). */
  next?: DockNext;
  onQuickReply?: (label: string, callId: string) => Promise<boolean>;
  onRevealDecision?: () => void;
  client: GookoClient;
  onOpenSettings?: (section: SettingsSection) => void;
  itemId?: string;
  highlighted?: boolean;
  revealSeq?: number; // jumped to this entry: its tool steps open
}) {
  const t = useT();

  // The running tools stay one object while only text streams, so the stored part below is not redone for each delta.
  const toolsRef = useRef<RunningTools | undefined>(undefined);
  const runningTools = useMemo(() => {
    toolsRef.current = runningToolsOf(draftParts, toolsRef.current);
    return toolsRef.current;
  }, [draftParts]);
  // Completed segments and tool-image candidates, independently of 60fps draft deltas (turnAssembly.ts).
  const base = useMemo(
    () => assembleTurnBase({ entries, results, runningTools, streaming, triggers, triggerTimestamp }),
    [entries, results, runningTools, streaming, triggers, triggerTimestamp],
  );
  // The server sends receipts only in a person's own Gooko.
  const receipts = useMemo(
    () => shownReceipts(base.receipts.filter(isShownInTurn), (projectId) => client.projects.find((p) => p.id === projectId)?.title ?? projectId),
    [base.receipts, client],
  );

  const { segments, assistantText } = useMemo(
    () => mergeTurnDraft(base, { streaming, draftParts, startedAt: liveStartedAt }),
    [base, streaming, draftParts, liveStartedAt],
  );

  const { askedBatches, todo } = base;
  const stopNote = turnStopNote(base, atWindowEdge);

  const { turnFiles } = base;
  // A tool's picture is hidden when the answer's Markdown already embeds it.
  const filteredSegments = useMemo<readonly TurnSegment[]>(() => visibleTurnSegments(base, segments), [base, segments]);

  const folded = useMemo(() => foldTurnSegments(filteredSegments, streaming), [filteredSegments, streaming]);
  const foldedSteps = useMemo<readonly ProcessStep[]>(() => flattenFoldedTimeline(folded), [folded]);

  const turnDurationMs = useMemo(() => turnDurationOf(base, streaming, triggerTimestamp), [base, streaming, triggerTimestamp]);

  // Each process bar opens on its own; state persists in ConversationExpandProvider across remounts (the conversation
  // left and opened again) and resyncs cleanly if `itemId` or conversation changes.
  const expandStore = useConversationExpandStore();
  const [localOpen, setLocalOpen] = useState<{ scope: string | undefined; map: Readonly<Record<string, boolean>> }>({
    scope: itemId,
    map: {},
  });
  const localMap = localOpen.scope === itemId ? localOpen.map : {};
  const lastProcessSegKey = useMemo(() => {
    for (let i = filteredSegments.length - 1; i >= 0; i--) {
      if (filteredSegments[i]!.kind === "process") return filteredSegments[i]!.key;
    }
    return undefined;
  }, [filteredSegments]);
  const subscribeExpand = useCallback((listener: () => void) => (expandStore && itemId ? expandStore.subscribe(listener) : () => {}), [expandStore, itemId]);
  const processSnapshot = useCallback(() => {
    if (!expandStore || !itemId) return "";
    let sig = `${expandStore.get(`turn:${itemId}:__turn`)}`;
    for (const seg of filteredSegments) {
      if (seg.kind === "process") sig += `,${seg.key}=${expandStore.get(`turn:${itemId}:${seg.key}`)}`;
    }
    return sig;
  }, [expandStore, itemId, filteredSegments]);
  useSyncExternalStore(subscribeExpand, processSnapshot, processSnapshot);
  const readOpen = (key: string): boolean | undefined => (expandStore && itemId ? expandStore.get(`turn:${itemId}:${key}`) : localMap[key]);
  const writeOpen = useCallback(
    (key: string, open: boolean) => {
      if (expandStore && itemId) expandStore.set(`turn:${itemId}:${key}`, open);
      else setLocalOpen((prev) => ({ scope: itemId, map: { ...(prev.scope === itemId ? prev.map : {}), [key]: open } }));
    },
    [expandStore, itemId],
  );
  const setOpen = useCallback((key: string) => (open: boolean) => writeOpen(key, open), [writeOpen]);
  const handleTurnProcessToggle = useCallback((open: boolean, key?: string) => writeOpen(key ?? "__turn", open), [writeOpen]);
  const stoppedInfo = useMemo(() => (stopNote && stopNote.kind !== "error" ? { kind: stopNote.kind, latest: isLatest } : undefined), [stopNote, isLatest]);
  useRevealSteps(revealSeq, entries, filteredSegments, folded.folded, setOpen);
  const showLiveLoader = streaming && segments.length === 0;
  // The turn waits on the card it asked after writing something: no steps head it, so a line of its own says so (R7).
  const waitingAfterText = streaming && Boolean(pendingAskCallId) && filteredSegments.at(-1)?.kind === "text";
  // Once the user answers via the structured card and that message was absorbed into this turn,
  // render the merged inline decision receipt inside this turn instead of a separate user bubble + standalone asked pill.
  const hasStructuredAnswer = Boolean(answeredItems && answeredItems.length > 0);
  const latestAskedQuestions = useMemo(() => askedBatches.at(-1)?.questions ?? [], [askedBatches]);
  const showDecisionReceipt = Boolean(absorbedAnswerItems && absorbedAnswerItems.length > 0) && latestAskedQuestions.length > 0 && !pendingAskCallId;
  const visibleAskedBatches = askedBatches.filter((batch) => batch.callId === pendingAskCallId || !hasStructuredAnswer);
  const copySource = folded.folded ? (folded.finalText?.text ?? "") : assistantText;
  const showCopy = !streaming && Boolean(copySource.trim());
  const turnTimestamp = !streaming ? base.entryTimestamps[base.entryTimestamps.length - 1] : undefined;
  const hasVisibleSegments = folded.folded
    ? foldedSteps.length > 0 || Boolean(folded.finalText)
    : filteredSegments.some((seg) => seg.kind === "text" || seg.steps.length > 0 || (seg.images && seg.images.length > 0));
  if (
    !hasVisibleSegments &&
    !showLiveLoader &&
    receipts.length === 0 &&
    visibleAskedBatches.length === 0 &&
    !showDecisionReceipt &&
    !stopNote &&
    !(isLatest && (todo || next))
  ) {
    return null;
  }
  let lastTextIdx = -1;
  for (let i = filteredSegments.length - 1; i >= 0; i--) {
    if (filteredSegments[i]!.kind === "text") {
      lastTextIdx = i;
      break;
    }
  }

  return (
    <div
      {...stylex.props(styles.msgAssistant, highlighted && styles.msgJumpHighlight, messageHoverMarker)}
      data-ui-message=""
      data-item-id={itemId}
      data-latest={isLatest ? "true" : undefined}
    >
      {folded.folded ? (
        <>
          {foldedSteps.length > 0 && (
            <TurnProcess
              steps={foldedSteps}
              durationMs={turnDurationMs}
              stopped={stoppedInfo}
              client={client}
              scopeKey={itemId}
              segmentKey="__turn"
              manualOpen={readOpen("__turn") ?? (lastProcessSegKey ? readOpen(lastProcessSegKey) : undefined)}
              onManualOpenChange={handleTurnProcessToggle}
            />
          )}
          {folded.finalText && (
            <Markdown key={folded.finalText.key} client={client} files={folded.finalText.files} finalAnswer>
              {folded.finalText.text}
            </Markdown>
          )}
        </>
      ) : (
        filteredSegments.map((seg, i) => {
          if (seg.kind === "process") {
            const isActiveTail = streaming && i === filteredSegments.length - 1;
            return (
              <Fragment key={seg.key}>
                {seg.steps.length > 0 && (
                  <TurnProcess
                    steps={seg.steps}
                    active={isActiveTail}
                    autoOpen={isActiveTail}
                    startedAt={isActiveTail && liveStartedAt !== undefined ? liveStartedAt + base.waitedMs : undefined}
                    activeLabel={isActiveTail && pendingAskCallId ? t("chat.waitingForAnswer") : undefined}
                    scopeKey={itemId}
                    segmentKey={seg.key}
                    manualOpen={readOpen(seg.key)}
                    onManualOpenChange={handleTurnProcessToggle}
                    client={client}
                  />
                )}
                {seg.images && seg.images.length > 0 && (
                  <ToolImageStrip images={seg.images} client={client} stateKey={itemId ? `strip:${itemId}:${seg.key}` : undefined} />
                )}
              </Fragment>
            );
          }
          return (
            <Markdown
              key={seg.key}
              client={client}
              streaming={streaming && i === lastTextIdx}
              files={seg.files}
              finalAnswer={i === lastTextIdx && i === filteredSegments.length - 1}
            >
              {seg.text}
            </Markdown>
          );
        })
      )}
      {(retry || showLiveLoader || waitingAfterText) && <TurnStatus retry={retry} waitingForAnswer={streaming && Boolean(pendingAskCallId)} />}
      {showDecisionReceipt && absorbedAnswerItems && (
        <HoverCard
          side="top"
          align="start"
          offset={8}
          openDelay={220}
          closeDelay={180}
          width={344}
          xstyle={styles.askPreviewCard}
          content={<AskPreviewContent questions={latestAskedQuestions} answers={absorbedAnswerItems} />}
        >
          <DecisionReceiptCard answers={absorbedAnswerItems} hoverable />
        </HoverCard>
      )}
      {(receipts.length > 0 || visibleAskedBatches.length > 0) && (
        <div {...stylex.props(styles.receiptStrip)}>
          {visibleAskedBatches.map((batch) => {
            const first = batch.questions[0]!;
            const summary = batch.questions.length === 1 ? first.header || first.question : t("decision.questionCount", { count: batch.questions.length });
            const isPending = batch.callId === pendingAskCallId;
            return isPending && onRevealDecision ? (
              <button
                key={batch.callId}
                type="button"
                {...stylex.props(styles.receiptPill, styles.receiptPillLink, styles.receiptPillAskPending)}
                onClick={onRevealDecision}
              >
                <span {...stylex.props(styles.receiptPillDot)} aria-hidden="true" />
                <span {...stylex.props(styles.receiptPillText)}>{t("decision.askedWaiting", { summary })}</span>
              </button>
            ) : (
              <HoverCard
                key={batch.callId}
                side="top"
                align="start"
                offset={8}
                openDelay={240}
                closeDelay={180}
                width={344}
                xstyle={styles.askPreviewCard}
                content={<AskPreviewContent questions={batch.questions} answers={answeredItems} />}
              >
                <div {...stylex.props(styles.receiptPill, styles.receiptPillPreview)}>
                  <Icon icon={IconBubble2} size={12} className={stylex.props(styles.receiptPillIcon).className} />
                  <span {...stylex.props(styles.receiptPillText)}>{t("decision.askedDone", { summary })}</span>
                </div>
              </HoverCard>
            );
          })}
          {receipts.map((receipt) => {
            const label = receiptLabel(t, receipt);
            const pill =
              receipt.section && onOpenSettings ? (
                <button
                  key={receipt.key}
                  type="button"
                  {...stylex.props(styles.receiptPill, styles.receiptPillLink)}
                  onClick={() => onOpenSettings(receipt.section!)}
                >
                  <Icon icon={receiptIcon(receipt.kind)} size={12} className={stylex.props(styles.receiptPillIcon).className} />
                  <span>{label}</span>
                  <Icon icon={IconChevronRightMedium} size={11} className={stylex.props(styles.receiptPillIcon, styles.receiptPillArrow).className} />
                </button>
              ) : receipt.preview ? (
                <button key={receipt.key} type="button" {...stylex.props(styles.receiptPill, styles.receiptPillPreview)}>
                  <Icon icon={receiptIcon(receipt.kind)} size={12} className={stylex.props(styles.receiptPillIcon).className} />
                  <span>{label}</span>
                </button>
              ) : (
                <span key={receipt.key} {...stylex.props(styles.receiptPill)}>
                  <Icon icon={receiptIcon(receipt.kind)} size={12} className={stylex.props(styles.receiptPillIcon).className} />
                  <span>{label}</span>
                </span>
              );
            if (receipt.preview) {
              return (
                <HoverCard
                  key={receipt.key}
                  side="top"
                  align="start"
                  offset={8}
                  openDelay={240}
                  closeDelay={180}
                  width={360}
                  xstyle={styles.receiptPreviewCard}
                  content={<ReceiptPreviewContent receipt={receipt} client={client} />}
                >
                  {pill}
                </HoverCard>
              );
            }
            return receipt.detail ? (
              <Tooltip key={receipt.key} content={receipt.detail}>
                {pill}
              </Tooltip>
            ) : (
              pill
            );
          })}
          {showCopy && <MessageCopy text={humanizeGookoUris(copyableMarkdown(copySource), turnFiles)} rest={isLatest ? "dim" : "hidden"} />}
          {turnTimestamp !== undefined && <MessageTimestamp at={turnTimestamp} hoverOnly />}
        </div>
      )}
      {!streaming && (
        <TurnEndLine
          stop={stopNote}
          todo={todo}
          latest={isLatest}
          replies={next?.replies}
          onReply={next && onQuickReply ? (label) => onQuickReply(label, next.callId) : undefined}
          hasProcess={folded.folded && foldedSteps.length > 0}
          onOpenSettings={client.selfInfo?.user.role !== "member" ? onOpenSettings : undefined}
        />
      )}
      {(showCopy || (turnTimestamp !== undefined && !showDecisionReceipt)) && receipts.length === 0 && visibleAskedBatches.length === 0 && (
        <div {...stylex.props(isLatest ? styles.msgAssistantFooterLatest : styles.msgAssistantFooterEarlier)}>
          {showCopy && <MessageCopy text={humanizeGookoUris(copyableMarkdown(copySource), turnFiles)} rest={isLatest ? "dim" : "hidden"} />}
          {turnTimestamp !== undefined && <MessageTimestamp at={turnTimestamp} hoverOnly={isLatest} />}
        </div>
      )}
    </div>
  );
});

/** Load the older page while the reader is within this of the top, so it is there before they reach it. */
function prefetchMargin(el: HTMLElement): number {
  return Math.max(1000, el.clientHeight * 1.5);
}

/** One entry that fails to render shows a line instead of blanking the window. */
function findItemIdForSeq(items: readonly DisplayItem[], targetSeq: number): string | undefined {
  let closestId: string | undefined;
  let closestDist = Number.POSITIVE_INFINITY;
  for (const item of items) {
    const seqs = item.kind === "assistant" ? item.entries.map((e) => e.seq) : [item.entry.seq];
    if (seqs.length === 0) continue;
    const min = seqs[0]!;
    const max = seqs[seqs.length - 1]!;
    if (targetSeq >= min && targetSeq <= max) return item.id;
    const dist = Math.min(Math.abs(targetSeq - min), Math.abs(targetSeq - max));
    if (dist < closestDist) {
      closestDist = dist;
      closestId = item.id;
    }
  }
  return closestId;
}

export interface ConversationHandle {
  scrollToBottom(): void;
}

export function Conversation({
  conversationRef,
  id,
  kind,
  assistantAvatar,
  view,
  client,
  empty,
  pendingAskCallId,
  pendingSteers,
  waitingIds,
  sending,
  runStartedAt,
  jumpSeq,
  jumpNonce,
  onQuickReply,
  onRevealDecision,
  onOpenSettings,
  onSelectConversation,
  onRestoreInterrupted,
}: {
  conversationRef?: RefObject<ConversationHandle | null>;
  id: string;
  kind?: "main" | "assistant" | "session" | "run";
  assistantAvatar?: AvatarSpec;
  view: ConversationView;
  client: GookoClient;
  empty?: string;
  pendingAskCallId?: string;
  /** Steer messages sent but not yet delivered to the model: shown at the tail right away so a send never looks lost. */
  pendingSteers?: readonly QueuedMessage[];
  /** Of those, the ones on their way to the agent rather than in its queue. */
  waitingIds?: ReadonlySet<string>;
  /** Messages sent from here, or held by the host to start a turn, that the conversation does not show yet (`sendingEcho.ts`). */
  sending?: readonly SendingMessage[];
  /** When the conversation's active run opened (`ConversationInfo.runStartedAt`), while it runs. */
  runStartedAt?: number;
  jumpSeq?: number;
  jumpNonce?: number;
  /** Sends a quick reply of the latest turn (`Dock.next`) as the owner's message naming its call. */
  onQuickReply?: (label: string, callId: string) => Promise<boolean>;
  onRevealDecision?: () => void;
  onOpenSettings?: (section: SettingsSection) => void;
  onSelectConversation?: (id: string) => void;
  onRestoreInterrupted?: (text: string) => void;
}) {
  const t = useT();
  const isDark = useIsDark();
  // Gooko and long-term assistants compact on their own (docs/memory.md): out of sight unless someone waits on it.
  const longTerm = kind ? kind === "main" || kind === "assistant" : isLongTermId(id);
  const box = useRef<HTMLDivElement>(null);
  // The scroll container, as state for what needs it attached; restoration resets when <Activity> detaches it.
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const setBoxRef = useCallback((node: HTMLDivElement | null) => {
    box.current = node;
    if (!node) restoredIdRef.current = undefined;
    setScrollEl(node);
  }, []);
  const contentRef = useRef<HTMLDivElement>(null);
  const chromeRef = useRef<ScrollChromeHandle>(null);
  const restoredIdRef = useRef<string | undefined>(undefined);
  const [initiallyPinned] = useState(() => (jumpSeq && jumpSeq > 0 ? false : (getRememberedScrollPosition(id)?.pinned ?? true)));
  const pinned = useRef(initiallyPinned);
  const scrollingDown = useRef(false);
  const scrollRafRef = useRef(0);
  const stopGlide = useRef<(() => void) | null>(null);
  // A jump on its way to its row. It outlives the effect that started it (an entry arriving mid-way must not start it
  // over); going to the bottom (the button, a send) gives it up.
  const jumpGlide = useRef<{ readonly key: string; stop: () => void } | null>(null);
  // The reading position was placed (restored, landed at the bottom or by a jump): only then is it worth remembering.
  const placed = useRef(false);
  const prevId = useRef(id);
  const turnCacheIdRef = useRef(id);
  const turnCacheRef = useRef(createTurnStabilizerCache<ProjectedAssistantEntry, ProjectedToolResultEntry>());
  const [highlightItemId, setHighlightItemId] = useState<string | undefined>(undefined);
  const handledJumpRef = useRef<string>("");
  const fetchingJumpRef = useRef<string>("");
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const firstSeq = view.entries[0]?.seq ?? 0;
  const lastSeq = view.entries[view.entries.length - 1]?.seq ?? 0;
  const hasMoreHistory = view.loaded && view.entries.length < view.total && firstSeq > 1;
  // What of the loaded history is rendered (renderWindow.ts): decided as it first shows loaded, before anything mounts.
  const [renderFrom, setRenderFrom] = useState<number | undefined>(undefined);
  let from = renderFrom ?? 0;
  if (renderFrom === undefined && view.loaded) {
    const jumping = Boolean(jumpSeq && jumpSeq > 0);
    const mem = jumping ? undefined : getRememberedScrollPosition(id);
    from = initialRenderFrom(view.entries, !jumping && (!mem || mem.pinned));
    setRenderFrom(from);
  }
  const entries = useMemo(() => windowEntries(view.entries, from), [view.entries, from]);
  const windowed = entries.length < view.entries.length;
  const shownFirstSeq = entries[0]?.seq ?? 0;
  const canShowOlder = windowed || hasMoreHistory;
  // Older history: what is in memory above the window first, a page at a time, then the host's.
  const showOlder = useCallback(() => {
    if (windowed) setRenderFrom(revealOlder(view.entries, from));
    else client.loadEarlier(id);
  }, [windowed, view.entries, from, client, id]);
  const pendingJumpKey = jumpSeq && jumpSeq > 0 ? `${id}:${jumpSeq}:${jumpNonce ?? 0}` : undefined;
  const isJumpPending = Boolean(pendingJumpKey && handledJumpRef.current !== pendingJumpKey);
  const draftToolsCount = view.draft.parts.reduce((n, part) => n + (part.type === "tool_call" ? 1 : 0), 0);
  const interruptedCount = view.interrupted.length;
  const lastCompactionErrorIdRef = useRef(view.compactionError?.id ?? 0);
  useEffect(() => {
    const err = view.compactionError;
    if (!err || err.id <= lastCompactionErrorIdRef.current) return;
    lastCompactionErrorIdRef.current = err.id;
    toast.error(t("chat.organizeMemoryFailed", { error: err.message }));
  }, [view.compactionError, t]);
  useEffect(
    () => () => {
      if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current);
      clearTimeout(highlightTimerRef.current);
      stopGlide.current?.();
      stopGlide.current = null;
      jumpGlide.current?.stop();
      jumpGlide.current = null;
    },
    [],
  );
  const isReaderScroll = useReaderScroll(scrollEl);
  // Keep pinned to bottom when container or live tail resizes, and update jump-to-bottom visibility
  // when streaming grows below the viewport while unpinned in the 80–140px threshold band.
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(() => {
      if (pinned.current && !scrollingDown.current) {
        el.scrollTop = el.scrollHeight;
      } else if (!pinned.current && !scrollingDown.current) {
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
        chromeRef.current?.setAway(dist > 140);
      }
    });
    ro.observe(el);
    if (view.loaded && contentRef.current) ro.observe(contentRef.current);
    return () => ro.disconnect();
  }, [view.loaded]);
  // Opening or closing something in the conversation (a long message, a turn's steps, a tool call) changes it below its
  // own top, as on iOS: the reader goes on from where they clicked instead of being carried to the bottom. Once it has
  // settled, height transitions included, the conversation follows the bottom again only if it still ends there.
  const toggleSeqRef = useRef(0);
  const handleToggleClick = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    const el = box.current;
    if (!el || !pinned.current || scrollingDown.current || !(e.target instanceof Element)) return;
    const toggle = e.target.closest("[aria-expanded]:not([aria-haspopup])");
    if (!toggle || !el.contains(toggle)) return;
    pinned.current = false;
    const seq = ++toggleSeqRef.current;
    const scope = toggle.closest(`[${ROW_ID_ATTR}]`) ?? contentRef.current ?? el;
    const settle = () => {
      if (seq !== toggleSeqRef.current) return;
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (dist < 80) pinned.current = true;
      chromeRef.current?.setScrollState(!pinned.current && dist > 140, el.scrollTop < 48);
    };
    // A frame later React has committed the toggle and any height transition is running.
    requestAnimationFrame(() => {
      const transitions = scope.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition);
      void Promise.allSettled(transitions.map((a) => a.finished)).then(() => requestAnimationFrame(settle));
    });
  }, []);
  // Reset transient scroll/glide state on conversation switch before restoring or following bottom.
  useLayoutEffect(() => {
    if (prevId.current === id) return;
    prevId.current = id;
    const jumping = Boolean(jumpSeq && jumpSeq > 0);
    const mem = jumping ? undefined : getRememberedScrollPosition(id);
    pinned.current = mem ? mem.pinned : !jumping;
    toggleSeqRef.current += 1;
    scrollingDown.current = false;
    stopGlide.current?.();
    stopGlide.current = null;
    chromeRef.current?.reset();
  }, [id, jumpSeq]);
  // Follow the bottom while pinned (live tail updates, newly settled turns, or exiting anchor mode). A reader scrolled
  // up stays where they are: the browser's scroll anchoring, and AnchorKeeper where it can't, hold their place.
  // biome-ignore lint/correctness/useExhaustiveDependencies: triggers for live tail, new entries, and anchor mode exit
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !view.loaded) return;
    if (pinned.current && !scrollingDown.current) el.scrollTop = el.scrollHeight;
  }, [draftToolsCount, interruptedCount, view.state.streaming, view.state.compacting, view.loaded, view.anchorHasNewer, lastSeq]);

  // Show older history before the reader reaches the top: within 1.5 viewports of it, again after each step until
  // they are not (skip while an anchor jump is still pending so prepending doesn't interrupt jump scrolling).
  useEffect(() => {
    if (!canShowOlder || view.loadingHistory || isJumpPending) return;
    const el = box.current;
    if (!el) return;
    if (el.scrollTop < prefetchMargin(el)) showOlder();
  }, [showOlder, canShowOlder, view.loadingHistory, isJumpPending]);

  const giveUpJump = useCallback(() => {
    const jump = jumpGlide.current;
    if (!jump) return;
    jumpGlide.current = null;
    jump.stop();
    handledJumpRef.current = jump.key;
  }, []);

  const cancelScrollingDown = useCallback(() => {
    giveUpJump();
    stopGlide.current?.();
    stopGlide.current = null;
    scrollingDown.current = false;
  }, [giveUpJump]);

  const scrollToBottom = useCallback(() => {
    if (view.anchorHasNewer) {
      // Leaving anchor mode replaces `view.entries` asynchronously; don't start a glide on the old DOM
      // or `scrollingDown.current` will block `useLayoutEffect` from snapping to the fresh tail.
      cancelScrollingDown();
      pinned.current = true;
      chromeRef.current?.setAway(false);
      client.exitAnchorMode(id);
      return;
    }
    const el = box.current;
    if (!el) return;
    giveUpJump();
    pinned.current = true;
    chromeRef.current?.setAway(false);
    // Already on its way down (a send right after the jump button): the glide in flight follows the new tail too.
    if (scrollingDown.current) return;
    scrollingDown.current = true;
    // Landed, or the reader took over with the wheel or a click: the next scroll event says where they are.
    stopGlide.current = glideToBottom(el, () => {
      stopGlide.current = null;
      scrollingDown.current = false;
    });
  }, [cancelScrollingDown, giveUpJump, client, id, view.anchorHasNewer]);

  useImperativeHandle(conversationRef, () => ({ scrollToBottom }), [scrollToBottom]);

  const renderFailedFallback = useMemo(() => <div {...stylex.props(sharedStyles.note)}>{t("chat.renderFailed")}</div>, [t]);

  // Tool results are shown on their call's card.
  const results = useMemo(() => {
    const map = new Map<string, ProjectedToolResultEntry>();
    for (const entry of entries) {
      if (entry.kind === "tool_result") {
        map.set(entry.callId, entry);
      }
    }
    return map;
  }, [entries]);

  // Group consecutive assistant entries into turns with stable per-turn `entries` & `results` references
  // so prepending earlier history or appending a new reply never re-renders unchanged turns.
  const { items, turnResults } = useMemo(() => {
    const out: DisplayItem[] = [];
    for (const entry of entries) {
      switch (entry.kind) {
        case "hidden":
        case "tool_result":
          break;
        case "compaction":
          out.push({ kind: "compaction", id: entry.id, entry });
          break;
        case "notice":
          out.push({ kind: "notice", id: entry.id, entry });
          break;
        case "trigger":
          out.push({
            kind: "trigger",
            id: entry.id,
            entry,
            trigger: buildSystemTrigger({ intent: entry.intent, name: entry.name, details: entry.details, rawBody: entry.body }),
            absorb: entry.absorb,
            timestamp: entry.timestamp,
          });
          break;
        case "user":
          out.push({ kind: "user", id: entry.id, entry });
          break;
        case "assistant": {
          const prev = out[out.length - 1];
          if (prev && prev.kind === "assistant") {
            prev.entries.push(entry);
          } else {
            out.push({ kind: "assistant", id: entry.id, entries: [entry] });
          }
          break;
        }
      }
    }
    // Drop assistant turns that have no visible parts, stop, expectingTools, or todo (e.g. a lone `<!--gooko:todo none-->` turn).
    const filtered = out.filter((item) => {
      if (item.kind !== "assistant") return true;
      return item.entries.some((e) => e.parts.length > 0 || Boolean(e.stop) || Boolean(e.expectingTools) || Boolean(e.todo));
    });
    const cache = turnCacheRef.current;
    if (turnCacheIdRef.current !== id) {
      turnCacheIdRef.current = id;
      cache.turns.clear();
    }
    const previousTurnIds = rememberedTurnIds(id);
    for (const item of filtered) {
      if (item.kind !== "assistant" || previousTurnIds.has(item.id)) continue;
      const kept = item.entries.find((entry) => previousTurnIds.has(entry.id));
      if (kept) item.id = kept.id;
    }
    const perTurnResults = new Map<string, ReadonlyMap<string, ProjectedToolResultEntry>>();
    const liveAssistantIds = new Set<string>();
    for (let i = 0; i < filtered.length; i++) {
      const item = filtered[i]!;
      if (item.kind !== "assistant") continue;
      liveAssistantIds.add(item.id);
      const stable = stabilizeTurnSlice(item.id, item.entries, results, cache);
      filtered[i] = { kind: "assistant", id: item.id, entries: stable.entries as ProjectedAssistantEntry[] };
      perTurnResults.set(item.id, stable.results);
    }
    pruneTurnStabilizerCache(cache, liveAssistantIds);
    rememberTurnIds(id, liveAssistantIds);
    return { items: filtered, turnResults: perTurnResults };
  }, [id, entries, results]);

  const hasMessages = items.length > 0;
  // Never staple today's live streaming draft onto an old historical anchor window.
  const isCompacting = !view.anchorHasNewer && Boolean(view.state.compacting);
  const heldNote = isCompacting ? t("queue.afterCompaction") : undefined;
  const retry = view.anchorHasNewer ? undefined : view.state.retry;
  // Shown in a long-term conversation only while something waits on it: a running turn, or a message sent meanwhile.
  const waiting = view.state.streaming || Boolean(view.draft.dock?.queue.length || view.draft.dock?.handoff.length || sending?.length || pendingSteers?.length);
  const showCompacting = isCompacting && !retry && (!longTerm || waiting);
  const hasLiveDraft =
    !view.anchorHasNewer && (view.state.streaming || view.draft.parts.some((part) => part.type !== "tool_call" && part.text.trim() !== "") || Boolean(retry));
  const attachLiveToLastTurn = hasLiveDraft && !sending?.length && items.at(-1)?.kind === "assistant";
  // From the run, until the message that began this turn is stored: the newest one before it may be hours old.
  const liveStartedAt = useMemo(() => liveTurnStartedAt(runStartedAt, view.entries), [runStartedAt, view.entries]);
  // A message drawn at the tail starts a turn (one sent while a turn runs queues instead): its live line shows with it,
  // so the run starting a moment later changes nothing on screen.
  const startsTurn = !view.anchorHasNewer && !hasLiveDraft && !isCompacting && Boolean(sending?.some((item) => !isSystemSender(item.sender)));
  const showStandaloneLiveTurn = (hasLiveDraft && !attachLiveToLastTurn) || startsTurn;

  const {
    answersByTurnId,
    absorbedAnswersByTurnId,
    askedQuestionsByUserId,
    absorbedAnswerIds,
    absorbedToTurnId,
    absorbedSendingKeys,
    triggerTimestampByTurnId,
  } = useMemo(
    () => linkTurnDecisions(items, results, sending, Boolean(view.anchorHasNewer), isCompacting),
    [items, results, sending, view.anchorHasNewer, isCompacting],
  );

  const hasVisibleUserSending = Boolean(!view.anchorHasNewer && sending?.some((item) => !absorbedSendingKeys.has(item.key) && !isSystemSender(item.sender)));
  const {
    triggersByTurnId,
    liveTriggers,
    absorbedTriggerIds,
    absorbedTriggerToTurnId,
    triggerTimestampByTurnId: systemTriggerTimestampByTurnId,
  } = useMemo(
    () => linkSystemTriggers(items, showStandaloneLiveTurn && !hasVisibleUserSending && (!isCompacting || Boolean(retry))),
    [items, showStandaloneLiveTurn, hasVisibleUserSending, isCompacting, retry],
  );

  const visibleItems = useMemo(
    () =>
      absorbedAnswerIds.size === 0 && absorbedTriggerIds.size === 0
        ? items
        : items.filter((item) => !absorbedAnswerIds.has(item.id) && !absorbedTriggerIds.has(item.id)),
    [items, absorbedAnswerIds, absorbedTriggerIds],
  );

  // The room above each visible item (rhythm.ts), from the one shown above it; the live tail goes on from the last.
  const { gaps, lastRhythm } = useMemo(() => {
    const hasProse = (turnEntries: readonly ProjectedAssistantEntry[]): boolean =>
      turnEntries.some((entry) => entry.parts.some((part) => part.type === "text" && part.text.trim().length > 0));
    const rhythmOf = (item: DisplayItem): Rhythm | undefined =>
      item.kind === "compaction" || item.kind === "trigger"
        ? "line"
        : item.kind === "notice"
          ? item.entry.notice.kind === "routine_result" || runCardReplies(item.entry).some((card) => card.expanded)
            ? "assistant"
            : "line"
          : item.kind === "assistant" && absorbedAnswersByTurnId.has(item.id) && !hasProse(item.entries)
            ? "decision"
            : item.kind;
    // With older history still to load, the first item has something above it already: give it that room now, from
    // what is usually there (a reply above the owner's message, the owner's message above a reply), so the page that
    // brings it doesn't grow this row at its top.
    const firstRhythm = visibleItems.map(rhythmOf).find((rhythm) => rhythm !== undefined);
    const next = rhythmChain(canShowOlder && firstRhythm ? (firstRhythm === "user" ? "assistant" : "user") : undefined);
    let last: Rhythm | undefined;
    const out = visibleItems.map((item) => {
      const rhythm = rhythmOf(item);
      if (!rhythm) return 0;
      last = rhythm;
      return next(rhythm);
    });
    return { gaps: out, lastRhythm: last };
  }, [visibleItems, canShowOlder, absorbedAnswersByTurnId]);
  const tailGap = rhythmChain(lastRhythm);
  /** A message not with the agent yet (sent a moment ago, or a steer waiting its turn): drawn as it will be, faded, `note` under it. */
  const waitingMessage = (itemId: string, entry: ProjectedUserEntry, note?: string) => (
    <EntryBoundary key={itemId} fallback={renderFailedFallback} gap={tailGap("user")}>
      <UserItem entry={entry} client={client} itemId={itemId} pendingNote={note} />
    </EntryBoundary>
  );

  // A message drawn below the turns (sent from here, or one the host holds) is newer than any of them.
  const hasSendingBelow = Boolean(sending?.some((item) => !absorbedSendingKeys.has(item.key)));
  const latestAssistantId = useMemo(() => {
    // A history window with newer entries beyond it has no "latest" turn to say how to go on. Nor does a turn with a
    // message already sent after it: its to-do, quick replies and resting footer go as the message is drawn, not when
    // the run starts a moment later, which would pull the message up under the reader.
    if (hasLiveDraft || view.anchorHasNewer || hasSendingBelow) return undefined;
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]!;
      if (item.kind === "notice" || item.kind === "compaction") continue;
      if (item.kind !== "assistant") return undefined;
      return item.id;
    }
    return undefined;
  }, [items, hasLiveDraft, view.anchorHasNewer, hasSendingBelow]);

  const pendingAskTurnId = useMemo(() => {
    if (!pendingAskCallId) return undefined;
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]!;
      if (item.kind === "user") return undefined;
      if (item.kind !== "assistant") continue;
      if (item.entries.some((e) => e.parts.some((p) => p.type === "tool_call" && p.callId === pendingAskCallId))) {
        return item.id;
      }
    }
    return undefined;
  }, [items, pendingAskCallId]);

  // Built per history change, not per streamed frame: the settled rows are the same elements across live tokens, so
  // React skips them and only the live turn renders again.
  const { historyRows, liveTurnId, renderLiveRow } = useMemo(() => {
    const renderItem = (item: DisplayItem, idx: number, live?: ConversationView["draft"], liveStartedAt?: number) => {
      if (item.kind === "compaction") {
        return (
          <EntryBoundary key={item.id} fallback={renderFailedFallback} gap={gaps[idx]}>
            <CompactionItem summary={item.entry.summary} client={client} itemId={item.id} />
          </EntryBoundary>
        );
      }
      if (item.kind === "notice") {
        return (
          <NoticeEntryRow
            key={item.id}
            entry={item.entry}
            client={client}
            highlighted={highlightItemId === item.id}
            fallback={renderFailedFallback}
            gap={gaps[idx]}
            onOpenRun={onSelectConversation}
          />
        );
      }
      if (item.kind === "trigger") {
        return (
          <EntryBoundary key={item.id} fallback={renderFailedFallback} gap={gaps[idx]}>
            <StandaloneTriggerLine trigger={item.trigger} client={client} itemId={item.id} highlighted={highlightItemId === item.id} />
          </EntryBoundary>
        );
      }
      if (item.kind === "user") {
        return (
          <EntryBoundary key={item.id} fallback={renderFailedFallback} gap={gaps[idx]}>
            <UserItem
              entry={item.entry}
              client={client}
              askedQuestions={askedQuestionsByUserId.get(item.id)}
              itemId={item.id}
              highlighted={highlightItemId === item.id}
              onSelectConversation={onSelectConversation}
            />
          </EntryBoundary>
        );
      }
      return (
        <EntryBoundary key={item.id} fallback={renderFailedFallback} gap={gaps[idx]}>
          <AssistantTurnItem
            entries={item.entries}
            results={turnResults.get(item.id) ?? results}
            draftParts={live?.parts}
            liveStartedAt={live ? liveStartedAt : undefined}
            streaming={Boolean(live)}
            retry={live ? retry : undefined}
            isLatest={item.id === latestAssistantId}
            next={item.id === latestAssistantId ? view.draft.dock?.next : undefined}
            onQuickReply={onQuickReply}
            atWindowEdge={view.anchorHasNewer && item === items.at(-1)}
            pendingAskCallId={item.id === pendingAskTurnId ? pendingAskCallId : undefined}
            answeredItems={answersByTurnId.get(item.id)}
            absorbedAnswerItems={absorbedAnswersByTurnId.get(item.id)}
            triggers={triggersByTurnId.get(item.id)}
            triggerTimestamp={systemTriggerTimestampByTurnId.get(item.id) ?? triggerTimestampByTurnId.get(item.id)}
            onRevealDecision={item.id === pendingAskTurnId ? onRevealDecision : undefined}
            client={client}
            onOpenSettings={onOpenSettings}
            itemId={item.id}
            highlighted={highlightItemId === item.id}
            revealSeq={highlightItemId === item.id ? jumpSeq : undefined}
          />
        </EntryBoundary>
      );
    };
    // One element per row, keyed by its item: the live turn keeps its row (and what it mounted) when it settles.
    const row = (item: DisplayItem, idx: number, live?: ConversationView["draft"], liveStartedAt?: number) => (
      <div key={item.id} data-row-id={item.id} {...stylex.props(styles.messageRow)}>
        {renderItem(item, idx, live, liveStartedAt)}
      </div>
    );
    const liveItem = attachLiveToLastTurn ? visibleItems.at(-1) : undefined;
    const historyItems = liveItem ? visibleItems.slice(0, -1) : visibleItems;
    return {
      historyRows: historyItems.map((item, idx) => row(item, idx)),
      liveTurnId: liveItem?.id,
      renderLiveRow: liveItem
        ? (live: ConversationView["draft"], startedAt: number | undefined) => row(liveItem, visibleItems.length - 1, live, startedAt)
        : undefined,
    };
  }, [
    visibleItems,
    items,
    gaps,
    attachLiveToLastTurn,
    retry,
    highlightItemId,
    jumpSeq,
    askedQuestionsByUserId,
    answersByTurnId,
    absorbedAnswersByTurnId,
    triggersByTurnId,
    systemTriggerTimestampByTurnId,
    triggerTimestampByTurnId,
    turnResults,
    results,
    latestAssistantId,
    pendingAskTurnId,
    pendingAskCallId,
    view.anchorHasNewer,
    view.draft.dock?.next,
    onQuickReply,
    client,
    renderFailedFallback,
    onSelectConversation,
    onOpenSettings,
    onRevealDecision,
  ]);

  // Put the reader back on the row they were reading (if it is still loaded) or at the bottom, once loaded.
  useLayoutEffect(() => {
    const el = scrollEl;
    if (restoredIdRef.current === id || !view.loaded || !el || isJumpPending) return;
    restoredIdRef.current = id;
    placed.current = true;
    const mem = getRememberedScrollPosition(id);
    if (mem && !mem.pinned && restoreViewportAnchor(el, mem)) {
      pinned.current = false;
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      chromeRef.current?.setScrollState(dist > 140, el.scrollTop < 48);
      return;
    }
    pinned.current = true;
    el.scrollTop = el.scrollHeight;
  }, [id, view.loaded, scrollEl, isJumpPending]);

  const galleryCatalog = useMemo(
    () => (client.hasFileProtocol ? extractGalleryCatalog(items, (fileId, opts) => fileResolver.fileUrl(fileId, opts), results) : undefined),
    [client.hasFileProtocol, items, results],
  );

  const bubbleTone = resolveBubbleTone(id, kind, assistantAvatar);
  const bubbleTheme = bubbleTone === "session" ? undefined : isDark ? darkBubbleThemes[bubbleTone] : lightBubbleThemes[bubbleTone];

  // Jump-to-message: fetch a window around `jumpSeq` if it is not loaded, glide to its row (or land on it, in a window
  // just fetched), then pulse the highlight.
  useEffect(() => {
    if (!jumpSeq || jumpSeq <= 0) return;
    const jumpKey = `${id}:${jumpSeq}:${jumpNonce ?? 0}`;
    if (handledJumpRef.current === jumpKey) return;
    // On its way already: it aims at its row again every frame.
    if (jumpGlide.current?.key === jumpKey) return;
    jumpGlide.current?.stop();
    jumpGlide.current = null;
    // Its row may be above the rendered window: render everything loaded, and come back with it mounted.
    if (windowed) {
      setRenderFrom(0);
      return;
    }

    const covered = view.loaded && view.entries.length > 0 && firstSeq <= jumpSeq && lastSeq >= jumpSeq;
    if (!covered) {
      pinned.current = false;
      if (fetchingJumpRef.current !== jumpKey) {
        fetchingJumpRef.current = jumpKey;
        void client
          .loadHistoryAround(id, jumpSeq, 35, 35)
          .then((res) => {
            if (fetchingJumpRef.current !== jumpKey) return;
            const hasCoverage = Boolean(res && res.entries.length > 0 && res.entries[0]!.seq <= jumpSeq && res.entries[res.entries.length - 1]!.seq >= jumpSeq);
            if (!hasCoverage) handledJumpRef.current = jumpKey;
          })
          .catch(() => {
            if (fetchingJumpRef.current === jumpKey) handledJumpRef.current = jumpKey;
          });
      }
      return;
    }

    const rawItemId = findItemIdForSeq(items, jumpSeq);
    if (!rawItemId) return;
    const itemId = absorbedToTurnId.get(rawItemId) ?? absorbedTriggerToTurnId.get(rawItemId) ?? rawItemId;
    pinned.current = false;
    setHighlightItemId(undefined);
    const findRow = () =>
      box.current?.querySelector<HTMLElement>(`[data-item-id=${JSON.stringify(itemId)}]`) ??
      box.current?.querySelector<HTMLElement>(rowSelector(itemId)) ??
      null;
    const instant = fetchingJumpRef.current === jumpKey;

    // The reader taking over mid-way ends the jump where they are, without the pulse (or the steps it would open).
    const commitHighlight = (el: HTMLDivElement, interrupted: boolean) => {
      handledJumpRef.current = jumpKey;
      restoredIdRef.current = id; // The jump placed the reading position: the restore waiting on it must not move it.
      placed.current = true;
      chromeRef.current?.setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 140);
      if (interrupted) return;
      setHighlightItemId(itemId);
      clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = setTimeout(() => setHighlightItemId(undefined), 1850);
    };

    // A frame later, so the row has laid out with what loaded around it.
    const raf = requestAnimationFrame(() => {
      const el = box.current;
      if (!el || !findRow()) return;
      stopGlide.current?.();
      stopGlide.current = null;
      scrollingDown.current = false;
      const glide = { key: jumpKey, stop: () => {} };
      jumpGlide.current = glide;
      // When it lands at once (`instant`), this has run before `glide.stop` is set: nothing is left to stop.
      glide.stop = glideToRow(el, findRow, instant, (interrupted) => {
        if (jumpGlide.current === glide) jumpGlide.current = null;
        const cur = box.current;
        if (cur) commitHighlight(cur, interrupted);
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [client, id, jumpSeq, jumpNonce, view.loaded, view.entries.length, firstSeq, lastSeq, items, absorbedToTurnId, absorbedTriggerToTurnId, windowed]);

  const scrollPrefetchRef = useRef({ isJumpPending, canShowOlder, loadingHistory: view.loadingHistory, showOlder });
  useLayoutEffect(() => {
    scrollPrefetchRef.current = { isJumpPending, canShowOlder, loadingHistory: view.loadingHistory, showOlder };
  }, [isJumpPending, canShowOlder, view.loadingHistory, showOlder]);

  const handleScroll = useCallback(() => {
    if (scrollRafRef.current) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      const el = box.current;
      if (!el) return;
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      // Gliding (to the bottom, or up to a jump's row from near it): where it is going decides, not where it is.
      if (scrollingDown.current || jumpGlide.current) return;
      // Only the reader scrolling up leaves the bottom: a row growing (an image arriving, a block highlighted) puts it
      // far from the end a moment before the resize observer follows.
      if (dist < 80) pinned.current = true;
      else if (isReaderScroll()) pinned.current = false;
      chromeRef.current?.setScrollState(!pinned.current && dist > 140, el.scrollTop < 48);
      const s = scrollPrefetchRef.current;
      if (!s.isJumpPending && s.canShowOlder && !s.loadingHistory && el.scrollTop < prefetchMargin(el)) s.showOlder();
    });
  }, [isReaderScroll]);

  return (
    <div {...stylex.props(styles.chatStage, bubbleTheme)} data-bubble-tone={bubbleTone}>
      <div {...stylex.props(styles.messages)} ref={setBoxRef} onScroll={handleScroll} onClickCapture={handleToggleClick} data-chat-scroll="">
        {!view.loaded ? (
          <Loading label={t("chat.loading")} xstyle={styles.chatLoading}>
            {/* Two exchanges of different lengths, the way a conversation opens. */}
            <Skeleton width={220} height={36} radius={14} xstyle={styles.chatLoadingUser} />
            <div {...stylex.props(styles.chatLoadingAssistant)}>
              <Skeleton width="78%" height={12} line />
              <Skeleton width="92%" height={12} line />
              <Skeleton width="54%" height={12} line />
            </div>
            <Skeleton width={160} height={36} radius={14} xstyle={styles.chatLoadingUser} />
            <div {...stylex.props(styles.chatLoadingAssistant)}>
              <Skeleton width="86%" height={12} line />
              <Skeleton width="64%" height={12} line />
            </div>
          </Loading>
        ) : (
          <div ref={contentRef} {...stylex.props(styles.messagesContent)}>
            <ConversationExpandProvider key={id} conversationId={id}>
              <ImageGalleryProvider key={id} client={client} catalog={galleryCatalog}>
                {!hasMessages && !sending?.length && !hasLiveDraft && !isCompacting && view.interrupted.length === 0 && empty && (
                  <EmptyState bare tall icon={IconBubble2} title={empty} xstyle={styles.chatEmptyState} />
                )}
                {/* Before the rows: leaving, it reads them while they are still in the document. */}
                <RememberScrollPosition conversationId={id} scrollEl={scrollEl} pinned={pinned} placed={placed} />
                {(historyRows.length > 0 || renderLiveRow) && (
                  <div {...stylex.props(styles.messageList)}>{renderLiveRow ? [...historyRows, renderLiveRow(view.draft, liveStartedAt)] : historyRows}</div>
                )}
                {/* After the rows, so they have committed when it puts the reader's place back. */}
                <AnchorKeeper liveTurnId={liveTurnId} firstSeq={shownFirstSeq} firstRowId={visibleItems[0]?.id} box={box} pinned={pinned} />
                {!view.anchorHasNewer && view.interrupted.length > 0 && (
                  <InterruptedStatus
                    messages={view.interrupted}
                    gap={tailGap("line")}
                    onRestore={onRestoreInterrupted}
                    onDismiss={() => client.dismissInterrupted(id)}
                  />
                )}
                {!view.anchorHasNewer &&
                  sending
                    ?.filter((item) => !absorbedSendingKeys.has(item.key))
                    .map((item) =>
                      isSystemSender(item.sender) || isTriggerIntent(item.intent) ? (
                        <EntryBoundary key={`sending-${item.key}`} fallback={renderFailedFallback} gap={tailGap("line")}>
                          <StandaloneTriggerLine
                            trigger={buildSystemTrigger({ intent: item.intent, name: item.sender?.name, details: item.details, rawBody: item.text })}
                            client={client}
                            itemId={`sending-${item.key}`}
                          />
                        </EntryBoundary>
                      ) : (
                        waitingMessage(`sending-${item.key}`, sendingEntry(item), heldNote)
                      ),
                    )}
                {showStandaloneLiveTurn && (!isCompacting || retry) && (
                  <EntryBoundary fallback={renderFailedFallback} gap={tailGap("assistant")}>
                    <AssistantTurnItem
                      entries={EMPTY_ENTRIES}
                      results={results}
                      draftParts={view.draft.parts}
                      triggers={liveTriggers.length > 0 ? liveTriggers : undefined}
                      triggerTimestamp={liveTriggers[0]?.timestamp}
                      liveStartedAt={liveStartedAt}
                      streaming
                      retry={retry}
                      isLatest={false}
                      client={client}
                      onOpenSettings={onOpenSettings}
                    />
                  </EntryBoundary>
                )}
                {showCompacting && <CompactionStatus gap={tailGap("assistant")} overflow={view.state.compactionReason === "overflow"} />}
                {!view.anchorHasNewer && pendingSteers && pendingSteers.length > 0 && (
                  <PendingSteerBubbles client={client} items={pendingSteers} waitingIds={waitingIds} held={isCompacting} render={waitingMessage} />
                )}
                {!view.anchorHasNewer && view.draft.dock && view.draft.dock.notes.length > 0 && (
                  <>
                    <Gap px={tailGap("line")} />
                    <PendingNotes client={client} conversationId={id} notes={view.draft.dock.notes} onSelectConversation={onSelectConversation} />
                  </>
                )}
              </ImageGalleryProvider>
            </ConversationExpandProvider>
          </div>
        )}
      </div>
      <ConversationScrollChrome
        chromeRef={chromeRef}
        loadingHistory={view.loadingHistory}
        anchorHasNewer={view.anchorHasNewer}
        streaming={view.state.streaming}
        onScrollToBottom={scrollToBottom}
      />
    </div>
  );
}
