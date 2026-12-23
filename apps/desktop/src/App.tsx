// The desktop window: pairing, then the workspace – the sidebar on the gray page and the page as a rounded panel:
// Gooko main conversation, the tasks and their sessions, settings.

import * as stylex from "@stylexjs/stylex";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  Activity,
  addTransitionType,
  type CSSProperties,
  lazy,
  type PointerEvent as ReactPointerEvent,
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
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { IconButton } from "@/components/ui/IconButton";
import { ContextMenu } from "@/components/ui/Menu";
import { Toaster, toast } from "@/components/ui/Toaster";
import { Tooltip, TooltipProvider } from "@/components/ui/Tooltip";
import { IconSidebarSimpleLeftWide } from "@/icons/central";
import { type AssistantInfo, type ConnectionStatus, GookoClient, type SafePairLink, useClient } from "./client.ts";
import { modalIsOpen } from "./components/focusTrap.ts";
import { GookoIdentityContext, gookoIdentityOf } from "./components/GookoIdentity.tsx";
import { buildMainContextItems } from "./components/LinkHoverPreview.tsx";
import { MentionContext } from "./components/MentionChip.tsx";
import { ClientActiveReporter, ReadMarker } from "./components/WindowFocusReporters.tsx";
import { draftStore } from "./drafts.ts";
import { connectionStatusKey } from "./format.ts";
import { useT } from "./i18n.ts";
import { isPrimaryModifier } from "./keys.ts";
import { mentionTargets } from "./mentions.ts";
import { resetModels, useModels } from "./models.ts";
import "./theme.ts";
import { homeIdOf, isGookoId, isRunConversation } from "./navigation.ts";
import { syncNotificationAvatars } from "./notificationAvatars.ts";
import { serverCompat } from "./protocolCompat.ts";
import { queryClient } from "./queryClient.ts";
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
import { TaskRemoveDialog, useTaskFinish } from "./views/tasks/TaskFinish.tsx";
import { initWindowPauseSync } from "./visibility.ts";

const ArchiveSessionDialog = lazy(() => import("./components/ArchiveSessionDialog.tsx").then((m) => ({ default: m.ArchiveSessionDialog })));
const AssistantDialog = lazy(() => import("./views/AssistantDialog.tsx").then((m) => ({ default: m.AssistantDialog })));
const CommandPalette = lazy(() => import("./components/CommandPalette.tsx").then((m) => ({ default: m.CommandPalette })));
const Onboarding = lazy(() => import("./views/Onboarding.tsx").then((m) => ({ default: m.Onboarding })));
const ProjectDialog = lazy(() => import("./views/ProjectDialog.tsx").then((m) => ({ default: m.ProjectDialog })));
const RenameSessionDialog = lazy(() => import("./views/RenameSessionDialog.tsx").then((m) => ({ default: m.RenameSessionDialog })));
const SettingsPage = lazy(() => import("./views/SettingsPage.tsx").then((m) => ({ default: m.SettingsPage })));
const NewTaskDialog = lazy(() => import("./views/tasks/NewTaskDialog.tsx").then((m) => ({ default: m.NewTaskDialog })));
const TasksPage = lazy(() => import("./views/tasks/TasksPage.tsx").then((m) => ({ default: m.TasksPage })));

const client = new GookoClient();
const prefetchConversation = (id: string) => client.prefetch(id);

const LAST_PROJECT = "gooko.lastProject";
const SIDEBAR_KEY = "gooko.sidebar";
const SIDEBAR_WIDTH_KEY = "gooko.sidebarWidth";
const SIDEBAR_DEFAULT = 268;
const SIDEBAR_MIN = 220;
const SIDEBAR_MAX = 380;
const clampSidebar = (w: number) => Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, Math.round(w)));

function pageKey(p: Page): string {
  if (p.kind === "tasks") return "t";
  return p.kind === "conversation" ? `c:${p.id}:${p.archived ? 1 : 0}:${p.jumpSeq ?? 0}` : `s:${p.section}`;
}

