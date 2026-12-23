// The sidebar is a map: every project holds its open tasks, each in
// its place by zone (waits on you, new reply, running, quiet); only its mark changes with where it stands.
// What is set aside is collected in one folded row at the end of its folder; what is done is a page away.
import * as stylex from "@stylexjs/stylex";
import { type KeyboardEvent, useRef, useState } from "react";
import { IconButton } from "@/components/ui/IconButton";
import { DropdownMenu, type MenuItem } from "@/components/ui/Menu";
import { Spinner } from "@/components/ui/Spinner";
import { Tooltip } from "@/components/ui/Tooltip";
import {
  IconCheckCircle2,
  IconCheckmark1,
  IconChevronDownMedium,
  IconChevronRightMedium,
  IconClock,
  IconDotGrid1x3Horizontal,
  IconEyeOpen,
  IconFolder1,
  IconFolderAddRight,
  IconFolderOpen,
  IconPlusLarge,
} from "@/icons/central";
import { folderHoverMarker, projectsSectionMarker, sessionRowMarker } from "@/theme/markers.stylex";
import { colors } from "@/theme/tokens.stylex";
import type { TaskInfo } from "../../../../src/protocol.ts";
import type { AssistantInfo, ConversationInfo, ProjectInfo } from "../client.ts";
import { modalIsOpen } from "../components/focusTrap.ts";
import { PrMark } from "../components/PrMark.tsx";
import { draftStore } from "../drafts.ts";
import { prStateKey, prTone } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import type { Page } from "../navigation.ts";
import { styles } from "./Sidebar.styles.ts";
import { ParkMenu } from "./tasks/ParkMenu.tsx";
import { projectMenuItems, type TaskMenuHandlers, taskMenuItems } from "./tasks/sidebarMenus.ts";
import { folderMark, markOf, tasksByProject } from "./tasks/sidebarTasks.ts";
import { TaskMark } from "./tasks/TaskRow.tsx";
import { sessionBusy } from "./tasks/taskFinish.ts";
import { canPark } from "./tasks/taskList.ts";
import { useTaskListName, useTaskText } from "./tasks/taskText.ts";

/** Tasks a project folder shows before "N more". */
const TASKS_SHOWN = 5;

/** Keeps "N more", "Set aside" and empty projects' expansions across Settings round-trips. */
const unfolded = {
  showAllIn: [] as readonly string[],
  parkedIn: [] as readonly string[],
  emptyIn: [] as readonly string[],
};

export interface SidebarTasksProps {
  page: Page;
  tasks: readonly TaskInfo[];
  conversations: readonly ConversationInfo[];
  projects: readonly ProjectInfo[];
  assistants: readonly AssistantInfo[];
  homeId: string;
  menu: TaskMenuHandlers;
  folded: readonly string[];
  onFold: (id: string) => void;
  finishing: readonly string[];
  onNewTask: (project: string) => void;
  onAddProject: () => void;
  onEditProject: (id: string) => void;
}

