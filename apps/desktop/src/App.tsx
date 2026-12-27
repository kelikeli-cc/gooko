// The desktop window: pairing, then the workspace – the sidebar on the gray page and the page beside it, split by a hairline:
// Gooko main conversation, the tasks and their sessions, settings.

import * as stylex from "@stylexjs/stylex";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  Activity,
  addTransitionType,
  type CSSProperties,
  lazy,
  Suspense,
  startTransition,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  ViewTransition,
} from "react";
import { FilePreviewHost } from "@/components/FilePreviewHost";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { ContextMenu } from "@/components/ui/Menu";
import { Toaster, toast } from "@/components/ui/Toaster";
import { Tooltip, TooltipProvider } from "@/components/ui/Tooltip";
import { IconSidebarSimpleLeftWide } from "@/icons/central";
import { type ConnectionStatus, GookoClient, useClient } from "./client.ts";
import { modalIsOpen } from "./components/focusTrap.ts";
import { GookoIdentityContext, gookoIdentityOf } from "./components/GookoIdentity.tsx";
import { buildMainContextItems } from "./components/LinkHoverPreview.tsx";
import { MentionContext } from "./components/MentionChip.tsx";
import { ClientActiveReporter, ReadMarker } from "./components/WindowFocusReporters.tsx";
import { draftStore } from "./drafts.ts";
import { connectionStatusKey, connectionTone } from "./format.ts";
import { useT } from "./i18n.ts";
import { isPrimaryModifier } from "./keys.ts";
import { mentionTargets } from "./mentions.ts";
import { resetModels, useModels } from "./models.ts";
import { ASSISTANT_DETAILS_KEY } from "./views/conversation/detailsPanel.ts";
import "./theme.ts";
import { homeIdOf } from "./navigation.ts";
import { syncNotificationAvatars } from "./notificationAvatars.ts";
import { PageHistory } from "./pageHistory.ts";
import { queryClient } from "./queryClient.ts";
import { useSidebarPane } from "./sidebarPane.ts";
import { stopConversation } from "./takeBack.ts";
import { soulDrafts } from "./views/assistant/soulDrafts.ts";
import { ConversationPage, clearLostSends } from "./views/ConversationPage.tsx";
import { clearExpandStore } from "./views/conversation/expandState.tsx";
import { clearScrollMemory } from "./views/conversation/scrollMemory.ts";
import { clearTurnIdMemory } from "./views/conversation/turnMemo.ts";
import { type Page, projectSectionId, Sidebar } from "./views/Sidebar.tsx";
import { snapshotQuery } from "./views/settings/queries.ts";
import { GettingStartedCard } from "./views/setup/GettingStartedCard.tsx";
import { SetupGate } from "./views/setup/SetupGate.tsx";
import { shellStyles } from "./views/shell.styles.ts";
import type { NewTaskSeed } from "./views/tasks/NewTaskDialog.tsx";
import { useTaskActions } from "./views/tasks/taskText.ts";
import { VersionGate } from "./views/VersionGate.tsx";
import { initWindowPauseSync } from "./visibility.ts";

const AssistantDialog = lazy(() => import("./views/AssistantDialog.tsx").then((m) => ({ default: m.AssistantDialog })));
const CommandPalette = lazy(() => import("./components/CommandPalette.tsx").then((m) => ({ default: m.CommandPalette })));
const Onboarding = lazy(() => import("./views/Onboarding.tsx").then((m) => ({ default: m.Onboarding })));
const ProjectDialog = lazy(() => import("./views/ProjectDialog.tsx").then((m) => ({ default: m.ProjectDialog })));
const RenameTaskDialog = lazy(() => import("./views/tasks/RenameTaskDialog.tsx").then((m) => ({ default: m.RenameTaskDialog })));
const SettingsPage = lazy(() => import("./views/SettingsPage.tsx").then((m) => ({ default: m.SettingsPage })));
const NewTaskDialog = lazy(() => import("./views/tasks/NewTaskDialog.tsx").then((m) => ({ default: m.NewTaskDialog })));
const TasksPage = lazy(() => import("./views/tasks/TasksPage.tsx").then((m) => ({ default: m.TasksPage })));

const client = new GookoClient();
const prefetchConversation = (id: string) => client.prefetch(id);

