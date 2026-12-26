// Global ⌘K search: tasks (finished ones too), PRs and issues, links and files the conversations mention, and on
// request the messages themselves. Opens on the recent tasks; the project is the first filter, the type the second.

import { Dialog } from "@base-ui/react/dialog";
import * as stylex from "@stylexjs/stylex";
import { type KeyboardEvent, memo, type ReactNode, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { fieldStyles } from "@/components/ui/field.styles";
import { IconButton } from "@/components/ui/IconButton";
import { Kbd } from "@/components/ui/Kbd";
import { DropdownMenu } from "@/components/ui/Menu";
import { SegmentedControl, type SegmentOption } from "@/components/ui/SegmentedControl";
import { Spinner } from "@/components/ui/Spinner";
import { sx } from "@/components/ui/sx";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import {
  IconArrowUpRight,
  IconBubble3,
  IconChainLink1,
  IconChevronDownMedium,
  IconCrossMedium,
  IconFileBend,
  IconMagnifyingGlass,
  IconPlusMedium,
  IconPullRequest,
  IconSquareBehindSquare1,
  IconTicket,
} from "@/icons/central";
import { asLinkIconKind } from "../../../../src/shared/link-icons.ts";
import {
  type AssistantInfo,
  type ConversationInfo,
  type GookoClient,
  type ProjectInfo,
  type SearchConversationHit,
  type SearchEntityHit,
  type SearchMessageHit,
  type SearchResponse,
  useClient,
} from "../client.ts";
import { PR_BADGE_TONE, prStateKey, shortHome } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import en from "../locales/en.json" with { type: "json" };
import { ago } from "../time.ts";
import type { Page } from "../views/Sidebar.tsx";
import { SETTINGS_GROUPS } from "../views/settings/settingsPages.ts";
import type { NewTaskSeed } from "../views/tasks/NewTaskDialog.tsx";
import { markOf } from "../views/tasks/sidebarTasks.ts";
import { ALERT_TONE } from "../views/tasks/TaskRow.tsx";
import { styles } from "./CommandPalette.styles.ts";
import { conversationState, narrowResponse, type SearchScopeTab, TAB_KINDS } from "./commandPaletteRows.ts";
import { HighlightedSnippet } from "./HighlightedSnippet.tsx";
import { LinkBrandIcon } from "./LinkBrandIcon.tsx";
import { AssistantAvatar, SessionGlyph, SpecialistAvatar } from "./StatusMark.tsx";

interface PaletteRow {
  readonly key: string;
  readonly group: string;
  readonly kind: "conversation" | "entity" | "message" | "setting";
  readonly title: string;
  readonly subtitle?: string;
  readonly snippet?: string;
  readonly highlights?: readonly (readonly [number, number])[];
  readonly icon: ReactNode;
  readonly badge?: { readonly label: string; readonly tone: BadgeTone };
  readonly meta?: string;
  readonly url?: string;
  readonly copyValue?: string;
  readonly onSelect: () => void;
}

type PaletteSection = { readonly id: string; readonly label: string; readonly rows: readonly PaletteRow[] };

export interface CommandPaletteProps {
  client: GookoClient;
  conversations: readonly ConversationInfo[];
  projects: readonly ProjectInfo[];
  assistants: readonly AssistantInfo[];
  onClose: () => void;
  onPage: (page: Page) => void;
  onNewTask: (seed?: NewTaskSeed) => void;
}

export function CommandPalette({ client, conversations, projects, assistants, onClose, onPage, onNewTask }: CommandPaletteProps) {
  const t = useT();
  const isOwner = useClient(client, () => client.selfInfo?.user.role === "owner");
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<SearchScopeTab>("all");
  // The main filter is the project, as in a list of work; what kind of result is the second, quieter choice.
  const [project, setProject] = useState<string | undefined>(undefined);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [responseState, setResponseState] = useState<{
    readonly key: string;
    readonly data: SearchResponse & { readonly offline?: boolean };
  } | null>(null);
  const reqIdRef = useRef(0);
  const byKeyboardRef = useRef(false);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);

  const trimmed = query.trim();
  const deferredTrimmed = useDeferredValue(trimmed);
  const requestKey = `${tab}:${project ?? ""}:${trimmed}`;
  const shouldFetchServer = trimmed.length > 0 || tab === "links" || tab === "work" || tab === "files";
  // Until the next answer arrives, the last one stays, narrowed at once to the project and type now picked: the list
  // never blinks empty, and never shows another project's results in between.
  const response = useMemo(
    () =>
      responseState && shouldFetchServer ? (responseState.key === requestKey ? responseState.data : narrowResponse(responseState.data, project, tab)) : null,
    [responseState, shouldFetchServer, requestKey, project, tab],
  );

  useEffect(() => {
    const myId = ++reqIdRef.current;
    if (!shouldFetchServer) {
      setResponseState(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    const delay = trimmed.length === 0 ? 0 : 80;
    const timer = window.setTimeout(() => {
      void client
        .search({
          query: trimmed,
          scope: "all",
          kinds: TAB_KINDS[tab],
          ...(project ? { project } : {}),
          limit: tab === "all" ? 18 : 30,
        })
        .then((res) => {
          if (reqIdRef.current !== myId) return;
          setResponseState({ key: requestKey, data: res });
          setLoading(false);
        })
        .catch(() => {
          if (reqIdRef.current !== myId) return;
          setLoading(false);
        });
    }, delay);
    return () => {
      reqIdRef.current += 1;
      window.clearTimeout(timer);
    };
  }, [client, shouldFetchServer, trimmed, tab, project, requestKey]);

  const projectTitles = useMemo(() => new Map(projects.map((p) => [p.id, p.title])), [projects]);
  const projectTitle = useCallback((id?: string) => (id ? (projectTitles.get(id) ?? id) : undefined), [projectTitles]);

  const jumpTo = useCallback(
    (conversationId: string, title: string, seq?: number) => {
      onClose();
      onPage({
        kind: "conversation",
        id: conversationId,
        title,
        ...(seq && seq > 0 ? { jumpSeq: seq, jumpNonce: Date.now() } : {}),
      });
    },
    [onClose, onPage],
  );

  const openExternal = useCallback((url: string) => {
    window.open(url, "_blank", "noopener,noreferrer");
  }, []);

  const copyValue = useCallback(
    (val: string) => {
      void navigator.clipboard
        .writeText(val)
        .then(() => toast.success(t("search.copied")))
        .catch(() => undefined);
    },
    [t],
  );

  const typeLabels = useMemo<Record<SearchScopeTab, string>>(
    () => ({
      all: t("search.scopeAll"),
      sessions: t("search.groupSessions"),
      work: t("search.scopeWork"),
      links: t("search.scopeLinks"),
      files: t("search.scopeFiles"),
      messages: t("search.scopeMessages"),
    }),
    [t],
  );
  const projectOptions = useMemo<SegmentOption<string>[]>(
    () => [{ value: "", label: t("search.scopeAll") }, ...projects.map((p) => ({ value: p.id, label: p.title }))],
    [projects, t],
  );
  const tasks = useClient(client, () => client.tasks);
  const taskById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
  // The second line of a conversation: where it stands (what its dot says first), then its project (left out once a project is picked).
  const stateLabels = useMemo(() => ({ running: t("search.stateRunning"), preparing: t("search.statePreparing"), failed: t("row.failed") }), [t]);
  const whereItStands = useCallback(
    (live: ConversationInfo | undefined, projectId?: string, branch?: string) => {
      const task = live && taskById.get(live.id);
      const state = task && ALERT_TONE[markOf(task)] ? t(`tasks.reason.${task.reason}`) : conversationState(live, stateLabels);
      return [state, project ? branch : projectTitle(projectId)].filter(Boolean).join(" · ") || undefined;
    },
    [project, projectTitle, stateLabels, taskById, t],
  );

  // Sessions only: the assistants have their own place in the sidebar. Matched here at once while the host is asked.
  const sessions = useMemo(
    () => conversations.filter((c) => c.kind === "session" && (!project || c.project === project)).sort((a, b) => b.updatedAt - a.updatedAt),
    [conversations, project],
  );
  const doneBadge = useCallback((done: boolean) => (done ? { label: t("tasks.reason.done"), tone: "neutral" as BadgeTone } : undefined), [t]);
  const toSessionRow = useCallback(
    (s: ConversationInfo): PaletteRow => ({
      key: `conv:${s.id}`,
      group: "sessions",
      kind: "conversation",
      title: s.title || s.id,
      subtitle: whereItStands(s, s.project, s.branch),
      meta: ago(s.updatedAt),
      badge: doneBadge(Boolean(s.doneAt)),
      icon: <SessionGlyph info={s} task={taskById.get(s.id)} />,
      onSelect: () => jumpTo(s.id, s.title),
    }),
    [jumpTo, whereItStands, doneBadge, taskById],
  );

  const sections = useMemo<PaletteSection[]>(() => {
    const list: PaletteSection[] = [];
    const push = (id: string, label: string, rows: PaletteRow[]) => {
      if (rows.length > 0) list.push({ id, label, rows });
    };
    // Nothing typed: where the owner left off.
    if (!deferredTrimmed && tab === "all") {
      push("recent", t("search.recent"), sessions.slice(0, 12).map(toSessionRow));
      return list;
    }
    const liveById = new Map(conversations.map((c) => [c.id, c]));
    /** Its folder was put away, or it is in the list and says so. */
    const finished = (c: SearchConversationHit) => c.archived || Boolean(liveById.get(c.id)?.doneAt);
    const toConversationRow = (c: SearchConversationHit): PaletteRow => {
      const specialist = c.kind === "assistant" ? assistants.find((a) => a.conversationId === c.id) : undefined;
      const live = liveById.get(c.id);
      const icon =
        c.kind === "main" ? (
          <AssistantAvatar size={20} />
        ) : specialist ? (
          <SpecialistAvatar id={specialist.id} name={specialist.name} avatar={specialist.avatar} size={20} />
        ) : (
          <SessionGlyph info={live} task={taskById.get(c.id)} />
        );
      return {
        key: `conv:${c.id}`,
        group: "conversations",
        kind: "conversation",
        title: c.title,
        subtitle: whereItStands(live, c.project, c.branch),
        meta: ago(c.updatedAt),
        badge: doneBadge(finished(c)),
        icon,
        onSelect: () => jumpTo(c.id, c.title),
      };
    };

    const toEntityRow = (e: SearchEntityHit): PaletteRow => {
      const brand = asLinkIconKind(e.iconKind);
      const fallbackIcon =
        e.kind === "pr" ? (
          <Icon icon={IconPullRequest} />
        ) : e.kind === "ticket" ? (
          <Icon icon={IconTicket} />
        ) : e.kind === "file" ? (
          <Icon icon={IconFileBend} />
        ) : (
          <Icon icon={IconChainLink1} />
        );
      const icon = brand ? <LinkBrandIcon kind={brand} className={stylex.props(styles.brandIcon).className} /> : fallbackIcon;
      const displaySub = e.kind === "file" && e.subtitle ? shortHome(e.subtitle) : e.subtitle;
      const subParts = [displaySub, e.conversationTitle].filter(Boolean);
      const badge = e.prTone ? { label: t(prStateKey(e.prTone)), tone: PR_BADGE_TONE[e.prTone] } : undefined;
      return {
        key: `ent:${e.kind}:${e.key}:${e.conversationId}:${e.seq}`,
        group: e.kind,
        kind: "entity",
        title: e.title,
        subtitle: subParts.join(" · "),
        meta: ago(e.timestampMs),
        badge,
        icon,
        url: e.url,
        copyValue: e.url ?? e.key,
        onSelect: () => jumpTo(e.conversationId, e.conversationTitle, e.seq),
      };
    };

    const roleLabel = (role: SearchMessageHit["role"]) => {
      if (role === "user") return t("search.roleUser");
      if (role === "assistant") return t("search.roleAssistant");
      if (role === "tool") return t("search.roleTool");
      return t("search.roleNotice");
    };

    const toMessageRow = (m: SearchMessageHit): PaletteRow => {
      const specialist = m.conversationKind === "assistant" ? assistants.find((a) => a.conversationId === m.conversationId) : undefined;
      const icon =
        m.conversationKind === "main" ? (
          <AssistantAvatar size={20} />
        ) : specialist ? (
          <SpecialistAvatar id={specialist.id} name={specialist.name} avatar={specialist.avatar} size={20} />
        ) : (
          <Icon icon={IconBubble3} />
        );
      return {
        key: `msg:${m.conversationId}:${m.seq}`,
        group: "messages",
        kind: "message",
        title: m.conversationTitle,
        subtitle: `${roleLabel(m.role)} · ${ago(m.timestampMs)}`,
        snippet: m.snippet,
        highlights: m.highlights,
        icon,
        onSelect: () => jumpTo(m.conversationId, m.conversationTitle, m.seq),
      };
    };

    const qLower = deferredTrimmed.toLowerCase();
    // A settings page by its name, in this language or in English.
    if (tab === "all" && !project) {
      push(
        "settings",
        t("settings.title"),
        SETTINGS_GROUPS.flatMap((group) =>
          group.items
            .filter(
              (item) =>
                (item.id !== "members" || isOwner) &&
                [t(item.labelKey), en[item.labelKey], ...(item.keywords ?? [])].some((label) => label.toLowerCase().includes(qLower)),
            )
            .map(
              (item): PaletteRow => ({
                key: `set:${item.id}`,
                group: "settings",
                kind: "setting",
                title: t(item.labelKey),
                subtitle: t(group.labelKey),
                icon: <Icon icon={item.icon} />,
                onSelect: () => {
                  onClose();
                  onPage({ kind: "settings", section: item.id });
                },
              }),
            ),
        ).slice(0, 4),
      );
    }
    if (tab === "all" || tab === "sessions") {
      // Open ones first, so they are not buried under the finished.
      const serverConvHits = (response?.conversations ?? []).filter((c) => c.kind === "session");
      const openRows = serverConvHits.filter((c) => !finished(c)).map(toConversationRow);
      const finishedRows = serverConvHits.filter(finished).map(toConversationRow);
      const seen = new Set([...openRows, ...finishedRows].map((r) => r.key));
      const localRows = sessions
        .filter((c) => [c.title, c.branch, projectTitle(c.project)].some((f) => f?.toLowerCase().includes(qLower)))
        .map(toSessionRow)
        .filter((r) => !seen.has(r.key));
      push("sessions", t("search.groupSessions"), [...openRows, ...localRows, ...finishedRows].slice(0, tab === "all" ? 6 : 30));
    }
    const entities = response?.entities ?? [];
    const cap = tab === "all" ? 5 : 30;
    if (tab === "all" || tab === "work")
      push(
        "work",
        t("search.groupWork"),
        entities
          .filter((e) => e.kind === "pr" || e.kind === "ticket")
          .slice(0, cap)
          .map(toEntityRow),
      );
    if (tab === "all" || tab === "links")
      push(
        "links",
        t("search.groupLinks"),
        entities
          .filter((e) => e.kind === "link")
          .slice(0, cap)
          .map(toEntityRow),
      );
    if (tab === "all" || tab === "files")
      push(
        "files",
        t("search.groupFiles"),
        entities
          .filter((e) => e.kind === "file")
          .slice(0, cap)
          .map(toEntityRow),
      );
    if (tab === "messages") push("messages", t("search.groupMessages"), (response?.messages ?? []).map(toMessageRow));
    if (trimmed && (!loading || list.length > 0) && (tab === "all" || tab === "sessions")) {
      push("create", t("tasks.new"), [
        {
          key: "action:new-task",
          group: "create",
          kind: "setting",
          title: t("search.createTask", { query: trimmed }),
          subtitle: project ? projectTitle(project) : undefined,
          icon: <Icon icon={IconPlusMedium} />,
          onSelect: () => {
            onClose();
            onNewTask({ text: trimmed, ...(project ? { project } : {}) });
          },
        },
      ]);
    }
    return list;
  }, [
    trimmed,
    deferredTrimmed,
    loading,
    tab,
    project,
    sessions,
    toSessionRow,
    doneBadge,
    response,
    conversations,
    assistants,
    projectTitle,
    whereItStands,
    taskById,
    t,
    jumpTo,
    isOwner,
    onClose,
    onPage,
    onNewTask,
  ]);

  const listboxId = useId();
  const optionDomId = useCallback((key: string) => `${listboxId}-opt-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`, [listboxId]);

  const flatRows = useMemo(() => sections.flatMap((s) => s.rows), [sections]);
  // One stable object for every row: pointing at a row redraws only the two rows whose selection changed.
  const rowActions = useMemo<RowActions>(
    () => ({
      hover: (key, x, y) => {
        const last = lastPointerRef.current;
        if (last && last.x === x && last.y === y) return;
        lastPointerRef.current = { x, y };
        setActiveKey((prev) => (prev === key ? prev : key));
      },
      copy: copyValue,
      open: openExternal,
      copyLink: t("common.copyLink"),
      copyPath: t("session.copyPath"),
      openInBrowser: t("common.openInBrowser"),
    }),
    [copyValue, openExternal, t],
  );
  const currentRow = useMemo(() => flatRows.find((r) => r.key === activeKey) ?? flatRows[0], [flatRows, activeKey]);

  useEffect(() => {
    if (!byKeyboardRef.current || !currentRow) return;
    byKeyboardRef.current = false;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(currentRow.key)}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [currentRow]);

  const move = (delta: number) => {
    if (flatRows.length === 0) return;
    byKeyboardRef.current = true;
    const idx = currentRow ? flatRows.findIndex((r) => r.key === currentRow.key) : -1;
    const next = flatRows[(idx + delta + flatRows.length) % flatRows.length]!;
    setActiveKey(next.key);
  };

  const cycleProject = (delta: number) => {
    const ids = projectOptions.map((o) => o.value);
    const next = ids[(ids.indexOf(project ?? "") + delta + ids.length) % ids.length]!;
    setProject(next || undefined);
    setActiveKey(null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    // Keys on a focused control (Clear, a project tab, the Type menu, a row's Copy/Open) are that control's own.
    const target = e.target as HTMLElement;
    const ours = target === inputRef.current || target.getAttribute("role") === "option";
    if (!ours && !((e.metaKey || e.ctrlKey) && /^[1-9]$/.test(e.key))) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      move(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      move(-1);
    } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !query && projectOptions.length > 1) {
      // Tab moves focus as anywhere else; the project filter is ←/→ on an empty query, or ⌘1–9.
      e.preventDefault();
      cycleProject(e.key === "ArrowLeft" ? -1 : 1);
    } else if ((e.metaKey || e.ctrlKey) && /^[1-9]$/.test(e.key) && projectOptions[Number(e.key) - 1]) {
      e.preventDefault();
      setProject(projectOptions[Number(e.key) - 1]!.value || undefined);
      setActiveKey(null);
    } else if (e.key === "Enter" && currentRow) {
      e.preventDefault();
      if ((e.metaKey || e.ctrlKey) && currentRow.url) {
        openExternal(currentRow.url);
      } else {
        currentRow.onSelect();
      }
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c" && currentRow?.copyValue) {
      const inputSel = inputRef.current ? inputRef.current.selectionStart !== inputRef.current.selectionEnd : false;
      const domSel = Boolean(window.getSelection()?.toString());
      if (!inputSel && !domSel) {
        e.preventDefault();
        copyValue(currentRow.copyValue);
      }
    }
  };

  const empty = flatRows.length === 0 && !loading;

  // Base UI keeps the focus inside, hides the rest from screen readers, closes on a press outside and gives the focus
  // back. `data-modal`: focusTrap.ts `modalIsOpen()`.
  return (
    <Dialog.Root
      open
      onOpenChange={(open, details) => {
        if (open) return;
        // The first Escape clears what was typed, the next one closes.
        if (details.reason === "escape-key" && query) {
          details.cancel();
          setQuery("");
          setActiveKey(null);
        } else onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className={sx(styles.backdrop)} />
        <Dialog.Viewport className={sx(styles.scrim)}>
          <Dialog.Popup
            data-modal=""
            aria-label={t("cmd.title")}
            initialFocus={inputRef}
            className={sx(styles.card)}
            onKeyDown={onKeyDown}
            onMouseDown={(e) => {
              // A press on the card's own surface (not on a control, nor in the type menu, which is portaled) stays in the field.
              const target = e.target as HTMLElement;
              const control = target.closest("input, textarea, button, a, [tabindex]");
              if (e.currentTarget.contains(target) && (!control || control === e.currentTarget)) {
                e.preventDefault();
                inputRef.current?.focus();
              }
            }}
          >
            <label {...stylex.props(styles.searchHeader)}>
              <Icon icon={IconMagnifyingGlass} className={stylex.props(styles.searchIcon).className} />
              <input
                ref={inputRef}
                type="text"
                role="combobox"
                aria-expanded={true}
                aria-controls={listboxId}
                aria-autocomplete="list"
                aria-activedescendant={currentRow ? optionDomId(currentRow.key) : undefined}
                value={query}
                dir="auto"
                placeholder={t("search.placeholder")}
                aria-label={t("search.placeholder")}
                {...stylex.props(styles.input)}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActiveKey(null);
                }}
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
                      setActiveKey(null);
                      inputRef.current?.focus();
                    }}
                  />
                </Tooltip>
              )}
              {loading && <Spinner size={13} />}
              {response?.offline && (
                <Badge size="sm" tone="warning">
                  {t("search.offlineBadge")}
                </Badge>
              )}
            </label>

            {/* Scope filter tabs (SegmentedControl's underline variant) */}
            {/* biome-ignore lint/a11y/noStaticElementInteractions: prevents scope tab mousedown from stealing focus from the search input */}
            <div {...stylex.props(styles.scopeBar)} onMouseDown={(e) => e.preventDefault()}>
              <SegmentedControl
                kind="tabs"
                variant="underline"
                size="sm"
                options={projectOptions}
                value={project ?? ""}
                xstyle={styles.projectTabs}
                aria-label={t("search.byProject")}
                onChange={(next) => {
                  setProject(next || undefined);
                  setActiveKey(null);
                  requestAnimationFrame(() => inputRef.current?.focus());
                }}
              />
              <DropdownMenu
                aria-label={t("search.byType")}
                align="end"
                width={160}
                items={(Object.keys(typeLabels) as SearchScopeTab[]).map((value) => ({
                  label: typeLabels[value],
                  type: "radio",
                  checked: tab === value,
                  onSelect: () => {
                    setTab(value);
                    setActiveKey(null);
                    requestAnimationFrame(() => inputRef.current?.focus());
                  },
                }))}
                trigger={({ open, triggerProps }) => (
                  <button type="button" {...triggerProps} {...stylex.props(styles.typeTrigger, (open || tab !== "all") && styles.typeTriggerOn)}>
                    {tab === "all" ? t("search.byType") : typeLabels[tab]}
                    <Icon icon={IconChevronDownMedium} size={12} />
                  </button>
                )}
              />
              {response?.indexing && (
                <span {...stylex.props(styles.indexingHint)}>{t("search.indexing", { done: response.indexing.done, total: response.indexing.total })}</span>
              )}
            </div>

            {/* The focus stays in the field, so an empty list has to say so itself. */}
            <div role="status" {...stylex.props(fieldStyles.sr)}>
              {trimmed && empty ? t("search.emptyTitle") : ""}
            </div>
            {/* Scrollable results list */}
            <div id={listboxId} ref={listRef} {...stylex.props(styles.list)} role="listbox" aria-label={t("cmd.title")}>
              {empty ? (
                <div {...stylex.props(styles.emptyWrap)}>
                  <EmptyState
                    bare
                    icon={IconMagnifyingGlass}
                    title={trimmed ? t("search.emptyTitle") : tab === "messages" ? t("search.inConversationPlaceholder") : t("search.browseEmpty")}
                    text={trimmed ? (project ? t("search.emptyHintAllProjects") : t("search.emptyHint")) : undefined}
                  />
                </div>
              ) : (
                sections.map((section) => (
                  // biome-ignore lint/a11y/useSemanticElements: a group of options in a listbox, no fieldset
                  <div key={section.id} role="group" aria-label={section.label} {...stylex.props(styles.section)}>
                    <div aria-hidden="true" {...stylex.props(styles.sectionLabel)}>
                      {section.label}
                    </div>
                    {section.rows.map((row) => (
                      <ResultRow key={row.key} domId={optionDomId(row.key)} row={row} selected={currentRow?.key === row.key} actions={rowActions} />
                    ))}
                  </div>
                ))
              )}
            </div>

            {/* Quiet keyboard hint footer */}
            <footer {...stylex.props(styles.footer)}>
              <div {...stylex.props(styles.footerGroup)}>
                <span {...stylex.props(styles.hintItem)}>
                  <Kbd>↑↓</Kbd> {t("search.footerMove")}
                </span>
                <span {...stylex.props(styles.hintItem)}>
                  <Kbd keys="enter" /> {t("search.footerJump")}
                </span>
                {projectOptions.length > 1 && (
                  <span {...stylex.props(styles.hintItem)}>
                    <Kbd>←→</Kbd> {t("search.footerTab")}
                  </span>
                )}
                {currentRow?.copyValue && (
                  <span {...stylex.props(styles.hintItem)}>
                    <Kbd keys={["mod", "C"]} /> {t("search.footerCopy")}
                  </span>
                )}
                {currentRow?.url && (
                  <span {...stylex.props(styles.hintItem)}>
                    <Kbd keys={["mod", "enter"]} /> {t("search.footerOpenUrl")}
                  </span>
                )}
              </div>
              <span {...stylex.props(styles.hintItem)}>
                <Kbd keys={["mod", "K"]} />
              </span>
            </footer>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

