// One conversation as a page: header, streaming chat column, resizable session details panel, and Merge PR dialog.

import * as stylex from "@stylexjs/stylex";
import {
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
  ViewTransition,
} from "react";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/Resizable";
import { toast } from "@/components/ui/Toaster";
import { isMainId } from "../../../../src/shared/conversation-ids.ts";
import { type AssistantInfo, type ConnectionStatus, type ConversationInfo, type GookoClient, useClient } from "../client.ts";
import { handleFocusTrapTab, modalIsOpen } from "../components/focusTrap.ts";
import { useGookoIdentity } from "../components/GookoIdentity.tsx";
import { stepNamesOf } from "../components/stepWords.ts";
import { StepNamesContext } from "../components/TurnProcess.tsx";
import { useT } from "../i18n.ts";
import { isPrimaryModifier } from "../keys.ts";
import type { ModelChoices } from "../models.ts";
import { type ChatColumnHandle, ConversationChatColumn } from "./conversation/ConversationChatColumn.tsx";
import { ConversationHeader } from "./conversation/ConversationHeader.tsx";
import { conversationStyles } from "./conversation/conversation.styles.ts";
import { detailsOpen, sessionHasWorktree } from "./conversation/detailsPanel.ts";
import { isReadOnly } from "./conversation/readOnly.ts";
import { useSessionInfo } from "./conversation/useSessionInfo.ts";
import type { SettingsSection } from "./Sidebar.tsx";
import type { SessionDetailsTab } from "./session/sessionInfo.ts";
import type { NewTaskSeed } from "./tasks/NewTaskDialog.tsx";
import { NewTaskActionContext } from "./tasks/newTaskContext.ts";
import { useTaskActions } from "./tasks/taskText.ts";

const SessionDetails = lazy(() => import("./SessionDetails.tsx").then((m) => ({ default: m.SessionDetails })));
const ConversationSearchBar = lazy(() => import("./conversation/ConversationSearchBar.tsx").then((m) => ({ default: m.ConversationSearchBar })));
const MergePrDialog = lazy(() => import("./conversation/MergePrDialog.tsx").then((m) => ({ default: m.MergePrDialog })));

export { clearLostSends } from "./conversation/ConversationChatColumn.tsx";

const DETAILS_KEY = "gooko.details";
const DETAILS_SIZE_KEY = "gooko.detailsSize";
const detailsTabMemory = new Map<string, SessionDetailsTab>();