export function SidebarTasks({
  page,
  tasks,
  conversations,
  projects,
  assistants,
  homeId,
  menu,
  folded,
  onFold,
  finishing,
  onNewTask,
  onAddProject,
  onEditProject,
}: SidebarTasksProps) {
  const { isLocal, onPage, onRevealInFinder } = menu;
  const t = useT();
  const listName = useTaskListName(assistants, homeId);
  const { rowLine, label } = useTaskText(listName);
  const treeRef = useRef<HTMLElement>(null);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [showAllIn, setShowAllState] = useState<readonly string[]>(unfolded.showAllIn);
  const [parkedIn, setParkedState] = useState<readonly string[]>(unfolded.parkedIn);
  // Projects without tasks start folded, so they are kept the other way round from `folded`.
  const [emptyIn, setEmptyState] = useState<readonly string[]>(unfolded.emptyIn);

  const setShowAllIn = (next: (prev: readonly string[]) => readonly string[]) =>
    setShowAllState((prev) => {
      unfolded.showAllIn = next(prev);
      return unfolded.showAllIn;
    });
  const toggleParked = (id: string) =>
    setParkedState((prev) => {
      unfolded.parkedIn = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      return unfolded.parkedIn;
    });

  const toggleEmpty = (id: string) =>
    setEmptyState((prev) => {
      unfolded.emptyIn = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      return unfolded.emptyIn;
    });

  const finish = menu.onDone;

  const rowMenu = (id: string, name: string, items: MenuItem[]) => (
    <DropdownMenu
      aria-label={t("nav.rowMenu", { name })}
      align="end"
      onOpenChange={(isOpen) => setOpenMenu((prev) => (isOpen ? id : prev === id ? null : prev))}
      items={items}
      trigger={({ triggerProps }) => (
        <Tooltip content={t("session.more")} side="top">
          <IconButton icon={IconDotGrid1x3Horizontal} size="sm" label={t("nav.rowMenu", { name })} title="" {...triggerProps} />
        </Tooltip>
      )}
    />
  );

  const selected = page.kind === "conversation" ? page.id : undefined;
  const openCard = page.kind === "tasks" ? page.task : undefined;
  const onDonePage = page.kind === "tasks" && Boolean(page.done) && !page.task;
  const sessionOf = new Map(conversations.filter((c) => c.kind === "session").map((c) => [c.id, c]));
  const projectById = new Map(projects.map((p) => [p.id, p]));
  const folders = tasksByProject(
    tasks,
    projects.map((p) => p.id),
  );

  const isCurrent = (task: TaskInfo) => (task.sessionId && sessionOf.has(task.sessionId) ? selected === task.sessionId : openCard === task.id);

  /** Progressive arrow-key navigation across project headers, task rows, and "N more" buttons. */
  const onTreeKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (modalIsOpen() || document.querySelector("[data-menu]:not([data-ending-style])")) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>("[data-tree-item]") : null;
    if (!target || !treeRef.current) return;
    const items = Array.from(treeRef.current.querySelectorAll<HTMLElement>("[data-tree-item]"));
    const index = items.indexOf(target);
    if (index < 0) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      items[Math.min(index + 1, items.length - 1)]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      items[Math.max(index - 1, 0)]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      items[items.length - 1]?.focus();
    } else if (e.key === "ArrowRight") {
      const groupId = target.dataset.treeGroup;
      if (!groupId) return;
      e.preventDefault();
      if (target.getAttribute("aria-expanded") === "false") {
        target.click();
      } else {
        treeRef.current.querySelector<HTMLElement>(`[data-tree-parent="${CSS.escape(groupId)}"]`)?.focus();
      }
    } else if (e.key === "ArrowLeft") {
      const groupId = target.dataset.treeGroup;
      if (groupId && target.getAttribute("aria-expanded") === "true") {
        e.preventDefault();
        target.click();
        return;
      }
      const parentId = target.dataset.treeParent;
      if (parentId) {
        e.preventDefault();
        treeRef.current.querySelector<HTMLElement>(`[data-tree-group="${CSS.escape(parentId)}"]`)?.focus();
      }
    }
  };

  const taskRow = (task: TaskInfo, parentId: string, interactive: boolean) => {
    const session = task.sessionId ? sessionOf.get(task.sessionId) : undefined;
    const current = isCurrent(task);
    const says = rowLine(task);
    const pr =
      !session || session.setup === "preparing" || session.setup === "failed" || !session.pr || prTone(session.pr) !== "failed" ? undefined : session.pr;
    const hasDraft = Boolean(session && !current && draftStore.hasDraft(session.id));
    const menuOpen = openMenu === task.id;
    const tipText = task.title.length > 22 ? (says ? `${task.title} · ${says}` : task.title) : says;
    const holdMenu = (isOpen: boolean) => setOpenMenu((prev) => (isOpen ? task.id : prev === task.id ? null : prev));

    const meta = hasDraft ? (
      <span {...stylex.props(styles.navMeta, styles.sessionMeta, styles.navDraftMeta, menuOpen && styles.sessionMetaHidden)}>{t("nav.draft")}</span>
    ) : pr ? (
      <span
        {...stylex.props(styles.navMeta, styles.sessionMeta, menuOpen && styles.sessionMetaHidden)}
        title={`PR #${pr.number} · ${t(prStateKey(prTone(pr)))}`}
      >
        <PrMark number={pr.number} tone={prTone(pr)} quiet iconOnly />
      </span>
    ) : null;

    return (
      <div
        key={task.id}
        {...stylex.props(styles.sessionRow, current && styles.sessionRowCurrent, menuOpen && !current && styles.sessionRowMenuOpen, sessionRowMarker)}
        data-task-id={task.id}
        data-unread={session?.unread || undefined}
        data-current={current || undefined}
      >
        <Tooltip content={tipText} side="right" delay={650} disabled={!interactive || menuOpen || !tipText}>
          <button
            type="button"
            data-shot="nav-task"
            data-tree-item={interactive ? "" : undefined}
            data-tree-parent={interactive ? parentId : undefined}
            data-conversation-id={session?.id}
            {...stylex.props(styles.navItem, styles.navSession)}
            aria-current={current ? "page" : undefined}
            onClick={() => onPage(session ? { kind: "conversation", id: session.id } : { kind: "tasks", task: task.id })}
          >
            <span {...stylex.props(local.mark)} role="img" aria-label={label(task)}>
              <TaskMark mark={markOf(task)} />
            </span>
            <span {...stylex.props(styles.navTitle, task.attention === "news" && styles.sessionTitleUnread)}>{task.title}</span>
            {meta}
          </button>
        </Tooltip>
        <span {...stylex.props(styles.sessionActions, current && styles.sessionActionsCurrent, menuOpen && local.actionsOpen)}>
          {finishing.includes(task.id) ? (
            <span {...stylex.props(local.spin)} role="status" aria-label={t("tasks.markDone")}>
              <Spinner size={12} />
            </span>
          ) : (
            <Tooltip content={sessionBusy(session) ? t("tasks.stopFirst") : t("tasks.markDone")} side="top">
              <span {...stylex.props(local.tipWrap)}>
                <IconButton icon={IconCheckmark1} size="sm" label={t("tasks.markDone")} title="" disabled={sessionBusy(session)} onClick={() => finish(task)} />
              </span>
            </Tooltip>
          )}
          {task.attention === "parked" ? (
            <Tooltip content={t("tasks.unpark")} side="top">
              <IconButton icon={IconEyeOpen} size="sm" label={t("tasks.unpark")} title="" onClick={() => menu.onUnpark(task)} />
            </Tooltip>
          ) : (
            canPark(task) && (
              <ParkMenu
                title={task.title}
                onPark={(until, note) => menu.onPark(task, until, note)}
                onOpenChange={holdMenu}
                trigger={({ triggerProps }) => (
                  <Tooltip content={t("tasks.park.action")} side="top">
                    <IconButton icon={IconClock} size="sm" label={t("tasks.park.action")} title="" {...triggerProps} />
                  </Tooltip>
                )}
              />
            )
          )}
          {rowMenu(task.id, task.title, taskMenuItems(t, task, session, menu))}
        </span>
      </div>
    );
  };

  const folder = (id: string, title: string, rows: readonly TaskInfo[], parked: readonly TaskInfo[], project: ProjectInfo | undefined) => {
    const count = rows.length + parked.length;
    const has = count > 0;
    const open = has ? !folded.includes(id) : emptyIn.includes(id);
    const menuOpen = openMenu === id;
    const mark = open ? "none" : folderMark(rows);
    const holdsCurrent = !open && [...rows, ...parked].some(isCurrent);
    const all = showAllIn.includes(id) || rows.length <= TASKS_SHOWN + 1;
    const shown = all ? rows : rows.filter((task, i) => i < TASKS_SHOWN || isCurrent(task));
    const parkedId = `${id}:parked`;
    // Set aside and folded: one that is open still shows, under the row.
    const parkedOpen = parkedIn.includes(id);
    const parkedShown = parkedOpen ? parked : parked.filter(isCurrent);

    return (
      <section key={id} aria-label={title}>
        <div
          {...stylex.props(
            stylex.defaultMarker(),
            styles.folderRow,
            menuOpen && styles.folderRowMenuOpen,
            holdsCurrent && styles.folderRowActiveCollapsed,
            project && folderHoverMarker,
          )}
          data-project-id={project?.id}
          data-empty={!has || undefined}
          data-menu-open={menuOpen || undefined}
        >
          <button
            type="button"
            data-tree-item=""
            data-tree-group={id}
            {...stylex.props(styles.folderToggle)}
            aria-expanded={open}
            onClick={() => (has ? onFold(id) : toggleEmpty(id))}
          >
            <span {...stylex.props(styles.folderLead)} aria-hidden="true">
              <Icon icon={open ? IconFolderOpen : IconFolder1} size={16} className={stylex.props(styles.folderIcon).className} />
            </span>
            <span {...stylex.props(styles.folderTitle)} title={title}>
              {title}
            </span>
          </button>
          {/* An open folder shows its tasks; a folded one their count and the most urgent mark among them. */}
          {!open && has && (
            <span {...stylex.props(styles.folderMeta, menuOpen && styles.folderMetaHidden)} aria-hidden="true">
              <TaskMark mark={mark} />
              <span {...stylex.props(styles.folderCount)}>{count}</span>
            </span>
          )}
          {project && (
            <span {...stylex.props(styles.folderActions, holdsCurrent && styles.folderActionsCurrent, menuOpen && styles.folderActionsOpen)}>
              <Tooltip content={t("tasks.new")} side="top">
                <IconButton icon={IconPlusLarge} size="sm" label={t("tasks.new")} title="" onClick={() => onNewTask(project.id)} />
              </Tooltip>
              <DropdownMenu
                aria-label={t("nav.projectMenu", { project: title })}
                align="end"
                onOpenChange={(isOpen) => setOpenMenu((prev) => (isOpen ? id : prev === id ? null : prev))}
                items={projectMenuItems(t, project, { isLocal, onEditProject, onRevealInFinder })}
                trigger={({ triggerProps }) => (
                  <Tooltip content={t("nav.projectMenu", { project: title })} side="top">
                    <IconButton icon={IconDotGrid1x3Horizontal} size="sm" label={t("nav.projectMenu", { project: title })} title="" {...triggerProps} />
                  </Tooltip>
                )}
              />
            </span>
          )}
        </div>
        <div {...stylex.props(styles.folderFold, open && styles.folderFoldOpen)} inert={!open || undefined} aria-hidden={!open || undefined}>
          <div {...stylex.props(styles.folderFoldInner)}>
            <div {...stylex.props(styles.folderSessions)}>
              {!has && <div {...stylex.props(local.emptyRow)}>{t("nav.empty")}</div>}
              {shown.map((task) => taskRow(task, id, open))}
              {rows.length > TASKS_SHOWN + 1 && (
                <button
                  type="button"
                  data-tree-item={open ? "" : undefined}
                  data-tree-parent={open ? id : undefined}
                  {...stylex.props(styles.moreRow)}
                  onClick={() => setShowAllIn((prev) => (all ? prev.filter((x) => x !== id) : [...prev, id]))}
                >
                  {all ? t("nav.showLess") : t("nav.showMoreCount", { count: rows.length - shown.length })}
                </button>
              )}
              {parked.length > 0 && (
                <button
                  type="button"
                  data-tree-item={open ? "" : undefined}
                  data-tree-parent={open ? id : undefined}
                  data-tree-group={parkedId}
                  aria-expanded={parkedOpen}
                  {...stylex.props(styles.moreRow, local.parkedRow)}
                  onClick={() => toggleParked(id)}
                >
                  <span {...stylex.props(local.parkedLabel)}>{t("nav.parked", { count: parked.length })}</span>
                  <Icon icon={parkedOpen ? IconChevronDownMedium : IconChevronRightMedium} size={11} className={stylex.props(local.chevron).className} />
                </button>
              )}
              {parkedShown.map((task) => taskRow(task, parkedId, open))}
            </div>
          </div>
        </div>
      </section>
    );
  };

  return (
    <section ref={treeRef} aria-label={t("nav.projects")} {...stylex.props(local.tree)} onKeyDown={onTreeKeyDown}>
      <div {...stylex.props(projectsSectionMarker, styles.label, styles.labelProjects)}>
        <span {...stylex.props(local.heading)}>{t("nav.projects")}</span>
        <span {...stylex.props(local.headActions)}>
          <Tooltip content={t("nav.addProjectMenu")} side="top">
            <IconButton icon={IconFolderAddRight} size="sm" label={t("nav.addProjectMenu")} title="" onClick={onAddProject} />
          </Tooltip>
        </span>
      </div>
      {folders.length > 0 ? (
        folders.map((group) =>
          group.kind === "project"
            ? folder(group.id, projectById.get(group.id)?.title ?? group.id, group.tasks, group.parked, projectById.get(group.id))
            : folder(group.id, t("nav.noProject"), group.tasks, group.parked, undefined),
        )
      ) : projects.length === 0 ? (
        // Nothing here yet: the way to add a first project is in sight, not only on hover.
        <button type="button" data-tree-item="" {...stylex.props(styles.navItem, local.addFirst)} onClick={onAddProject}>
          <span {...stylex.props(styles.folderLead)} aria-hidden="true">
            <Icon icon={IconFolderAddRight} size={16} className={stylex.props(styles.folderIcon).className} />
          </span>
          <span {...stylex.props(styles.navTitle)}>{t("nav.addProjectMenu")}</span>
        </button>
      ) : (
        <div {...stylex.props(styles.folderEmpty)}>{t("nav.empty")}</div>
      )}
      <button
        type="button"
        data-tree-item=""
        data-shot="nav-done"
        {...stylex.props(styles.navItem, local.doneRow, onDonePage && styles.navItemCurrent)}
        aria-current={onDonePage ? "page" : undefined}
        onClick={() => onPage({ kind: "tasks", done: true })}
      >
        <span {...stylex.props(styles.folderLead)} aria-hidden="true">
          <Icon icon={IconCheckCircle2} size={16} className={stylex.props(styles.folderIcon).className} />
        </span>
        <span {...stylex.props(styles.navTitle)}>{t("nav.done")}</span>
      </button>
    </section>
  );
}