interface RowActions {
  readonly hover: (key: string, x: number, y: number) => void;
  readonly copy: (value: string) => void;
  readonly open: (url: string) => void;
  readonly copyLink: string;
  readonly copyPath: string;
  readonly openInBrowser: string;
}

const ResultRow = memo(function ResultRow({ domId, row, selected, actions }: { domId: string; row: PaletteRow; selected: boolean; actions: RowActions }) {
  const copyLabel = row.url ? actions.copyLink : actions.copyPath;
  return (
    <div
      id={domId}
      data-row-key={row.key}
      role="option"
      tabIndex={-1}
      aria-selected={selected}
      {...stylex.props(styles.row, row.kind === "message" && styles.rowTall, selected && styles.rowSelected)}
      onMouseMove={(e) => actions.hover(row.key, e.clientX, e.clientY)}
      onClick={row.onSelect}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          row.onSelect();
        }
      }}
    >
      <span {...stylex.props(styles.rowIcon)}>{row.icon}</span>
      <div {...stylex.props(styles.rowBody)}>
        <div {...stylex.props(styles.rowTop)}>
          <span {...stylex.props(styles.rowTitle)} dir="auto">
            {row.title}
          </span>
          {row.badge && (
            <span {...stylex.props(styles.rowBadgeWrap)}>
              <Badge size="sm" tone={row.badge.tone}>
                {row.badge.label}
              </Badge>
            </span>
          )}
          {row.kind !== "message" && row.subtitle && (
            <span {...stylex.props(styles.rowSubtitle)} dir="auto">
              {row.subtitle}
            </span>
          )}
        </div>
        {row.kind === "message" && row.snippet && (
          <div {...stylex.props(styles.rowSnippet)} dir="auto">
            <HighlightedSnippet text={row.snippet} spans={row.highlights} />
          </div>
        )}
      </div>
      <div {...stylex.props(styles.rowTrail)}>
        {row.kind === "entity" && selected ? (
          // biome-ignore lint/a11y/noStaticElementInteractions: keeps focus in the input after a click on Copy/Open, so the arrows and ⌘C go on working
          <div {...stylex.props(styles.rowActions)} onMouseDown={(e) => e.preventDefault()}>
            {row.copyValue && (
              <Tooltip content={copyLabel} side="top">
                <IconButton
                  icon={IconSquareBehindSquare1}
                  size="sm"
                  label={copyLabel}
                  title=""
                  onClick={(e) => {
                    e.stopPropagation();
                    actions.copy(row.copyValue!);
                  }}
                />
              </Tooltip>
            )}
            {row.url && (
              <Tooltip content={actions.openInBrowser} side="top">
                <IconButton
                  icon={IconArrowUpRight}
                  size="sm"
                  label={actions.openInBrowser}
                  title=""
                  onClick={(e) => {
                    e.stopPropagation();
                    actions.open(row.url!);
                  }}
                />
              </Tooltip>
            )}
          </div>
        ) : row.kind === "message" && row.subtitle ? (
          <span {...stylex.props(styles.rowMeta)}>{row.subtitle}</span>
        ) : row.meta ? (
          <span {...stylex.props(styles.rowMeta)}>{row.meta}</span>
        ) : null}
      </div>
    </div>
  );
});