function readDetailsSize(): number {
  const n = Number(localStorage.getItem(DETAILS_SIZE_KEY));
  return Number.isFinite(n) && n >= 24 && n <= 65 ? n : 35;
}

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
  onExpand: () => void;
  onRename: (id: string, title: string) => void;
  onOpenSettings?: (section: SettingsSection) => void;
  onEditAssistant?: (id: string) => void;
  onSelectConversation?: (id: string) => void;
  onNewTask?: (seed?: NewTaskSeed) => void;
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
  onExpand,
  onRename,
  onOpenSettings,
  onEditAssistant,
  onSelectConversation,
  onNewTask,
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
  const streaming = useSyncExternalStore(subscribeView, () => client.view(id).state.streaming);
  const unlistedInfo = useSyncExternalStore(subscribeView, () => client.view(id).info);

  const effectiveInfo = info ?? unlistedInfo;
  const readOnly = isReadOnly(id, effectiveInfo);
  // A task's conversation, with its folder in place (a finished one's is put away, and made again when it goes on).
  const session = effectiveInfo?.kind === "session" && effectiveInfo.setup !== "archived";
  const specialist: AssistantInfo | undefined = effectiveInfo?.kind === "assistant" ? assistants.find((a) => a.conversationId === effectiveInfo.id) : undefined;
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchFocusTick, setSearchFocusTick] = useState(0);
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
  const [storedDetails] = useState(() => localStorage.getItem(DETAILS_KEY));
  const [detailsChoice, setDetailsChoice] = useState<boolean>();
  const details = detailsOpen(storedDetails, sessionHasWorktree(effectiveInfo), detailsChoice);
  const detailsRef = useRef(details);
  useLayoutEffect(() => {
    detailsRef.current = details;
  }, [details]);
  // Refreshed only when toggling details ON (never during drag) so dragging doesn't re-render or break double-click reset.
  const [detailsDefaultSize, setDetailsDefaultSize] = useState(readDetailsSize);
  const [narrow, setNarrow] = useState(false);
  const floatingDetails = session && narrow && details;
  const pageBodyRef = useRef<HTMLElement>(null);
  const detailsToggleRef = useRef<HTMLButtonElement>(null);
  const drawerCloseRef = useRef<HTMLButtonElement>(null);
  const wasFloatingRef = useRef(false);
  useLayoutEffect(() => {
    if (floatingDetails) drawerCloseRef.current?.focus({ preventScroll: true });
    else if (wasFloatingRef.current) detailsToggleRef.current?.focus({ preventScroll: true });
    wasFloatingRef.current = floatingDetails;
  }, [floatingDetails]);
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

  const toggleDetails = useCallback(() => {
    const next = !detailsRef.current;
    detailsRef.current = next;
    localStorage.setItem(DETAILS_KEY, next ? "1" : "0");
    startTransition(() => {
      if (narrowRef.current) addTransitionType("drawer");
      if (next) setDetailsDefaultSize(readDetailsSize());
      setDetailsChoice(next);
    });
  }, []);

  const onPageKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    // The details drawer is modal too, but its own Esc and ⌘\ close it.
    const modalOpen = modalIsOpen();
    if (modalOpen) return;
    if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      if (floatingDetails) {
        e.preventDefault();
        detailsRef.current = false;
        localStorage.setItem(DETAILS_KEY, "0");
        startTransition(() => {
          addTransitionType("drawer");
          setDetailsChoice(false);
        });
      }
      return;
    }
    if (!isPrimaryModifier(e) || e.altKey || e.shiftKey) return;
    const key = e.key.toLowerCase();
    if (key === "f" && !floatingDetails) {
      e.preventDefault();
      startTransition(() => {
        addTransitionType("search-bar");
        setSearchOpen(true);
        setSearchFocusTick((v) => v + 1);
      });
    } else if (e.key === "\\" && session) {
      e.preventDefault();
      toggleDetails();
    }
  });

  // ⌘F / Ctrl+F opens in-conversation search; ⌘\ toggles session details; Esc dismisses narrow floating details drawer.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onPageKey(e);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const handleLocalJump = useCallback((seq: number) => {
    setActiveJump((prev) => ({ seq, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);

  const closeSearchBar = useCallback(() => {
    startTransition(() => {
      addTransitionType("search-bar");
      setSearchOpen(false);
    });
    requestAnimationFrame(() => chatHandleRef.current?.focus());
  }, []);

  const infoPr = effectiveInfo?.pr;
  // What `session_info` words its next step by, beside the folder: its pull request, and whether its task is finished or
  // proposed as finished.
  const finishKey = useClient(client, () => {
    const task = client.tasks.find((item) => item.id === id);
    return task?.reason === "ready" ? `ready:${task.line ?? ""}` : task?.reason === "done" ? "done" : "";
  });
  const factsKey = `${infoPr ? `${infoPr.number}:${infoPr.tone}` : ""}|${finishKey}`;
  const { sessionInfo, sessionRefreshTick, sessionLoading, sessionFailed, loadSessionInfo, refreshSession } = useSessionInfo(
    client,
    id,
    session,
    effectiveInfo?.setup,
    effectiveInfo?.running,
    selectedWorkspace,
    factsKey,
  );

  // Switch details to a floating drawer when page-body is too narrow for a comfortable side-by-side split.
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
      detailsRef.current = true;
      localStorage.setItem(DETAILS_KEY, "1");
      startTransition(() => {
        if (narrowRef.current) addTransitionType("drawer");
        setDetailsDefaultSize(readDetailsSize());
        setDetailsChoice(true);
      });
    },
    [setDetailsTab],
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
  const running = !readOnly && (streaming || Boolean(effectiveInfo?.running));
  const pr = sessionInfo?.git?.pr;
  const searchBar = searchOpen ? (
    <Suspense fallback={null}>
      <ViewTransition default="none" enter={{ "search-bar": "vt-search", default: "none" }} exit={{ "search-bar": "vt-search", default: "none" }}>
        <ConversationSearchBar client={client} conversationId={id} focusTick={searchFocusTick} onJumpToSeq={handleLocalJump} onClose={closeSearchBar} />
      </ViewTransition>
    </Suspense>
  ) : undefined;

  const saveAsTask = useMemo(
    () =>
      onNewTask
        ? (text: string) =>
            onNewTask({
              text: text.trim(),
              ...(effectiveInfo?.project ? { project: effectiveInfo.project } : {}),
              ...(effectiveInfo?.kind === "assistant" ? { who: effectiveInfo.id } : {}),
            })
        : undefined,
    [onNewTask, effectiveInfo?.project, effectiveInfo?.kind, effectiveInfo?.id],
  );
  const chatColumn = (
    <NewTaskActionContext value={saveAsTask}>
      <StepNamesContext value={stepNames}>
        <ConversationChatColumn
          chatHandleRef={chatHandleRef}
          client={client}
          id={id}
          info={effectiveInfo}
          assistantTint={specialist?.tint}
          readOnly={readOnly}
          jumpSeq={activeJump?.seq}
          jumpNonce={activeJump?.nonce}
          searchBar={searchBar}
          models={models}
          setupProgress={sessionInfo?.setupProgress}
          onRefreshSessionQuiet={refreshSessionQuiet}
          onDone={finishTask}
          onOpenSettings={onOpenSettings}
          onSelectConversation={onSelectConversation}
        />
      </StepNamesContext>
    </NewTaskActionContext>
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
        details={details}
        detailsToggleRef={detailsToggleRef}
        onExpand={onExpand}
        onToggleDetails={toggleDetails}
        onOpenDetailsOn={openDetailsOn}
        onRefreshSession={refreshSession}
        onSendPrompt={sendPromptText}
        onOpenMerge={openMergeDialog}
        onDone={finishTask}
        onReopen={reopenTask}
        onRename={onRename}
        onOpenSettings={onOpenSettings}
        onEditAssistant={onEditAssistant}
      />
      {errorBanner}

      <section
        ref={pageBodyRef}
        {...stylex.props(conversationStyles.pageBody)}
        aria-label={specialist?.name ?? (isMainId(id) ? own.name : (effectiveInfo?.title ?? title))}
      >
        {session && effectiveInfo ? (
          <>
            <ResizablePanelGroup
              direction="horizontal"
              inert={floatingDetails || undefined}
              xstyle={conversationStyles.sessionSplit}
              onLayout={(sizes) => {
                if (!details || narrow) return;
                const right = sizes[1];
                if (typeof right === "number" && right >= 24 && right <= 65) {
                  localStorage.setItem(DETAILS_SIZE_KEY, String(Math.round(right)));
                }
              }}
            >
              <ResizablePanel id="chat" defaultSize={details && !narrow ? 100 - detailsDefaultSize : 100} minSize={35}>
                {chatColumn}
              </ResizablePanel>
              {details && !narrow && (
                <>
                  <ResizableHandle aria-label={t("session.details")} />
                  <ResizablePanel id="details" defaultSize={detailsDefaultSize} minSize={24} maxSize={65}>
                    <Suspense fallback={null}>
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
                      />
                    </Suspense>
                  </ResizablePanel>
                </>
              )}
            </ResizablePanelGroup>
            {floatingDetails && (
              <>
                <ViewTransition default="none" enter={{ drawer: "vt-fade", default: "none" }} exit={{ drawer: "vt-fade", default: "none" }}>
                  <button
                    type="button"
                    {...stylex.props(conversationStyles.detailsBackdrop)}
                    aria-label={t("common.close")}
                    tabIndex={-1}
                    onClick={toggleDetails}
                  />
                </ViewTransition>
                <ViewTransition default="none" enter={{ drawer: "vt-drawer", default: "none" }} exit={{ drawer: "vt-drawer", default: "none" }}>
                  <div
                    {...stylex.props(conversationStyles.detailsOverlay)}
                    role="dialog"
                    aria-modal="true"
                    aria-label={t("session.details")}
                    data-details-drawer=""
                    onKeyDown={(e) => handleFocusTrapTab(e.nativeEvent, e.currentTarget)}
                  >
                    <Suspense fallback={null}>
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
                        onClose={toggleDetails}
                        closeButtonRef={drawerCloseRef}
                      />
                    </Suspense>
                  </div>
                </ViewTransition>
              </>
            )}
          </>
        ) : (
          chatColumn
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
