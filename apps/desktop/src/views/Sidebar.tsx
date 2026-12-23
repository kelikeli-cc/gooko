// The sidebar: compact titlebar, recessed search + new-task bar, pinned Linear-style Inbox row,
// restored 32px-avatar Assistants block, and a pure unbroken Projects tree (SidebarTasks.tsx).

import * as stylex from "@stylexjs/stylex";
import {
  memo,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  ViewTransition,
} from "react";
import { Badge } from "@/components/ui/Badge";
import { IconButton } from "@/components/ui/IconButton";
import { ContextMenu, type ContextMenuItem } from "@/components/ui/Menu";
import { Spinner } from "@/components/ui/Spinner";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconFolderAddRight, IconInbox, IconMagnifyingGlass, IconPencil, IconSettingsGear2, IconSidebarSimpleLeftWide, IconStopCircle } from "@/icons/central";
import { rowHoverMarker, searchHoverMarker } from "@/theme/markers.stylex";
import type { TaskCounts, TaskInfo } from "../../../../src/protocol.ts";
import type { AssistantInfo, ConnectionStatus, ConversationInfo, ProjectInfo } from "../client.ts";
import { useGookoIdentity } from "../components/GookoIdentity.tsx";
import { AssistantAvatar, SpecialistAvatar } from "../components/StatusMark.tsx";
import { draftStore, useDraftRevision } from "../drafts.ts";
import { connectionStatusKey, connectionTone, plainPreview } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import type { Page, SettingsSection } from "../navigation.ts";
import { projectSectionId } from "../navigation.ts";
import type { ServerCompat } from "../protocolCompat.ts";
import { ago } from "../time.ts";
import { getRelativeClockTick, subscribeRelativeClock } from "../visibility.ts";
import { ServerCompatBanner } from "./ServerCompatBanner.tsx";
import { UpdateBanner } from "./UpdateBanner.tsx";

export { type Page, projectSectionId, type SettingsSection };

import { styles } from "./Sidebar.styles.ts";
import { SidebarTasks } from "./SidebarTasks.tsx";
import { SettingsSidebarNav } from "./settings/SettingsSidebarNav.tsx";
import { projectMenuItems, type TaskMenuHandlers, taskMenuItems } from "./tasks/sidebarMenus.ts";

const COLLAPSED_KEY = "gooko.collapsedFolders";

function RelativeTime({ at }: { at: number }) {
  useSyncExternalStore(subscribeRelativeClock, getRelativeClockTick);
  return <>{ago(at)}</>;
}

function readStringList(key: string): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown;
    return Array.isArray(parsed) ? Array.from(new Set(parsed.filter((item): item is string => typeof item === "string"))) : [];
  } catch {
    return [];
  }
}

function writeStringList(key: string, items: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(items));
  } catch {
    // Ignore storage quota or private-mode failures.
  }
}

export interface SidebarProps {
  page: Page;
  conversations: readonly ConversationInfo[];
  projects: readonly ProjectInfo[];
  assistants: readonly AssistantInfo[];
  status: ConnectionStatus;
  isLocal: boolean;
  /** Settings shows the members page (the owner, on a server that takes members). */
  showMembers?: boolean;
  /** Whether the server speaks this app's protocol version (src/protocolCompat.ts). */
  compat: ServerCompat;
  width: number;
  minWidth: number;
  maxWidth: number;
  resizing: boolean;
  collapsed?: boolean;
  /** The person's tasks: what the list shows. */
  tasks: readonly TaskInfo[];
  taskCounts: TaskCounts;
  homeId: string;
  onTaskDone: (task: TaskInfo) => Promise<unknown>;
  onTaskPark: (task: TaskInfo, until: number, note?: string) => void;
  onTaskUnpark: (task: TaskInfo) => void;
  /** Opens "New task", with a project named when it is asked for from one. */
  onNewTask: (project?: string) => void;
  onPage: (page: Page) => void;
  onBackFromSettings: () => void;
  onCollapse: () => void;
  onOpenCommand: () => void;
  onEditAssistant: (id: string) => void;
  onAddProject: () => void;
  onEditProject: (id: string) => void;
  onStopConversation: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onRevealInFinder?: (path: string) => void;
  onResizeStart: (e: ReactPointerEvent<HTMLElement>) => void;
  onResizeReset: () => void;
  onResizeStep: (delta: number) => void;
  /** The pointer (or focus) rests on a conversation: load it ahead of the click. */
  onPrefetch?: (id: string) => void;
  /** The getting-started guide, at the foot above Settings. */
  guide?: ReactNode;
}