const local = stylex.create({
  tree: {
    display: "flex",
    flexDirection: "column",
    gap: 1,
    minWidth: 0,
  },
  heading: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  headActions: {
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
    gap: 2,
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover", projectsSectionMarker)]: 1,
      [stylex.when.ancestor(":has(:focus-visible)", projectsSectionMarker)]: 1,
    },
    pointerEvents: {
      default: "none",
      [stylex.when.ancestor(":hover", projectsSectionMarker)]: "auto",
      [stylex.when.ancestor(":has(:focus-visible)", projectsSectionMarker)]: "auto",
    },
    transitionProperty: "opacity",
    transitionDuration: "120ms",
    transitionTimingFunction: "ease",
  },
  actionsOpen: { opacity: 1, pointerEvents: "auto" },
  tipWrap: { display: "inline-flex" },
  spin: { display: "grid", placeItems: "center", width: 24, height: 24 },
  mark: { flexShrink: 0, display: "grid", placeItems: "center", width: 16, height: 16 },
  // "Set aside N": quieter than a task, at the end of its folder.
  parkedRow: { gap: 4 },
  parkedLabel: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  chevron: { flexShrink: 0, color: colors.hint },
  // An open project without tasks: a word, not a row to press, in line with the task titles.
  emptyRow: { display: "flex", alignItems: "center", height: 26, paddingLeft: 32, fontSize: 12, color: colors.muted },
  doneRow: { marginTop: 6, color: colors.muted },
  addFirst: { color: colors.muted },
});