const LAST_PROJECT = "gooko.lastProject";

export function App() {
  const t = useT();
  const hasConnection = useClient(client, () => Boolean(client.connection));
  const status = useClient(client, () => client.status);
  const pendingPairLink = useClient(client, () => client.pendingPairLink);
  const unpaired = status === "unpaired" || status === "revoked" || status === "unauthorized" || status === "fingerprint";
  useEffect(() => {
    const onOnline = () => window.gooko?.notifyOnline?.();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []);
  useEffect(() => {
    initWindowPauseSync();
    draftStore.setCloudPusher(async (conversation, text, updatedAt, files, quote) => {
      const fileIds = files.map((f) => ({ id: f.id, name: f.name }));
      await client.request("conversations.draft.save", { id: conversation, text, updatedAt, fileIds, ...(quote ? { quote } : {}) });
    });
    client.setDraftHandlers(
      (snapshot) => draftStore.applyRemoteSnapshot(snapshot),
      (msg) => draftStore.applyRemoteDraft(msg.conversation, msg.text, msg.updatedAt, msg.files, msg.quote),
    );
    return () => {
      draftStore.setCloudPusher(undefined);
      client.setDraftHandlers(undefined, undefined);
    };
  }, []);
  // While already paired, an external gooko:// link never silently replaces the server: ask user to disconnect first.
  // Here and not in the workspace, which the first set-up holds back.
  useEffect(() => {
    if (unpaired || !pendingPairLink || !hasConnection) return;
    client.consumePairLink();
    toast.info(t("pair.disconnectFirst"));
  }, [unpaired, pendingPairLink, hasConnection, t]);
  const [justPaired, setJustPaired] = useState(false);
  const [hostStep, setHostStep] = useState(false);
  useEffect(() => {
    if (unpaired) {
      setJustPaired(true);
      resetModels();
      clearLostSends();
      clearExpandStore();
      clearScrollMemory();
      clearTurnIdMemory();
      soulDrafts.clear();
      draftStore.clearAll();
      queryClient.clear();
    }
  }, [unpaired]);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        {unpaired ? (
          <Suspense fallback={null}>
            <Onboarding client={client} status={status} pendingPairLink={pendingPairLink} onHostStep={setHostStep} />
          </Suspense>
        ) : (
          <VersionGate client={client} connected={status === "connected"}>
            <ClientActiveReporter client={client} connected={status === "connected"} />
            <SetupGate client={client} connected={status === "connected"} waitForFirstCheck={justPaired} hostStep={hostStep}>
              <Workspace status={status} />
            </SetupGate>
            <FilePreviewHost client={client} />
          </VersionGate>
        )}
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function Workspace({ status }: { status: ConnectionStatus }) {
  const t = useT();
  const conversations = useClient(client, () => client.conversations);
  const projects = useClient(client, () => client.projects);
  const assistants = useClient(client, () => client.assistants);
  const tasks = useClient(client, () => client.tasks);
  const suggestions = useClient(client, () => client.suggestions);
  const taskCounts = useClient(client, () => client.taskCounts);
  const isLocal = useClient(client, () => client.isLocal);
  const showMembers = useClient(client, () => client.selfInfo?.user?.role === "owner");
  const error = useClient(client, () => client.error);
  const connected = status === "connected";
  const models = useModels(client, connected);
  const [page, setPageState] = useState<Page>({ kind: "conversation", id: "" });
  const [keptConv, setKeptConv] = useState<Extract<Page, { kind: "conversation" }> | null>(null);
  const currentPageRef = useRef<Page>({ kind: "conversation", id: "" });
  const [pageHistory] = useState(() => new PageHistory({ kind: "conversation", id: "" }));
  const commitPage = useCallback((next: Page) => {
    const prev = currentPageRef.current;
    currentPageRef.current = next;
    const nextKept =
      next.kind === "conversation" && next.id
        ? next
        : next.kind === "settings" && prev.kind === "conversation" && prev.id
          ? prev
          : next.kind === "settings"
            ? undefined
            : null;
    const transitionKind =
      next.kind === "settings" && prev.kind !== "settings"
        ? "settings-enter"
        : next.kind !== "settings" && prev.kind === "settings"
          ? "settings-exit"
          : next.kind === "settings" && prev.kind === "settings" && next.section !== prev.section
            ? "settings-nav"
            : next.kind === "tasks" && prev.kind !== next.kind
              ? "page-new"
              : null;
    const apply = () => {
      if (nextKept !== undefined) setKeptConv(nextKept);
      setPageState(next);
    };
    if (transitionKind) {
      startTransition(() => {
        addTransitionType(transitionKind);
        apply();
      });
    } else {
      apply();
    }
  }, []);
  const setPage = useCallback(
    (next: Page) => {
      pageHistory.visit(next);
      commitPage(next);
    },
    [commitPage, pageHistory],
  );
  const navigateHistory = useCallback(
    (delta: -1 | 1) => {
      const target = pageHistory.step(delta);
      if (target) commitPage(target);
    },
    [commitPage, pageHistory],
  );
  const backFromSettings = useCallback(() => commitPage(pageHistory.leaveSettings()), [commitPage, pageHistory]);
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [newAssistant, setNewAssistant] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<{ readonly id: string; readonly title: string }>();
  const sidebar = useSidebarPane();
  const { folded: collapsed, resizing } = sidebar;
  const following = resizing && !sidebar.gliding;
  const [lastProject, setLastProject] = useState<string | undefined>(() => localStorage.getItem(LAST_PROJECT) ?? undefined);
  const selected = page.kind === "conversation" ? page.id : undefined;
  const current = conversations.find((c) => c.id === selected);

  const onGlobalKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.isComposing || e.keyCode === 229) return;
    const modalOpen = modalIsOpen();
    if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      // A form that took the Esc (cancelling an edit) marks it handled.
      if (page.kind === "settings" && !e.defaultPrevented && !commandOpen && !addProjectOpen && !modalOpen) {
        const active = document.activeElement;
        if (
          !active ||
          active === document.body ||
          !(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement)
        ) {
          e.preventDefault();
          backFromSettings();
        }
      }
      return;
    }
    if (!isPrimaryModifier(e) || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === "k" && !e.shiftKey) {
      if (!commandOpen && modalOpen) return;
      e.preventDefault();
      setCommandOpen(!commandOpen);
    } else if (key === "n" && !e.shiftKey && !commandOpen && !addProjectOpen && !modalOpen) {
      e.preventDefault();
      setNewTask({});
    } else if (key === "," && !e.shiftKey && !commandOpen && !addProjectOpen && !modalOpen) {
      e.preventDefault();
      if (page.kind === "settings") backFromSettings();
      else setPage({ kind: "settings", section: "general" });
    } else if (key === "b" && !e.shiftKey && !commandOpen && !addProjectOpen && !modalOpen) {
      e.preventDefault();
      sidebar.toggle();
    } else if ((e.key === "[" || e.key === "]") && !e.shiftKey && !commandOpen && !addProjectOpen && !modalOpen) {
      e.preventDefault();
      navigateHistory(e.key === "[" ? -1 : 1);
    }
  });

  // Global shortcuts: ⌘K command palette; ⌘N new task; ⌘, settings; ⌘B sidebar; ⌘[/⌘] history; Esc exits settings.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onGlobalKey(e);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // The open conversation is followed live, also one that is not in the list (a finished task's, a routine's run).
  useEffect(() => (selected ? client.subscribe(selected) : undefined), [selected]);
  // A notification click: open that conversation (also in a window opened for it).
  const pendingSelect = useClient(client, () => client.pendingSelect);
  useEffect(() => {
    if (!pendingSelect) return;
    setPage({ kind: "conversation", id: pendingSelect });
    client.consumeSelect();
  }, [pendingSelect, setPage]);
  // The app menu's Settings… and Check for Updates… (electron/menu.ts); ⌘, itself stays with onGlobalKey above.
  useEffect(() => window.gooko?.onOpenSettings?.((section) => setPage({ kind: "settings", section })), [setPage]);
  // Before the list arrives there is no page; then it is the person's own Gooko.
  const homeId = homeIdOf(conversations);
  useEffect(() => {
    if (page.kind === "conversation" && !page.id && homeId) setPage({ kind: "conversation", id: homeId });
  }, [page, homeId, setPage]);
  // A removed project's settings page falls back to the Projects overview section.
  useEffect(() => {
    if (page.kind !== "settings") return;
    const pid = projectSectionId(page.section);
    if (pid && conversations.length > 0 && !projects.some((p) => p.id === pid)) {
      setPage({ kind: "settings", section: "projects" });
    }
  }, [page, projects, conversations.length, setPage]);

  const onOpenCommand = useCallback(() => setCommandOpen(true), []);
  const onCloseCommand = useCallback(() => setCommandOpen(false), []);
  const onOpenAddProject = useCallback(() => setAddProjectOpen(true), []);
  const onOpenAddAssistant = useCallback(() => setNewAssistant(true), []);
  // An assistant is changed in the panel beside its chat.
  const [detailsAsked, setDetailsAsked] = useState(0);
  const onOpenEditAssistant = useCallback(
    (id: string) => {
      localStorage.setItem(ASSISTANT_DETAILS_KEY, "1");
      setDetailsAsked((n) => n + 1);
      setPage({ kind: "conversation", id });
    },
    [setPage],
  );
  const onAssistantDeleted = useCallback(
    (id: string) => {
      const homeId = homeIdOf(client.conversations);
      setKeptConv((prev) => (prev?.id === id ? null : prev));
      pageHistory.forget(id, homeId);
      setPage({ kind: "conversation", id: homeId });
    },
    [setPage, pageHistory.forget],
  );
  const onOpenConversation = useCallback((id: string, title?: string) => setPage({ kind: "conversation", id, ...(title ? { title } : {}) }), [setPage]);
  const onEditProject = useCallback((id: string) => setPage({ kind: "settings", section: `project:${id}` }), [setPage]);
  const onOpenSettings = useCallback((section: Extract<Page, { kind: "settings" }>["section"]) => setPage({ kind: "settings", section }), [setPage]);
  const onStopConversation = useCallback((id: string) => {
    const conv = client.conversations.find((c) => c.id === id);
    if (conv?.setup === "preparing") {
      void client.request("sessions.setup.cancel", { id: id }).catch((reason) => {
        client.showError(reason instanceof Error ? reason.message : String(reason));
      });
      return;
    }
    void stopConversation(client, id);
  }, []);
  const taskActions = useTaskActions(client);
  // "New task": the one dialog a task starts from (⌘N, a project's "+", selected text, ⌘K).
  const [newTask, setNewTask] = useState<NewTaskSeed | null>(null);
  const [newTaskMounted, setNewTaskMounted] = useState(false);
  if (newTask && !newTaskMounted) setNewTaskMounted(true);
  const onNewTask = useCallback((project?: string) => setNewTask(project ? { project } : {}), []);
  const openNewTask = useCallback((seed?: NewTaskSeed) => setNewTask(seed ?? {}), []);
  const guide = useMemo(
    () => <GettingStartedCard client={client} onPage={setPage} onNewTask={onNewTask} onAddProject={onOpenAddProject} />,
    [setPage, onNewTask, onOpenAddProject],
  );
  const closeNewTask = useCallback(() => setNewTask(null), []);
  const onRevealInFinder = useCallback((path: string) => {
    void client.revealInFinder(path);
  }, []);
  const onRename = useCallback((id: string, title: string) => setRenameTarget({ id, title }), []);
  const onCreatedSession = useCallback(
    (id: string, project?: string) => {
      if (project) {
        localStorage.setItem(LAST_PROJECT, project);
        setLastProject(project);
      }
      setPage({ kind: "conversation", id });
    },
    [setPage],
  );
  const onSettingsSaved = useCallback(() => {
    resetModels();
  }, []);
  const buildWorkspaceContextItems = useCallback(
    (target: HTMLElement) =>
      buildMainContextItems(target, t, (text) =>
        openNewTask({
          text,
          ...(current?.project ? { project: current.project } : {}),
          ...(current?.kind === "assistant" ? { who: current.id } : {}),
        }),
      ),
    [t, openNewTask, current?.project, current?.kind, current?.id],
  );

  const offlineBadge =
    collapsed && status !== "connected" ? (
      <button type="button" {...stylex.props(shellStyles.noDrag, shellStyles.badgeButton)} onClick={() => onOpenSettings("devices")}>
        <Badge size="sm" tone={connectionTone(status)} dot>
          {t(connectionStatusKey(status))}
        </Badge>
      </button>
    ) : null;
  const errorBanner = error ? (
    <div {...stylex.props(shellStyles.banner)} role="alert">
      <span>{error}</span>
      <Button size="sm" variant="ghost" xstyle={shellStyles.bannerDismiss} onClick={() => client.dismissError()}>
        {t("chat.dismiss")}
      </Button>
    </div>
  ) : null;

  const mainConversation = useMemo(() => conversations.find((c) => c.id === homeId), [conversations, homeId]);
  const gookoIdentity = useMemo(() => gookoIdentityOf(mainConversation), [mainConversation]);
  useEffect(() => {
    syncNotificationAvatars(mainConversation, assistants);
  }, [mainConversation, assistants]);
  useEffect(() => {
    if (!connected) return;
    // Also the settings snapshot, so Settings opens on it.
    void queryClient.query(snapshotQuery(client)).catch(() => {});
  }, [connected]);
  const mentions = useMemo(
    () => ({ targets: mentionTargets(assistants, homeId, gookoIdentity.name), onOpen: onOpenConversation }),
    [assistants, homeId, gookoIdentity.name, onOpenConversation],
  );

  // Keep the most recent conversation alive inside React <Activity mode="hidden"> while visiting Settings so returning
  // via Esc / ⌘, restores TipTap cursor, open process accordions, and scroll position with zero remount cost.
  const activeConvPage = page.kind === "conversation" ? page : page.kind === "settings" && keptConv ? keptConv : null;
  const activeConvInfo = activeConvPage ? conversations.find((c) => c.id === activeConvPage.id) : undefined;
  const [renameMounted, setRenameMounted] = useState(false);
  if (renameTarget && !renameMounted) setRenameMounted(true);

  const shell = (
    <div
      ref={sidebar.shellRef}
      {...stylex.props(
        shellStyles.shell,
        collapsed && shellStyles.shellCollapsed,
        resizing && shellStyles.shellResizing,
        following && shellStyles.shellFollowing,
      )}
      data-collapsed={collapsed || undefined}
      data-resizing={resizing || undefined}
      style={{ "--gooko-side-w": `${sidebar.width}px` } as CSSProperties}
    >
      <ReadMarker client={client} connected={connected} conversationId={current?.id} unread={Boolean(current?.unread)} />
      <Sidebar
        page={page}
        conversations={conversations}
        projects={projects}
        assistants={assistants}
        status={status}
        isLocal={isLocal}
        showMembers={showMembers}
        width={sidebar.width}
        resizing={resizing}
        collapsed={collapsed}
        tasks={tasks}
        taskCounts={taskCounts}
        homeId={homeId}
        onTaskDone={taskActions.done}
        onTaskPark={taskActions.park}
        onTaskUnpark={taskActions.unpark}
        onNewTask={onNewTask}
        onPage={setPage}
        onBackFromSettings={backFromSettings}
        onOpenCommand={onOpenCommand}
        onEditAssistant={onOpenEditAssistant}
        onAddProject={onOpenAddProject}
        onEditProject={onEditProject}
        onStopConversation={onStopConversation}
        onRename={onRename}
        onRevealInFinder={onRevealInFinder}
        onResizeStart={sidebar.onResizeStart}
        onResizeReset={sidebar.reset}
        onPrefetch={prefetchConversation}
        onResizeStep={sidebar.step}
        guide={guide}
      />
      <ContextMenu aria-label="Gooko" items={buildWorkspaceContextItems}>
        <main {...stylex.props(shellStyles.main)}>
          {activeConvPage && (
            <Activity mode={page.kind === "conversation" ? "visible" : "hidden"}>
              <ConversationPage
                key={activeConvPage.id}
                client={client}
                status={status}
                errorBanner={errorBanner}
                id={activeConvPage.id}
                info={activeConvInfo}
                title={activeConvPage.title}
                jumpSeq={activeConvPage.jumpSeq}
                jumpNonce={activeConvPage.jumpNonce}
                models={models}
                collapsed={collapsed}
                onRename={onRename}
                onOpenSettings={onOpenSettings}
                onSelectConversation={onOpenConversation}
                detailsAsked={detailsAsked}
                onAssistantDeleted={onAssistantDeleted}
              />
            </Activity>
          )}
          {page.kind !== "conversation" && (
            <ViewTransition
              default="none"
              enter={{ "settings-enter": "vt-fade", "page-new": "vt-fade", default: "none" }}
              exit={{ "settings-exit": "vt-fade", default: "none" }}
              update={{ "settings-nav": "vt-fade", "settings-enter": "vt-fade", "settings-exit": "vt-fade", "page-new": "vt-fade", default: "none" }}
            >
              <div {...stylex.props(shellStyles.pageCol)}>
                <header data-drag-region="" {...stylex.props(shellStyles.pageHead, shellStyles.pageHeadBare, collapsed && shellStyles.pageHeadCollapsed)}>
                  {offlineBadge}
                  <div {...stylex.props(shellStyles.pageTitle)} />
                </header>
                {errorBanner}
                {page.kind === "tasks" && (
                  <Suspense fallback={null}>
                    <TasksPage
                      client={client}
                      tasks={tasks}
                      suggestions={suggestions}
                      assistants={assistants}
                      homeId={homeId}
                      onOpenConversation={onOpenConversation}
                      onRename={onRename}
                    />
                  </Suspense>
                )}
                {page.kind === "settings" && (
                  <Suspense fallback={null}>
                    <SettingsPage
                      client={client}
                      status={status}
                      section={page.section}
                      projects={projects}
                      assistants={assistants}
                      models={models}
                      onSelectSection={onOpenSettings}
                      onOpenConversation={onOpenConversation}
                      onAddAssistant={onOpenAddAssistant}
                      onEditAssistant={onOpenEditAssistant}
                      onAddProject={onOpenAddProject}
                      onSaved={onSettingsSaved}
                    />
                  </Suspense>
                )}
              </div>
            </ViewTransition>
          )}
        </main>
      </ContextMenu>
      {/* Last, or the header under it would drag the window instead of taking the click. */}
      <Tooltip content={t(collapsed ? "nav.expand" : "nav.collapse")} shortcut="⌘B" side="bottom">
        <IconButton
          icon={IconSidebarSimpleLeftWide}
          label={t(collapsed ? "nav.expand" : "nav.collapse")}
          title=""
          xstyle={[shellStyles.sideToggle, collapsed && shellStyles.sideToggleFolded, following && shellStyles.shellFollowing]}
          onClick={sidebar.toggle}
        />
      </Tooltip>
      {newTaskMounted && (
        <Suspense fallback={null}>
          <NewTaskDialog
            client={client}
            opened={newTask}
            homeId={homeId}
            models={models}
            contextProject={current?.project ?? lastProject}
            contextAssistant={current?.kind === "assistant" ? current.id : undefined}
            onClose={closeNewTask}
            onStarted={onCreatedSession}
            onAddProject={onOpenAddProject}
            onEditProject={onEditProject}
            onOpenModels={() => onOpenSettings("models")}
          />
        </Suspense>
      )}
      {renameMounted && (
        <Suspense fallback={null}>
          <RenameTaskDialog client={client} task={renameTarget} onClose={() => setRenameTarget(undefined)} />
        </Suspense>
      )}
      {commandOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            client={client}
            conversations={conversations}
            projects={projects}
            assistants={assistants}
            onClose={onCloseCommand}
            onPage={setPage}
            onNewTask={openNewTask}
          />
        </Suspense>
      )}
      {newAssistant && (
        <Suspense fallback={null}>
          <AssistantDialog
            client={client}
            onClose={() => setNewAssistant(false)}
            onCreated={(created) => {
              setNewAssistant(false);
              setPage({ kind: "conversation", id: created.conversationId });
            }}
          />
        </Suspense>
      )}
      {addProjectOpen && (
        <Suspense fallback={null}>
          <ProjectDialog
            client={client}
            projects={projects}
            onClose={() => setAddProjectOpen(false)}
            onAdded={(id) => {
              setAddProjectOpen(false);
              setPage({ kind: "settings", section: `project:${id}` });
            }}
          />
        </Suspense>
      )}
    </div>
  );
  return (
    <GookoIdentityContext value={gookoIdentity}>
      <MentionContext value={mentions}>{shell}</MentionContext>
    </GookoIdentityContext>
  );
}
