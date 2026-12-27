// One conversation as a page: header, streaming chat column, the panel beside it (its history, or a session's details),
// and Merge PR dialog.

import * as stylex from "@stylexjs/stylex";
import {
  Activity,
  addTransitionType,
  lazy,
  type ReactNode,
  Suspense,
  startTransition,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/Resizable";
import { toast } from "@/components/ui/Toaster";
import { isLongTermId, isMainId } from "../../../../src/shared/conversation-ids.ts";
import { type AssistantInfo, type ConnectionStatus, type ConversationInfo, type GookoClient, useClient } from "../client.ts";
import { modalIsOpen } from "../components/focusTrap.ts";
import { useGookoIdentity } from "../components/GookoIdentity.tsx";
import { stepNamesOf } from "../components/stepWords.ts";
import { StepNamesContext } from "../components/TurnProcess.tsx";
import { useT } from "../i18n.ts";
import { isPrimaryModifier } from "../keys.ts";
import type { ModelChoices } from "../models.ts";
import { type ChatColumnHandle, ConversationChatColumn } from "./conversation/ConversationChatColumn.tsx";
import { ConversationHeader } from "./conversation/ConversationHeader.tsx";
import { conversationStyles } from "./conversation/conversation.styles.ts";
import { ASSISTANT_DETAILS_KEY, detailsOpen, sessionHasWorktree } from "./conversation/detailsPanel.ts";
import { isReadOnly } from "./conversation/readOnly.ts";
import { SideDrawer } from "./conversation/SideDrawer.tsx";
import { usePanelGlide } from "./conversation/usePanelGlide.ts";
import { useSessionInfo } from "./conversation/useSessionInfo.ts";
import { EMPTY_SEARCH, type HistorySearch } from "./history/historySearch.ts";
import type { SettingsSection } from "./Sidebar.tsx";
import type { SessionDetailsTab } from "./session/sessionInfo.ts";
import { useTaskActions } from "./tasks/taskText.ts";

const SessionDetails = lazy(() => import("./SessionDetails.tsx").then((m) => ({ default: m.SessionDetails })));
const AssistantPanel = lazy(() => import("./assistant/AssistantPanel.tsx").then((m) => ({ default: m.AssistantPanel })));
const ConversationHistory = lazy(() => import("./history/ConversationHistory.tsx").then((m) => ({ default: m.ConversationHistory })));
const MergePrDialog = lazy(() => import("./conversation/MergePrDialog.tsx").then((m) => ({ default: m.MergePrDialog })));

export { clearLostSends } from "./conversation/ConversationChatColumn.tsx";

const DETAILS_KEY = "gooko.details";
const DETAILS_SIZE_KEY = "gooko.detailsSize";
const detailsTabMemory = new Map<string, SessionDetailsTab>();

function readDetailsSize(): number {
  const n = Number(localStorage.getItem(DETAILS_SIZE_KEY));
  return Number.isFinite(n) && n >= 24 && n <= 65 ? n : 35;
}

const noop = () => undefined;

export interface ConversationPageProps {
  client: GookoClient;
  status: ConnectionStatus;
  errorBanner?: ReactNode;
  info?: ConversationInfo;
  id: string;
  /** What to call it until the server said what it is. */
  title?: string;
  jumpSeq?: number;
  jumpNonce?: number;
  models: ModelChoices;
  collapsed: boolean;
  onRename: (id: string, title: string) => void;
  onOpenSettings?: (section: SettingsSection) => void;
  onSelectConversation?: (id: string) => void;
  /** Goes up when the panel is asked for from outside this page ("Edit" in the sidebar and in Settings). */
  detailsAsked?: number;
  onAssistantDeleted?: (id: string) => void;
}

export function ConversationPage({
  client,
  status,
  errorBanner,
  info,
  id,
  title,
  jumpSeq,
  jumpNonce,
  models,
  collapsed,
  onRename,
  onOpenSettings,
  onSelectConversation,
  detailsAsked = 0,
  onAssistantDeleted = noop,
}: ConversationPageProps) {
  const t = useT();
  const own = useGookoIdentity();
  const assistants = useClient(client, () => client.assistants);
  const projects = useClient(client, () => client.projects);
  const conversations = useClient(client, () => client.conversations);
  // The names tool rows say for the ids they were given (sessions, assistants, projects).
  const stepNames = useMemo(() => stepNamesOf(conversations, assistants, projects), [conversations, assistants, projects]);
  // Subscribe only to coarse view fields so 60fps token deltas never re-render header, split layout, or SessionDetails.
  const subscribeView = useCallback((listener: () => void) => client.onViewChange(id, listener), [client, id]);
  const turnGoing = useSyncExternalStore(subscribeView, () => client.view(id).state.turnStartedAt !== undefined);
  const unlistedInfo = useSyncExternalStore(subscribeView, () => client.view(id).info);

  const effectiveInfo = info ?? unlistedInfo;
  const readOnly = isReadOnly(id, effectiveInfo);
  // A task's conversation, with its folder in place (a finished one's is put away, and made again when it goes on).
  const session = effectiveInfo?.kind === "session" && effectiveInfo.setup !== "archived";
  const specialist: AssistantInfo | undefined = effectiveInfo?.kind === "assistant" ? assistants.find((a) => a.conversationId === effectiveInfo.id) : undefined;
  const longTerm = isLongTermId(id) && !readOnly;
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyFocusTick, setHistoryFocusTick] = useState(0);
  const historySearch = useRef<HistorySearch>(undefined);
  const [activeJump, setActiveJump] = useState<{ seq: number; nonce: number } | null>(() => (jumpSeq && jumpSeq > 0 ? { seq: jumpSeq, nonce: 1 } : null));
  const externalJumpKey = `${jumpSeq ?? 0}:${jumpNonce ?? 0}`;
  const [syncedJumpKey, setSyncedJumpKey] = useState(externalJumpKey);
  if (syncedJumpKey !== externalJumpKey) {
    setSyncedJumpKey(externalJumpKey);
    if (jumpSeq && jumpSeq > 0) {
      setActiveJump((prev) => ({ seq: jumpSeq, nonce: (prev?.nonce ?? 0) + 1 }));
    }
  }
  // Open by itself only for a session with a worktree (detailsPanel.ts); a toggle on this page wins.
  const detailsKey = longTerm ? ASSISTANT_DETAILS_KEY : DETAILS_KEY;
  const [storedDetails] = useState(() => localStorage.getItem(detailsKey));
  const [detailsChoice, setDetailsChoice] = useState<boolean>();
  const details = detailsOpen(storedDetails, longTerm ? storedDetails === "1" : sessionHasWorktree(effectiveInfo), detailsChoice);
  // One panel beside the chat at a time: the history lies over the details while it is open.
  const panel = historyOpen ? "history" : (session || longTerm) && details ? "details" : undefined;
  const detailsShown = panel === "details";
  const detailsRef = useRef(detailsShown);
  useLayoutEffect(() => {
    detailsRef.current = detailsShown;
  }, [detailsShown]);
  // Refreshed only when toggling details ON (never during drag) so dragging doesn't re-render or break double-click reset.
  const [detailsDefaultSize, setDetailsDefaultSize] = useState(readDetailsSize);
  const pageBodyRef = useRef<HTMLElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const { drawn, byHand } = usePanelGlide(panel, pageBodyRef, paneRef, detailsDefaultSize);
  const [narrow, setNarrow] = useState(false);
  const floating = narrow ? panel : undefined;
  const detailsToggleRef = useRef<HTMLButtonElement>(null);
  const [detailsTab, setDetailsTabState] = useState<SessionDetailsTab>(() => detailsTabMemory.get(id) ?? "changes");
  const setDetailsTab = useCallback(
    (next: SessionDetailsTab) => {
      detailsTabMemory.set(id, next);
      if (detailsTabMemory.size > 40) {
        const first = detailsTabMemory.keys().next().value;
        if (first) detailsTabMemory.delete(first);
      }
      startTransition(() => {
        addTransitionType("tab-switch");
        setDetailsTabState(next);
      });
    },
    [id],
  );
  const [selectedWorkspace, setSelectedWorkspace] = useState<string | undefined>(undefined);
  const [actionBusy, setActionBusy] = useState(false);
  const actionBusyRef = useRef(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [merging, setMerging] = useState(false);
  const chatHandleRef = useRef<ChatColumnHandle>(null);
  const focusComposer = useRef(false);

  const showDetails = useCallback(
    (next: boolean) => {
      detailsRef.current = next;
      localStorage.setItem(detailsKey, next ? "1" : "0");
      byHand();
      startTransition(() => {
        if (next) setDetailsDefaultSize(readDetailsSize());
        setDetailsChoice(next);
        setHistoryOpen(false);
      });
    },
    [byHand, detailsKey],
  );
  const toggleDetails = useCallback(() => showDetails(!detailsRef.current), [showDetails]);

  // A page opened by asking for it starts with it open (`storedDetails`).
  const askedBefore = useRef(detailsAsked);
  useEffect(() => {
    if (askedBefore.current === detailsAsked) return;
    askedBefore.current = detailsAsked;
    showDetails(true);
  }, [detailsAsked, showDetails]);

  const openHistory = useCallback(() => {
    byHand();
    startTransition(() => {
      setDetailsDefaultSize(readDetailsSize());
      setHistoryOpen(true);
      setHistoryFocusTick((v) => v + 1);
    });
  }, [byHand]);

  const closeHistory = useCallback(() => {
    historySearch.current = undefined;
    focusComposer.current = true;
    byHand();
    startTransition(() => setHistoryOpen(false));
  }, [byHand]);
  // Once it is closed, not before: under the drawer the chat is inert and takes no focus.
  useEffect(() => {
    if (historyOpen || !focusComposer.current) return;
    focusComposer.current = false;
    chatHandleRef.current?.focus();
  }, [historyOpen]);

  const closeDetails = useCallback(() => showDetails(false), [showDetails]);
  const closeFloating = floating === "history" ? closeHistory : closeDetails;

  const onPageKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    // The narrow page's drawer is not one: ⌘\ closes it.
    if (modalIsOpen()) return;
    if (!isPrimaryModifier(e) || e.altKey || e.shiftKey) return;
    const key = e.key.toLowerCase();
    if (key === "f") {
      e.preventDefault();
      openHistory();
    } else if (e.key === "\\" && (session || longTerm)) {
      e.preventDefault();
      toggleDetails();
    }
  });

  // ⌘F / Ctrl+F opens the history; ⌘\ toggles the details.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onPageKey(e);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const handleLocalJump = useCallback((seq: number) => {
    setActiveJump((prev) => ({ seq, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);

  /** A pick in the history: the drawer makes room for the message, and keeps what was looked for. */
  const goToRecord = useCallback(
    (seq: number) => {
      if (narrowRef.current) startTransition(() => setHistoryOpen(false));
      handleLocalJump(seq);
    },
    [handleLocalJump],
  );

  const openAssistants = useCallback(() => onOpenSettings?.("assistants"), [onOpenSettings]);
  /** The message a memory came from: the drawer makes room for it. */
  const goToNote = useCallback(
    (seq: number) => {
      if (narrowRef.current) showDetails(false);
      handleLocalJump(seq);
    },
    [handleLocalJump, showDetails],
  );

  const goToDay = useCallback(
    (day: string) => {
      historySearch.current = { ...EMPTY_SEARCH, day };
      openHistory();
    },
    [openHistory],
  );

  const infoPr = effectiveInfo?.pr;
  // What `sessions.get` words its next step by, beside the folder: its pull request, and whether its task is finished or
  // proposed as finished.
  const finishKey = useClient(client, () => {
    const task = client.tasks.find((item) => item.id === id);
    return task?.reason === "ready" ? `ready:${task.line ?? ""}` : task?.reason === "done" ? "done" : "";
  });
  const prKey = infoPr ? `${infoPr.number}:${infoPr.tone}:${infoPr.draft ? "draft" : ""}` : "";
  const { sessionInfo, sessionRefreshTick, sessionLoading, sessionFailed, loadSessionInfo, refreshSession } = useSessionInfo(
    client,
    id,
    session,
    effectiveInfo?.setup,
    effectiveInfo?.running,
    selectedWorkspace,
    prKey,
    finishKey,
  );

  // Switch the panel to a floating drawer when page-body is too narrow for a comfortable side-by-side split.
  const narrowRef = useRef(false);
  useEffect(() => {
    const el = pageBodyRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const next = el.clientWidth > 0 && el.clientWidth < 760;
      if (narrowRef.current && !next) setDetailsDefaultSize(readDetailsSize());
      narrowRef.current = next;
      setNarrow(next);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const openDetailsOn = useCallback(
    (tab: SessionDetailsTab) => {
      setDetailsTab(tab);
      showDetails(true);
    },
    [setDetailsTab, showDetails],
  );

  const refreshSessionQuiet = useCallback(() => {
    void loadSessionInfo(true);
  }, [loadSessionInfo]);

  const sendPromptText = useCallback(
    (text: string) => {
      if (actionBusyRef.current) return;
      actionBusyRef.current = true;
      setActionBusy(true);
      const run = chatHandleRef.current ? chatHandleRef.current.send(text, "prompt") : Promise.resolve(false);
      void run
        .then((ok) => {
          if (!ok) toast.error(t("composer.notSent"));
        })
        .finally(() => {
          actionBusyRef.current = false;
          setActionBusy(false);
        });
    },
    [t],
  );

  const taskActions = useTaskActions(client);
  const finishTask = useCallback(() => void taskActions.done({ id }), [id, taskActions]);
  const reopenTask = useCallback(() => void taskActions.reopen({ id }), [id, taskActions]);

  const openMergeDialog = useCallback(() => {
    setMergeOpen(true);
  }, []);

  const closeMergeDialog = useCallback(() => {
    setMergeOpen(false);
  }, []);

  const project = effectiveInfo?.project ? projects.find((p) => p.id === effectiveInfo.project) : undefined;
  const projectTitle = effectiveInfo?.kind === "run" ? t("routines.resultFrom") : (project?.title ?? effectiveInfo?.project ?? t("nav.noProject"));
  const running = !readOnly && turnGoing;
  const pr = sessionInfo?.git?.pr;
  const assistantName = specialist?.name ?? (isMainId(id) ? own.name : undefined);
  const chatColumn = (
    <StepNamesContext value={stepNames}>
      <ConversationChatColumn
        chatHandleRef={chatHandleRef}
        client={client}
        id={id}
        info={effectiveInfo}
        assistantTint={specialist?.tint}
        assistantName={assistantName}
        readOnly={readOnly}
        jumpSeq={activeJump?.seq}
        jumpNonce={activeJump?.nonce}
        onJumpTo={handleLocalJump}
        models={models}
        setupProgress={sessionInfo?.setupProgress}
        onRefreshSessionQuiet={refreshSessionQuiet}
        onDone={finishTask}
        onOpenSettings={onOpenSettings}
        onSelectConversation={onSelectConversation}
      />
    </StepNamesContext>
  );

  const panelLabel = t(drawn === "history" ? "history.title" : "session.details");
  const sidePanel = (
    <Suspense fallback={null}>
      {drawn === "history" && (
        <ConversationHistory
          client={client}
          conversationId={id}
          assistantName={assistantName}
          running={running}
          focusTick={historyFocusTick}
          remembered={historySearch}
          chat={pageBodyRef}
          floating={floating !== undefined}
          onGoTo={goToRecord}
          onClose={closeHistory}
        />
      )}
      {longTerm && (details || drawn === "details") && (
        <Activity mode={drawn === "details" ? "visible" : "hidden"}>
          <AssistantPanel
            client={client}
            conversationId={id}
            assistant={specialist?.id}
            name={assistantName ?? ""}
            running={running}
            projects={projects}
            assistants={assistants}
            models={models}
            onGoTo={goToNote}
            onGoToDay={goToDay}
            onOpenRun={onSelectConversation ?? noop}
            onDeleted={onAssistantDeleted}
            onOpenAll={openAssistants}
            {...(floating ? { onClose: closeDetails } : {})}
          />
        </Activity>
      )}
      {/* Kept under the history: what was open in it, a file or a folder, is still open after. */}
      {session && (details || drawn === "details") && (
        <Activity mode={drawn === "details" ? "visible" : "hidden"}>
          <SessionDetails
            key={effectiveInfo.id}
            client={client}
            info={effectiveInfo}
            running={running}
            actionBusy={actionBusy}
            models={models}
            data={sessionInfo}
            refreshTick={sessionRefreshTick}
            loading={sessionLoading}
            failed={sessionFailed}
            tab={detailsTab}
            workspace={selectedWorkspace ?? sessionInfo?.activeWorkspace}
            onSelectWorkspace={setSelectedWorkspace}
            onTabChange={setDetailsTab}
            onRefresh={refreshSession}
            onSendPrompt={sendPromptText}
            onOpenMerge={openMergeDialog}
            onDone={finishTask}
            {...(floating ? { onClose: closeDetails } : {})}
          />
        </Activity>
      )}
    </Suspense>
  );

  return (
    <>
      <ConversationHeader
        client={client}
        status={status}
        info={effectiveInfo}
        id={id}
        title={title}
        session={session}
        readOnly={readOnly}
        specialist={specialist}
        projectTitle={projectTitle}
        sessionInfo={sessionInfo}
        sessionInfoStale={Boolean(selectedWorkspace && sessionInfo && sessionInfo.activeWorkspace !== selectedWorkspace)}
        isPrimaryWorkspace={!selectedWorkspace || selectedWorkspace === effectiveInfo?.cwd}
        running={running}
        actionBusy={actionBusy}
        merging={merging}
        collapsed={collapsed}
        details={detailsShown}
        history={historyOpen}
        detailsToggleRef={detailsToggleRef}
        onToggleDetails={toggleDetails}
        onToggleHistory={historyOpen ? closeHistory : openHistory}
        onOpenDetailsOn={openDetailsOn}
        onSendPrompt={sendPromptText}
        onOpenMerge={openMergeDialog}
        onDone={finishTask}
        onReopen={reopenTask}
        onRename={onRename}
        onOpenSettings={onOpenSettings}
      />
      {errorBanner}

      <section ref={pageBodyRef} {...stylex.props(conversationStyles.pageBody)} aria-label={assistantName ?? effectiveInfo?.title ?? title}>
        <ResizablePanelGroup
          direction="horizontal"
          inert={floating !== undefined || undefined}
          xstyle={conversationStyles.sessionSplit}
          onLayout={(sizes) => {
            if (!panel || narrow) return;
            const right = sizes[1];
            if (typeof right === "number" && right >= 24 && right <= 65) {
              localStorage.setItem(DETAILS_SIZE_KEY, String(Math.round(right)));
            }
          }}
        >
          <ResizablePanel id="chat" defaultSize={drawn && !narrow ? 100 - detailsDefaultSize : 100} minSize={35}>
            {chatColumn}
          </ResizablePanel>
          {drawn && !narrow && (
            <>
              <ResizableHandle aria-label={panelLabel} />
              <ResizablePanel
                ref={paneRef}
                id="details"
                inert={!panel || undefined}
                xstyle={conversationStyles.sidePane}
                defaultSize={detailsDefaultSize}
                minSize={24}
                maxSize={65}
              >
                {sidePanel}
              </ResizablePanel>
            </>
          )}
        </ResizablePanelGroup>
        {narrow && (
          <SideDrawer
            open={panel !== undefined}
            label={panelLabel}
            container={pageBodyRef}
            // The history moves the focus itself, to the composer.
            finalFocus={panel === "details" ? detailsToggleRef : undefined}
            onClose={closeFloating}
          >
            {sidePanel}
          </SideDrawer>
        )}
      </section>

      {mergeOpen && pr && (
        <Suspense fallback={null}>
          <MergePrDialog
            client={client}
            conversationId={id}
            workspace={sessionInfo?.activeWorkspace ?? selectedWorkspace}
            pr={pr}
            onClose={closeMergeDialog}
            onMerged={refreshSession}
            onMergingChange={setMerging}
          />
        </Suspense>
      )}
    </>
  );
}