export const Sidebar = memo(function Sidebar({
  page,
  conversations,
  projects,
  assistants,
  status,
  isLocal,
  showMembers,
  compat,
  width,
  minWidth,
  maxWidth,
  resizing,
  collapsed: sidebarCollapsed = false,
  tasks,
  taskCounts,
  homeId,
  onTaskDone,
  onTaskPark,
  onTaskUnpark,
  onNewTask,
  onPage,
  onBackFromSettings,
  onCollapse,
  onOpenCommand,
  onEditAssistant,
  onAddProject,
  onEditProject,
  onStopConversation,
  onRename,
  onRevealInFinder,
  onResizeStart,
  onResizeReset,
  onResizeStep,
  guide,
  onPrefetch,
}: SidebarProps) {
  // Resting on a conversation for a moment loads it (passing over the list doesn't), so it opens with its messages.
  const prefetchRef = useRef<{ id?: string; timer?: ReturnType<typeof setTimeout> }>({});
  const prefetchFrom = useCallback(
    (target: EventTarget | null) => {
      const id = target instanceof Element ? target.closest<HTMLElement>("[data-conversation-id]")?.dataset.conversationId : undefined;
      const pending = prefetchRef.current;
      if (id === pending.id) return;
      clearTimeout(pending.timer);
      prefetchRef.current = { id, timer: id && onPrefetch ? setTimeout(() => onPrefetch(id), 80) : undefined };
    },
    [onPrefetch],
  );
  const t = useT();
  const selected = page.kind === "conversation" ? page.id : undefined;
  useDraftRevision(selected);
  const [collapsed, setCollapsed] = useState<string[]>(() => readStringList(COLLAPSED_KEY));

  const toggle = useCallback((id: string) => {
    setCollapsed((prev) => {
      const next = prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id];
      writeStringList(COLLAPSED_KEY, next);
      return next;
    });
  }, []);

  const main = conversations.find((c) => c.kind === "main");
  const own = useGookoIdentity();
  const mainPreview = main?.preview ? plainPreview(main.preview) : undefined;
  const specialistRows = useMemo(() => {
    const byId = new Map(conversations.filter((c) => c.kind === "assistant").map((c) => [c.id, c]));
    return assistants
      .map((a) => ({ assistant: a, conv: byId.get(a.conversationId) }))
      .filter((item): item is { assistant: AssistantInfo; conv: ConversationInfo } => Boolean(item.conv));
  }, [assistants, conversations]);

  const [finishing, setFinishing] = useState<readonly string[]>([]);
  const finishingRef = useRef<readonly string[]>([]);
  const finishTask = useCallback(
    (task: TaskInfo) => {
      if (finishingRef.current.includes(task.id)) return;
      finishingRef.current = [...finishingRef.current, task.id];
      setFinishing(finishingRef.current);
      void onTaskDone(task).finally(() => {
        finishingRef.current = finishingRef.current.filter((id) => id !== task.id);
        setFinishing(finishingRef.current);
      });
    },
    [onTaskDone],
  );
  const taskMenu = useMemo<TaskMenuHandlers>(
    () => ({
      isLocal,
      onDone: finishTask,
      onPark: onTaskPark,
      onUnpark: onTaskUnpark,
      onRename,
      onStop: onStopConversation,
      onRevealInFinder,
    }),
    [isLocal, finishTask, onTaskPark, onTaskUnpark, onRename, onStopConversation, onRevealInFinder],
  );
  const isSettings = page.kind === "settings";
  useEffect(() => {
    if (isSettings) prefetchFrom(null);
  }, [isSettings, prefetchFrom]);
  useEffect(() => () => prefetchFrom(null), [prefetchFrom]);

  const [listScrolled, setListScrolled] = useState(false);

  const buildContextItems = useCallback(
    (target: HTMLElement): ContextMenuItem[] => {
      if (target.closest<HTMLElement>("[data-main-assistant]") && main) {
        return [
          ...(main.running ? [{ label: t("nav.stop"), icon: IconStopCircle, onSelect: () => onStopConversation(main.id) }] : []),
          { label: t("assistants.settings"), icon: IconSettingsGear2, onSelect: () => onPage({ kind: "settings", section: "assistants" }) },
        ];
      }
      const assistantId = target.closest<HTMLElement>("[data-assistant-id]")?.dataset.assistantId;
      if (assistantId) {
        const a = assistants.find((item) => item.id === assistantId);
        const conv = a ? conversations.find((c) => c.id === a.conversationId) : undefined;
        if (!a || !conv) return [];
        return [
          ...(conv.running ? [{ label: t("nav.stop"), icon: IconStopCircle, onSelect: () => onStopConversation(conv.id) }] : []),
          { label: t("assistants.edit"), icon: IconSettingsGear2, onSelect: () => onEditAssistant(a.id) },
        ];
      }
      const taskId = target.closest<HTMLElement>("[data-task-id]")?.dataset.taskId;
      const task = taskId ? tasks.find((item) => item.id === taskId) : undefined;
      if (task) {
        const session = conversations.find((c) => c.id === task.id);
        return taskMenuItems(t, task, session, taskMenu);
      }
      const projectId = target.closest<HTMLElement>("[data-project-id]")?.dataset.projectId;
      if (projectId) {
        const p = projects.find((item) => item.id === projectId);
        if (!p) return [];
        return projectMenuItems(t, p, { isLocal, onEditProject, onRevealInFinder, onNewTask });
      }
      return [
        { label: t("tasks.new"), icon: IconPencil, shortcut: "⌘N", onSelect: () => onNewTask() },
        { label: t("nav.addProject"), icon: IconFolderAddRight, onSelect: onAddProject },
      ];
    },
    [
      main,
      assistants,
      conversations,
      projects,
      tasks,
      taskMenu,
      isLocal,
      onRevealInFinder,
      onPage,
      onStopConversation,
      onEditProject,
      onAddProject,
      onEditAssistant,
      onNewTask,
      t,
    ],
  );

  // "For you": what waits on the person in the color of its dots, new replies in grey.
  const onInbox = page.kind === "tasks";
  const inboxCounts = [
    taskCounts.waiting > 0 && t("nav.inboxWaiting", { count: taskCounts.waiting }),
    taskCounts.news > 0 && t("nav.inboxNews", { count: taskCounts.news }),
  ]
    .filter(Boolean)
    .join(" · ");

  const connectionLabel = t(connectionStatusKey(status));
  const connBadge =
    status === "connected" ? null : (
      <Badge
        size="sm"
        tone={connectionTone(status)}
        icon={status === "connecting" ? <Spinner size={11} /> : undefined}
        dot={status !== "connecting"}
        live={status === "offline"}
      >
        {connectionLabel}
      </Badge>
    );

  return (
    <aside
      {...stylex.props(styles.side, sidebarCollapsed && styles.sideCollapsed)}
      inert={sidebarCollapsed || undefined}
      aria-hidden={sidebarCollapsed || undefined}
    >
      <div data-drag-region="" {...stylex.props(styles.head)}>
        {!isSettings && (
          <Tooltip content={t("nav.search")} shortcut="⌘K" side="bottom">
            <IconButton icon={IconMagnifyingGlass} label={t("nav.search")} title="" xstyle={styles.noDrag} onClick={onOpenCommand} />
          </Tooltip>
        )}
        <Tooltip content={t("nav.collapse")} shortcut="⌘B" side="bottom">
          <IconButton icon={IconSidebarSimpleLeftWide} label={t("nav.collapse")} title="" xstyle={styles.noDrag} onClick={onCollapse} />
        </Tooltip>
      </div>
      {!isSettings && (
        <div {...stylex.props(styles.inboxWrap)}>
          <Tooltip content={inboxCounts} side="right" disabled={!inboxCounts}>
            <button
              type="button"
              data-shot="nav-inbox"
              {...stylex.props(styles.navItem, onInbox && styles.navItemCurrent)}
              aria-current={onInbox ? "page" : undefined}
              aria-description={inboxCounts || undefined}
              onClick={() => onPage({ kind: "tasks" })}
            >
              <span {...stylex.props(styles.leadSlot)} aria-hidden="true">
                <Icon icon={IconInbox} size={16} className={stylex.props(styles.navItemIcon, onInbox && styles.navItemIconCurrent).className} />
              </span>
              <span {...stylex.props(styles.navTitle)}>{t("nav.inbox")}</span>
              {taskCounts.waiting > 0 && (
                <span aria-hidden="true" {...stylex.props(styles.inboxCount, styles.inboxCountWaiting)}>
                  {taskCounts.waiting}
                </span>
              )}
              {taskCounts.news > 0 && (
                <span aria-hidden="true" {...stylex.props(styles.inboxCount)}>
                  {taskCounts.news}
                </span>
              )}
            </button>
          </Tooltip>
          <button type="button" data-shot="nav-new" {...stylex.props(styles.navItem, searchHoverMarker)} onClick={() => onNewTask()}>
            <span {...stylex.props(styles.leadSlot)} aria-hidden="true">
              <Icon icon={IconPencil} size={15} className={stylex.props(styles.navItemIcon).className} />
            </span>
            <span {...stylex.props(styles.navTitle)}>{t("tasks.new")}</span>
            <span {...stylex.props(styles.rowShortcut)} aria-hidden="true">
              ⌘N
            </span>
          </button>
        </div>
      )}
      {isSettings ? (
        <ViewTransition
          key="settings"
          default="none"
          enter={{ "settings-enter": "vt-fade", default: "none" }}
          exit={{ "settings-exit": "vt-fade", default: "none" }}
        >
          <SettingsSidebarNav section={page.section} onBack={onBackFromSettings} onPage={onPage} showMembers={showMembers} devicesBadge={connBadge} />
        </ViewTransition>
      ) : (
        <ViewTransition
          key="main"
          default="none"
          enter={{ "settings-exit": "vt-fade", default: "none" }}
          exit={{ "settings-enter": "vt-fade", default: "none" }}
        >
          <ContextMenu aria-label="Gooko" items={buildContextItems}>
            <nav
              key="main"
              {...stylex.props(styles.mainPane)}
              aria-label="Gooko"
              onPointerOver={(e) => prefetchFrom(e.target)}
              onPointerLeave={() => prefetchFrom(null)}
              onFocus={(e) => prefetchFrom(e.target)}
              onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && prefetchFrom(null)}
            >
              <div {...stylex.props(styles.listScroll, listScrolled && styles.listScrolled)} onScroll={(e) => setListScrolled(e.currentTarget.scrollTop > 0)}>
                {(main || specialistRows.length > 0) && (
                  <section aria-label={t("nav.assistant")} {...stylex.props(styles.assistantsBlock)}>
                    <div {...stylex.props(styles.label, styles.labelAssistants)}>{t("nav.assistant")}</div>
                    {main && (
                      <button
                        type="button"
                        {...stylex.props(styles.navItem, styles.navAssistant, selected === main.id && styles.navAssistantCurrent, rowHoverMarker)}
                        data-main-assistant=""
                        data-conversation-id={main.id}
                        data-unread={main.unread || undefined}
                        aria-description={main.unread ? t("nav.unread") : undefined}
                        aria-current={selected === main.id ? "page" : undefined}
                        onClick={() => onPage({ kind: "conversation", id: main.id })}
                      >
                        <AssistantAvatar unread={main.unread} />
                        <span {...stylex.props(styles.navLines)}>
                          <span {...stylex.props(styles.navTop)}>
                            <span {...stylex.props(styles.navTitle, styles.navAssistantTitle, main.unread && styles.navAssistantTitleUnread)}>
                              {main.title || own.name}
                            </span>
                            {main.running ? (
                              <span {...stylex.props(styles.navMeta, styles.navMetaSpin)}>
                                <Spinner size={12} />
                              </span>
                            ) : (
                              <span {...stylex.props(styles.navMeta, styles.navAssistantTime)}>
                                <RelativeTime at={main.updatedAt} />
                              </span>
                            )}
                          </span>
                          {(() => {
                            const mainDraft = selected !== main.id ? draftStore.draftPreview(main.id) : undefined;
                            if (mainDraft) {
                              return (
                                <span {...stylex.props(styles.navSub)} title={`[${t("nav.draft")}] ${mainDraft}`}>
                                  <span {...stylex.props(styles.navDraftTag)}>[{t("nav.draft")}]</span>
                                  {mainDraft}
                                </span>
                              );
                            }
                            return mainPreview ? (
                              <span {...stylex.props(styles.navSub)} title={mainPreview}>
                                {mainPreview}
                              </span>
                            ) : null;
                          })()}
                        </span>
                      </button>
                    )}
                    {specialistRows.map(({ assistant, conv }) => {
                      const subText = conv.preview ? plainPreview(conv.preview) : assistant.description;
                      const isSelected = selected === conv.id;
                      const draftText = !isSelected ? draftStore.draftPreview(conv.id) : undefined;
                      return (
                        <button
                          key={conv.id}
                          type="button"
                          {...stylex.props(styles.navItem, styles.navAssistant, isSelected && styles.navAssistantCurrent, rowHoverMarker)}
                          data-assistant-id={assistant.id}
                          data-conversation-id={conv.id}
                          data-unread={conv.unread || undefined}
                          aria-description={conv.unread ? t("nav.unread") : undefined}
                          aria-current={isSelected ? "page" : undefined}
                          onClick={() => onPage({ kind: "conversation", id: conv.id })}
                        >
                          <SpecialistAvatar id={assistant.id} name={assistant.name} avatar={assistant.avatar} unread={conv.unread} />
                          <span {...stylex.props(styles.navLines)}>
                            <span {...stylex.props(styles.navTop)}>
                              <span
                                {...stylex.props(styles.navTitle, styles.navAssistantTitle, conv.unread && styles.navAssistantTitleUnread)}
                                title={assistant.name}
                              >
                                {assistant.name}
                              </span>
                              {conv.running ? (
                                <span {...stylex.props(styles.navMeta, styles.navMetaSpin)}>
                                  <Spinner size={12} />
                                </span>
                              ) : (
                                <span {...stylex.props(styles.navMeta, styles.navAssistantTime)}>
                                  <RelativeTime at={conv.updatedAt} />
                                </span>
                              )}
                            </span>
                            {draftText ? (
                              <span {...stylex.props(styles.navSub)} title={`[${t("nav.draft")}] ${draftText}`}>
                                <span {...stylex.props(styles.navDraftTag)}>[{t("nav.draft")}]</span>
                                {draftText}
                              </span>
                            ) : subText ? (
                              <span {...stylex.props(styles.navSub)} title={subText}>
                                {subText}
                              </span>
                            ) : null}
                          </span>
                        </button>
                      );
                    })}
                  </section>
                )}

                <SidebarTasks
                  page={page}
                  tasks={tasks}
                  conversations={conversations}
                  projects={projects}
                  assistants={assistants}
                  homeId={homeId}
                  menu={taskMenu}
                  onPage={onPage}
                  folded={collapsed}
                  onFold={toggle}
                  finishing={finishing}
                  onNewTask={onNewTask}
                  onAddProject={onAddProject}
                  onEditProject={onEditProject}
                />
              </div>
            </nav>
          </ContextMenu>
        </ViewTransition>
      )}
      {!isSettings && (
        <div {...stylex.props(styles.foot)}>
          <ServerCompatBanner compat={compat} owner={showMembers === true} />
          <UpdateBanner onOpenNotes={() => onPage({ kind: "settings", section: "about" })} />
          {guide}
          <div {...stylex.props(styles.footRow)}>
            <button
              type="button"
              data-shot="nav-settings"
              {...stylex.props(styles.navItem, styles.footSettings)}
              onClick={() => onPage({ kind: "settings", section: "general" })}
            >
              <span {...stylex.props(styles.leadSlot)} aria-hidden="true">
                <Icon icon={IconSettingsGear2} size={15} className={stylex.props(styles.navItemIcon).className} />
              </span>
              <span {...stylex.props(styles.navTitle)}>{t("nav.settings")}</span>
            </button>
            {connBadge && (
              <Tooltip content={connectionLabel} side="top">
                <button type="button" {...stylex.props(styles.footStatus)} onClick={() => onPage({ kind: "settings", section: "devices" })}>
                  {connBadge}
                </button>
              </Tooltip>
            )}
          </div>
        </div>
      )}
      <hr
        {...stylex.props(styles.resize, resizing && styles.resizeActive)}
        aria-orientation="vertical"
        aria-label={t("nav.resize")}
        aria-valuemin={minWidth}
        aria-valuemax={maxWidth}
        aria-valuenow={Math.round(width)}
        tabIndex={0}
        data-active={resizing || undefined}
        onPointerDown={onResizeStart}
        onDoubleClick={onResizeReset}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") {
            e.preventDefault();
            onResizeStep(e.shiftKey ? -24 : -12);
          } else if (e.key === "ArrowRight") {
            e.preventDefault();
            onResizeStep(e.shiftKey ? 24 : 12);
          } else if (e.key === "Home") {
            e.preventDefault();
            onResizeStep(minWidth - width);
          } else if (e.key === "End") {
            e.preventDefault();
            onResizeStep(maxWidth - width);
          }
        }}
      />
    </aside>
  );
});