export function App() {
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
    draftStore.setCloudPusher(async (conversation, text, updatedAt, files) => {
      const fileIds = files.map((f) => ({ id: f.id, name: f.name }));
      await client.request("save_draft", { conversation, text, updatedAt, fileIds });
    });
    client.setDraftHandlers(
      (snapshot) => draftStore.applyRemoteSnapshot(snapshot),
      (msg) => draftStore.applyRemoteDraft(msg.conversation, msg.text, msg.updatedAt, msg.files),
    );
    return () => {
      draftStore.setCloudPusher(undefined);
      client.setDraftHandlers(undefined, undefined);
    };
  }, []);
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
          <>
            <ClientActiveReporter client={client} connected={status === "connected"} />
            <SetupGate client={client} connected={status === "connected"} waitForFirstCheck={justPaired} hostStep={hostStep}>
              <Workspace status={status} pendingPairLink={pendingPairLink} />
            </SetupGate>
          </>
        )}
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function Workspace({ status, pendingPairLink }: { status: ConnectionStatus; pendingPairLink?: SafePairLink }) {
  const t = useT();
  const conversations = useClient(client, () => client.conversations);
  const projects = useClient(client, () => client.projects);
  const assistants = useClient(client, () => client.assistants);
  const tasks = useClient(client, () => client.tasks);
  const suggestions = useClient(client, () => client.suggestions);
  const isLocal = useClient(client, () => client.isLocal);
  const showMembers = useClient(client, () => client.selfInfo?.user?.role === "owner");
  const compat = useClient(client, () => serverCompat(client.hostInfo));
  const hasConnection = useClient(client, () => Boolean(client.connection));
  const error = useClient(client, () => client.error);
  const connected = status === "connected";
  const models = useModels(client, connected);
  const [page, setPageState] = useState<Page>({ kind: "conversation", id: "" });
  const [keptConv, setKeptConv] = useState<Extract<Page, { kind: "conversation" }> | null>(null);
  const currentPageRef = useRef<Page>({ kind: "conversation", id: "" });
  const returnPage = useRef<Exclude<Page, { kind: "settings" }>>({ kind: "conversation", id: "" });
  const navHistoryRef = useRef<{ stack: Page[]; index: number }>({ stack: [{ kind: "conversation", id: "" }], index: 0 });
  const previousFocusRef = useRef<HTMLElement | null>(null);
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
      if (next.kind !== "settings") returnPage.current = next;
      const hist = navHistoryRef.current;
      const curr = hist.stack[hist.index];
      commitPage(next);
      if (!curr || pageKey(curr) !== pageKey(next)) {
        const trimmed = hist.stack.slice(0, hist.index + 1);
        trimmed.push(next);
        if (trimmed.length > 40) trimmed.shift();
        navHistoryRef.current = { stack: trimmed, index: trimmed.length - 1 };
      }
    },
    [commitPage],
  );
  const navigateHistory = useCallback(
    (delta: -1 | 1) => {
      const hist = navHistoryRef.current;
      const nextIdx = hist.index + delta;
      if (nextIdx < 0 || nextIdx >= hist.stack.length) return;
      const target = hist.stack[nextIdx]!;
      commitPage(target);
      hist.index = nextIdx;
      if (target.kind !== "settings") returnPage.current = target;
    },
    [commitPage],
  );
  const backFromSettings = useCallback(() => {
    const target = returnPage.current;
    const currentConversations = client.conversations;
    if (
      target.kind === "conversation" &&
      target.id !== homeIdOf(client.conversations) &&
      !target.archived &&
      currentConversations.length > 0 &&
      !currentConversations.some((c) => c.id === target.id)
    ) {
      const fallback: Exclude<Page, { kind: "settings" }> = { kind: "conversation", id: homeIdOf(client.conversations) };
      returnPage.current = fallback;
      commitPage(fallback);
      return;
    }
    commitPage(target);
  }, [commitPage]);
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [assistantModal, setAssistantModal] = useState<{ mode: "create" } | { mode: "edit"; assistant: AssistantInfo } | null>(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<string | null>(null);
  const [kept, setKept] = useState("");
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(SIDEBAR_KEY) === "collapsed");
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    return Number.isFinite(saved) && saved >= SIDEBAR_MIN && saved <= SIDEBAR_MAX ? saved : SIDEBAR_DEFAULT;
  });
  const liveWidthRef = useRef(sidebarWidth);
  const [resizing, setResizing] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => resizeCleanupRef.current?.(), []);
  const [lastProject, setLastProject] = useState<string | undefined>(() => localStorage.getItem(LAST_PROJECT) ?? undefined);
  const selected = page.kind === "conversation" ? page.id : undefined;
  const viewingArchived = page.kind === "conversation" && Boolean(page.archived);
  const current = conversations.find((c) => c.id === selected);

  const onGlobalKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.isComposing || e.keyCode === 229) return;
    const modalOpen = modalIsOpen();
    if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      // A form that took the Esc (cancelling an edit) marks it handled.
      if (page.kind === "settings" && !e.defaultPrevented && !commandOpen && !addProjectOpen && !archiveTarget && !kept && !modalOpen) {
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
      if (commandOpen) {
        setCommandOpen(false);
        previousFocusRef.current?.focus();
      } else {
        previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setCommandOpen(true);
      }
    } else if (key === "n" && !e.shiftKey && !commandOpen && !addProjectOpen && !archiveTarget && !kept && !modalOpen) {
      e.preventDefault();
      setNewTask({});
    } else if (key === "," && !e.shiftKey && !commandOpen && !addProjectOpen && !archiveTarget && !kept && !modalOpen) {
      e.preventDefault();
      if (page.kind === "settings") backFromSettings();
      else setPage({ kind: "settings", section: "general" });
    } else if (key === "b" && !e.shiftKey && !commandOpen && !addProjectOpen && !archiveTarget && !kept && !modalOpen) {
      e.preventDefault();
      setCollapsed((c) => {
        const next = !c;
        localStorage.setItem(SIDEBAR_KEY, next ? "collapsed" : "open");
        return next;
      });
    } else if ((e.key === "[" || e.key === "]") && !e.shiftKey && !commandOpen && !addProjectOpen && !archiveTarget && !kept && !modalOpen) {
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

  // Only the open active conversation is followed live (archived sessions are loaded read-only via history_around).
  const subscribable = Boolean(selected && (viewingArchived ? isRunConversation(selected) : isGookoId(selected) || conversations.length === 0 || current));
  useEffect(() => (selected && subscribable ? client.subscribe(selected) : undefined), [selected, subscribable]);
  // A notification click: open that conversation (also in a window opened for it).
  const pendingSelect = useClient(client, () => client.pendingSelect);
  useEffect(() => {
    if (!pendingSelect) return;
    setPage({ kind: "conversation", id: pendingSelect });
    client.consumeSelect();
  }, [pendingSelect, setPage]);
  // The app menu's Settings… and Check for Updates… (electron/menu.ts); ⌘, itself stays with onGlobalKey above.
  useEffect(() => window.gooko?.onOpenSettings?.((section) => setPage({ kind: "settings", section })), [setPage]);
  // While already paired, an external gooko:// link never silently replaces the server: ask user to disconnect first.
  useEffect(() => {
    if (!pendingPairLink || !hasConnection) return;
    client.consumePairLink();
    toast.info(t("pair.disconnectFirst"));
  }, [pendingPairLink, hasConnection, t]);
  // An archived or unknown session falls back to Gooko's main conversation unless opened explicitly as read-only archived.
  // Before the list arrives there is no page; then it is the person's own Gooko.
  useEffect(() => {
    const home = homeIdOf(client.conversations);
    if (page.kind === "conversation" && !page.id && home) setPage({ kind: "conversation", id: home });
    else if (selected && selected !== home && !viewingArchived && conversations.length && !current) setPage({ kind: "conversation", id: home });
  }, [page, selected, viewingArchived, current, conversations.length, setPage]);
  // A removed project's settings page falls back to the Projects overview section.
  useEffect(() => {
    if (page.kind !== "settings") return;
    const pid = projectSectionId(page.section);
    if (pid && conversations.length > 0 && !projects.some((p) => p.id === pid)) {
      setPage({ kind: "settings", section: "projects" });
    }
  }, [page, projects, conversations.length, setPage]);

  const setSidebar = useCallback((next: boolean) => {
    setCollapsed(next);
    localStorage.setItem(SIDEBAR_KEY, next ? "collapsed" : "open");
  }, []);
  const onCollapseSidebar = useCallback(() => setSidebar(true), [setSidebar]);
  const onExpandSidebar = useCallback(() => setSidebar(false), [setSidebar]);
  const onOpenCommand = useCallback(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setCommandOpen(true);
  }, []);
  const onCloseCommand = useCallback(() => {
    setCommandOpen(false);
    const prev = previousFocusRef.current;
    previousFocusRef.current = null;
    if (prev) {
      requestAnimationFrame(() => {
        if (prev.isConnected && (!document.activeElement || document.activeElement === document.body)) {
          prev.focus();
        }
      });
    }
  }, []);
  const onOpenAddProject = useCallback(() => setAddProjectOpen(true), []);
  const onOpenAddAssistant = useCallback(() => setAssistantModal({ mode: "create" }), []);
  const onOpenEditAssistant = useCallback(
    (id: string) => {
      const found = assistants.find((a) => a.id === id);
      if (found) setAssistantModal({ mode: "edit", assistant: found });
    },
    [assistants],
  );
  const onOpenConversation = useCallback(
    (id: string) => setPage({ kind: "conversation", id, ...(isRunConversation(id) ? { archived: true } : {}) }),
    [setPage],
  );
  const onEditProject = useCallback((id: string) => setPage({ kind: "settings", section: `project:${id}` }), [setPage]);
  const onOpenSettings = useCallback((section: Extract<Page, { kind: "settings" }>["section"]) => setPage({ kind: "settings", section }), [setPage]);
  const onStopConversation = useCallback((id: string) => {
    const conv = client.conversations.find((c) => c.id === id);
    if (conv?.setup === "preparing") {
      void client.request("session_setup_action", { conversation: id, action: "cancel" }).catch((reason) => {
        client.showError(reason instanceof Error ? reason.message : String(reason));
      });
      return;
    }
    void client.command(id, { type: "abort" }).then((result) => {
      if (result.status === "failed" || result.status === "unknown") client.showError(result.error);
    });
  }, []);
  const finish = useTaskFinish(client, setArchiveTarget);
  // "New task": the one dialog a task starts from (⌘N, the sidebar's first row, a project's "+", a message action, ⌘K).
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
  const onRequestArchive = finish.archive;
  const onRevealInFinder = useCallback((path: string) => {
    void client.revealInFinder(path);
  }, []);
  const onResizeStart = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    resizeCleanupRef.current?.();
    const startX = e.clientX;
    const startW = liveWidthRef.current;
    let latest = startW;
    setResizing(true);
    const onMove = (ev: PointerEvent) => {
      latest = clampSidebar(startW + (ev.clientX - startX));
      liveWidthRef.current = latest;
      shellRef.current?.style.setProperty("--side-w", `${latest}px`);
    };
    const finish = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("blur", finish);
      resizeCleanupRef.current = null;
      liveWidthRef.current = latest;
      setResizing(false);
      setSidebarWidth(latest);
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(latest));
    };
    resizeCleanupRef.current = finish;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    window.addEventListener("blur", finish);
  }, []);
  const onResizeReset = useCallback(() => {
    liveWidthRef.current = SIDEBAR_DEFAULT;
    setSidebarWidth(SIDEBAR_DEFAULT);
    localStorage.setItem(SIDEBAR_WIDTH_KEY, String(SIDEBAR_DEFAULT));
  }, []);
  const onResizeStep = useCallback((delta: number) => {
    setSidebarWidth((prev) => {
      const next = clampSidebar(prev + delta);
      liveWidthRef.current = next;
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(next));
      return next;
    });
  }, []);
  const onArchived = useCallback((archivedId: string, note?: string) => {
    draftStore.clear(archivedId, { syncCloud: false });
    if (note) setKept(note);
    const home = homeIdOf(client.conversations);
    if (returnPage.current.kind === "conversation" && returnPage.current.id === archivedId) {
      returnPage.current = { kind: "conversation", id: home };
    }
    setKeptConv((prev) => (prev?.id === archivedId ? null : prev));
    if (currentPageRef.current.kind === "conversation" && currentPageRef.current.id === archivedId) {
      const next: Page = { kind: "conversation", id: home };
      currentPageRef.current = next;
      setPageState(next);
    }
  }, []);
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

  const connTone = status === "revoked" || status === "unauthorized" || status === "fingerprint" ? "danger" : "warning";
  const offlineBadge =
    collapsed && status !== "connected" ? (
      <button type="button" {...stylex.props(shellStyles.noDrag, shellStyles.badgeButton)} onClick={() => onOpenSettings("devices")}>
        <Badge size="sm" tone={connTone} dot>
          {t(connectionStatusKey(status))}
        </Badge>
      </button>
    ) : null;
  const expand = collapsed ? (
    <>
      <Tooltip content={t("nav.expand")} shortcut="⌘B" side="bottom">
        <IconButton icon={IconSidebarSimpleLeftWide} label={t("nav.expand")} title="" xstyle={shellStyles.noDrag} onClick={onExpandSidebar} />
      </Tooltip>
      {offlineBadge}
    </>
  ) : null;
  const errorBanner = error ? (
    <div {...stylex.props(shellStyles.banner)} role="alert">
      <span>{error}</span>
      <Button size="sm" variant="ghost" xstyle={shellStyles.bannerDismiss} onClick={() => client.dismissError()}>
        {t("chat.dismiss")}
      </Button>
    </div>
  ) : null;

  const homeId = homeIdOf(conversations);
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
  const keepConvAlive = Boolean(
    activeConvPage && (page.kind === "conversation" || activeConvPage.archived || activeConvPage.id === homeId || conversations.length === 0 || activeConvInfo),
  );
  const renameSessionObj = renameTarget ? conversations.find((c) => c.id === renameTarget) : undefined;
  const [renameMounted, setRenameMounted] = useState(false);
  if (renameSessionObj && !renameMounted) setRenameMounted(true);

  const shell = (
    <div
      ref={shellRef}
      {...stylex.props(shellStyles.shell, collapsed && shellStyles.shellCollapsed, resizing && shellStyles.shellResizing)}
      data-collapsed={collapsed || undefined}
      data-resizing={resizing || undefined}
      style={{ "--side-w": `${sidebarWidth}px` } as CSSProperties}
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
        compat={compat}
        width={sidebarWidth}
        minWidth={SIDEBAR_MIN}
        maxWidth={SIDEBAR_MAX}
        resizing={resizing}
        collapsed={collapsed}
        tasks={tasks}
        homeId={homeId}
        onTaskDone={finish.done}
        onTaskPark={finish.park}
        onTaskUnpark={finish.unpark}
        onTaskRemove={finish.remove}
        onNewTask={onNewTask}
        onPage={setPage}
        onBackFromSettings={backFromSettings}
        onCollapse={onCollapseSidebar}
        onOpenCommand={onOpenCommand}
        onEditAssistant={onOpenEditAssistant}
        onAddProject={onOpenAddProject}
        onEditProject={onEditProject}
        onStopConversation={onStopConversation}
        onArchiveSession={onRequestArchive}
        onRenameSession={setRenameTarget}
        onRevealInFinder={onRevealInFinder}
        onResizeStart={onResizeStart}
        onResizeReset={onResizeReset}
        onPrefetch={prefetchConversation}
        onResizeStep={onResizeStep}
        guide={guide}
      />
      <ContextMenu aria-label="Gooko" items={buildWorkspaceContextItems}>
        <main {...stylex.props(shellStyles.main, collapsed && shellStyles.mainCollapsed)}>
          {keepConvAlive && activeConvPage && (
            <Activity mode={page.kind === "conversation" ? "visible" : "hidden"}>
              <ConversationPage
                key={activeConvPage.id}
                client={client}
                status={status}
                errorBanner={errorBanner}
                id={activeConvPage.id}
                info={activeConvInfo}
                archived={activeConvPage.archived}
                archivedTitle={activeConvPage.archivedTitle}
                jumpSeq={activeConvPage.jumpSeq}
                jumpNonce={activeConvPage.jumpNonce}
                models={models}
                collapsed={collapsed}
                onExpand={onExpandSidebar}
                onRequestArchive={onRequestArchive}
                onArchived={onArchived}
                onOpenSettings={onOpenSettings}
                onEditAssistant={onOpenEditAssistant}
                onSelectConversation={onOpenConversation}
                onNewTask={openNewTask}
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
                  {expand}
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
                      openTask={page.task}
                      showDone={page.done}
                      onOpenTask={(id) => setPage(id ? { kind: "tasks", task: id } : { kind: "tasks" })}
                      onOpenConversation={onOpenConversation}
                      onCleanUp={onRequestArchive}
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
      {archiveTarget && (
        <Suspense fallback={null}>
          <ArchiveSessionDialog client={client} conversationId={archiveTarget} onClose={() => setArchiveTarget(null)} onArchived={onArchived} />
        </Suspense>
      )}
      <TaskRemoveDialog client={client} onArchived={onArchived} />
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
          <RenameSessionDialog client={client} session={renameSessionObj} onClose={() => setRenameTarget(null)} />
        </Suspense>
      )}
      <Dialog
        open={Boolean(kept)}
        onOpenChange={(open) => !open && setKept("")}
        title={t("tasks.sessionKept")}
        description={kept}
        size="sm"
        closeLabel={t("common.close")}
        footer={<Button onClick={() => setKept("")}>{t("common.close")}</Button>}
      />
      {commandOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            client={client}
            conversations={conversations}
            projects={projects}
            assistants={assistants}
            tasks={tasks}
            onClose={onCloseCommand}
            onPage={setPage}
            onNewTask={openNewTask}
          />
        </Suspense>
      )}
      {assistantModal && (
        <Suspense fallback={null}>
          <AssistantDialog
            key={assistantModal.mode === "edit" ? assistantModal.assistant.id : "new"}
            client={client}
            models={models}
            editing={assistantModal.mode === "edit" ? assistantModal.assistant : null}
            onClose={() => setAssistantModal(null)}
            onSaved={(saved, created) => {
              setAssistantModal(null);
              if (created) setPage({ kind: "conversation", id: saved.conversationId });
            }}
            onDeleted={(deletedConvId) => {
              setAssistantModal(null);
              setKeptConv((prev) => (prev?.id === deletedConvId ? null : prev));
              if (returnPage.current.kind === "conversation" && returnPage.current.id === deletedConvId) {
                returnPage.current = { kind: "conversation", id: homeIdOf(client.conversations) };
              }
              if (page.kind === "conversation" && page.id === deletedConvId) {
                setPage({ kind: "conversation", id: homeIdOf(client.conversations) });
              }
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
