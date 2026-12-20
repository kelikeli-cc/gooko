// Global ⌘K search: sessions (archived ones too), PRs and issues, links and files the conversations mention, and on
// request the messages themselves. Opens on the recent sessions; the project is the first filter, the type the second.

import * as stylex from "@stylexjs/stylex";
import { type KeyboardEvent, memo, type ReactNode, useCallback, useDeferredValue, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconButton } from "@/components/ui/IconButton";
import { Kbd } from "@/components/ui/Kbd";
import { DropdownMenu } from "@/components/ui/Menu";
import { SegmentedControl, type SegmentOption } from "@/components/ui/SegmentedControl";
import { Spinner } from "@/components/ui/Spinner";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import {
  IconArrowUpRight,
  IconBubble3,
  IconChainLink1,
  IconCheckCircle2,
  IconChevronDownMedium,
  IconCrossMedium,
  IconFileBend,
  IconMagnifyingGlass,
  IconPlusMedium,
  IconPullRequest,
  IconSquareBehindSquare1,
  IconTicket,
} from "@/icons/central";
import type { TaskInfo } from "../../../../src/protocol.ts";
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
import { shortHome } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import en from "../locales/en.json" with { type: "json" };
import { ago } from "../time.ts";
import type { Page } from "../views/Sidebar.tsx";
import { SETTINGS_GROUPS } from "../views/settings/settingsPages.ts";
import type { NewTaskSeed } from "../views/tasks/NewTaskDialog.tsx";
import { styles } from "./CommandPalette.styles.ts";
import { conversationState, narrowResponse, normalizeIconKind, prBadge, type SearchScopeTab, TAB_KINDS } from "./commandPaletteRows.ts";
import { handleFocusTrapTab } from "./focusTrap.ts";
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
// The type filter's menu, while it is open and not fading out: Escape and Tab are its own.
const OPEN_MENU = "[data-menu]:not([data-ending-style])";

export interface CommandPaletteProps {
  client: GookoClient;
  conversations: readonly ConversationInfo[];
  projects: readonly ProjectInfo[];
  assistants: readonly AssistantInfo[];
  tasks: readonly TaskInfo[];
  onClose: () => void;
  onPage: (page: Page) => void;
  onNewTask: (seed?: NewTaskSeed) => void;
}

export function CommandPalette({ client, conversations, projects, assistants, tasks, onClose, onPage, onNewTask }: CommandPaletteProps) {
  const t = useT();
  const isOwner = useClient(client, () => client.selfInfo?.user.role === "owner");
  const inputRef = useRef<HTMLInputElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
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

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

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
          includeArchived: true,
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
    (conversationId: string, seq?: number, archived?: boolean, archivedTitle?: string) => {
      onClose();
      onPage({
        kind: "conversation",
        id: conversationId,
        ...(seq && seq > 0 ? { jumpSeq: seq, jumpNonce: Date.now() } : {}),
        ...(archived ? { archived: true, archivedTitle } : {}),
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
  // The second line of a conversation: where it stands, then its project (left out once a project is picked).
  const stateLabels = useMemo(() => ({ running: t("search.stateRunning"), preparing: t("search.statePreparing"), failed: t("row.failed") }), [t]);
  const whereItStands = useCallback(
    (live: ConversationInfo | undefined, projectId?: string, branch?: string) =>
      [conversationState(live, stateLabels), project ? branch : projectTitle(projectId)].filter(Boolean).join(" · ") || undefined,
    [project, projectTitle, stateLabels],
  );

  // Sessions only: the assistants have their own place in the sidebar. Matched here at once while the host is asked.
  const sessions = useMemo(
    () => conversations.filter((c) => c.kind === "session" && (!project || c.project === project)).sort((a, b) => b.updatedAt - a.updatedAt),
    [conversations, project],
  );
  // Open tasks without a live session: searchable alongside sessions so every task is reachable via ⌘K.
  const openCardTasks = useMemo(() => {
    const liveIds = new Set(conversations.map((c) => c.id));
    return tasks
      .filter((task) => task.attention !== "done" && (!task.sessionId || !liveIds.has(task.sessionId)) && (!project || task.project === project))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [tasks, conversations, project]);
  const toTaskCardRow = useCallback(
    (task: TaskInfo): PaletteRow => ({
      key: `task:${task.id}`,
      group: "sessions",
      kind: "conversation",
      title: task.title,
      subtitle: [task.summary, project ? undefined : projectTitle(task.project)].filter(Boolean).join(" · ") || undefined,
      meta: ago(task.updatedAt),
      icon: <Icon icon={IconCheckCircle2} size={15} />,
      onSelect: () => {
        onClose();
        onPage({ kind: "tasks", task: task.id });
      },
    }),
    [onClose, onPage, project, projectTitle],
  );
  const toSessionRow = useCallback(
    (s: ConversationInfo): PaletteRow => ({
      key: `conv:${s.id}`,
      group: "sessions",
      kind: "conversation",
      title: s.title || s.id,
      subtitle: whereItStands(s, s.project, s.branch),
      meta: ago(s.updatedAt),
      icon: <SessionGlyph info={s} />,
      onSelect: () => jumpTo(s.id),
    }),
    [jumpTo, whereItStands],
  );

  const sections = useMemo<PaletteSection[]>(() => {
    const list: PaletteSection[] = [];
    const push = (id: string, label: string, rows: PaletteRow[]) => {
      if (rows.length > 0) list.push({ id, label, rows });
    };
    // Nothing typed: where the owner left off.
    if (!deferredTrimmed && tab === "all") {
      const recent = [
        ...sessions.map((s) => ({ at: s.updatedAt, row: toSessionRow(s) })),
        ...openCardTasks.map((task) => ({ at: task.updatedAt, row: toTaskCardRow(task) })),
      ]
        .sort((a, b) => b.at - a.at)
        .slice(0, 12)
        .map((item) => item.row);
      push("recent", t("search.recent"), recent);
      return list;
    }
    const liveById = new Map(conversations.map((c) => [c.id, c]));
    const toConversationRow = (c: SearchConversationHit): PaletteRow => {
      const specialist = c.kind === "assistant" ? assistants.find((a) => a.conversationId === c.id) : undefined;
      const live = !c.archived ? liveById.get(c.id) : undefined;
      const icon =
        c.kind === "main" ? (
          <AssistantAvatar size={20} />
        ) : specialist ? (
          <SpecialistAvatar id={specialist.id} name={specialist.name} avatar={specialist.avatar} size={20} />
        ) : (
          <SessionGlyph info={live} />
        );
      return {
        key: `conv:${c.id}`,
        group: "conversations",
        kind: "conversation",
        title: c.title,
        subtitle: whereItStands(live, c.project, c.branch),
        meta: ago(c.updatedAt),
        badge: c.archived ? { label: t("session.archived"), tone: "neutral" } : undefined,
        icon,
        onSelect: () => jumpTo(c.id, undefined, c.archived, c.title),
      };
    };

    const toEntityRow = (e: SearchEntityHit): PaletteRow => {
      const brand = normalizeIconKind(e.iconKind);
      const fallbackIcon =
        e.kind === "pr" ? (
          <Icon icon={IconPullRequest} size={15} />
        ) : e.kind === "ticket" ? (
          <Icon icon={IconTicket} size={15} />
        ) : e.kind === "file" ? (
          <Icon icon={IconFileBend} size={15} />
        ) : (
          <Icon icon={IconChainLink1} size={15} />
        );
      const icon = brand ? <LinkBrandIcon kind={brand} className={stylex.props(styles.brandIcon).className} /> : fallbackIcon;
      const displaySub = e.kind === "file" && e.subtitle ? shortHome(e.subtitle) : e.subtitle;
      const subParts = [displaySub, e.conversationTitle].filter(Boolean);
      const badge = e.kind === "pr" ? prBadge(e.prState, t) : e.archived ? { label: t("session.archived"), tone: "neutral" as BadgeTone } : undefined;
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
        onSelect: () => jumpTo(e.conversationId, e.seq > 0 ? e.seq : undefined, e.archived, e.conversationTitle),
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
          <Icon icon={IconBubble3} size={14} />
        );
      return {
        key: `msg:${m.conversationId}:${m.seq}`,
        group: "messages",
        kind: "message",
        title: m.conversationTitle,
        subtitle: `${roleLabel(m.role)} · ${ago(m.timestampMs)}`,
        snippet: m.snippet,
        highlights: m.highlights,
        badge: m.archived ? { label: t("session.archived"), tone: "neutral" } : undefined,
        icon,
        onSelect: () => jumpTo(m.conversationId, m.seq, m.archived, m.conversationTitle),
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
            .filter((item) => (item.id !== "members" || isOwner) && [t(item.labelKey), en[item.labelKey]].some((label) => label.toLowerCase().includes(qLower)))
            .map(
              (item): PaletteRow => ({
                key: `set:${item.id}`,
                group: "settings",
                kind: "setting",
                title: t(item.labelKey),
                subtitle: t(group.labelKey),
                icon: <Icon icon={item.icon} size={15} />,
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
      // Live hits and active sessionless tasks first, archived conversations after so open tasks aren't buried.
      const serverConvHits = (response?.conversations ?? []).filter((c) => c.kind === "session");
      const liveServerRows = serverConvHits.filter((c) => !c.archived).map(toConversationRow);
      const archivedServerRows = serverConvHits.filter((c) => c.archived).map(toConversationRow);
      const seen = new Set([...liveServerRows, ...archivedServerRows].map((r) => r.key));
      const localRows = sessions
        .filter((c) => [c.title, c.branch, projectTitle(c.project)].some((f) => f?.toLowerCase().includes(qLower)))
        .map(toSessionRow)
        .filter((r) => !seen.has(r.key));
      const taskRows = openCardTasks
        .filter((task) => [task.title, task.summary, projectTitle(task.project)].some((f) => f?.toLowerCase().includes(qLower)))
        .map(toTaskCardRow);
      push("sessions", t("search.groupSessions"), [...liveServerRows, ...localRows, ...taskRows, ...archivedServerRows].slice(0, tab === "all" ? 6 : 30));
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
          icon: <Icon icon={IconPlusMedium} size={15} />,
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
    openCardTasks,
    toSessionRow,
    toTaskCardRow,
    response,
    conversations,
    assistants,
    projectTitle,
    whereItStands,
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

  const handleEscape = () => {
    if (query) {
      setQuery("");
      setActiveKey(null);
    } else onClose();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (e.key === "Escape") {
      if (document.querySelector(OPEN_MENU)) return;
      e.preventDefault();
      e.stopPropagation();
      handleEscape();
      return;
    }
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

  const onEscapeEvent = useEffectEvent(handleEscape);

  // Keep focus trapped inside the palette while open (App.tsx restores opener focus on close).
  useEffect(() => {
    const onWinKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        if (document.querySelector(OPEN_MENU)) return;
        e.preventDefault();
        e.stopPropagation();
        onEscapeEvent();
      } else if (!document.querySelector(OPEN_MENU)) {
        handleFocusTrapTab(e, cardRef.current);
      }
    };
    window.addEventListener("keydown", onWinKey);
    return () => window.removeEventListener("keydown", onWinKey);
  }, []);

  return createPortal(
    <div
      {...stylex.props(styles.scrim)}
      role="dialog"
      aria-modal="true"
      aria-label={t("cmd.title")}
      onKeyDown={onKeyDown}
      onMouseDown={(e) => {
        const target = e.target as HTMLElement | null;
        if (target?.closest("[data-palette-card]") && !target.closest("input, textarea, button, a, [tabindex]")) {
          e.preventDefault();
          inputRef.current?.focus();
        }
      }}
    >
      <button type="button" {...stylex.props(styles.backdrop)} aria-label={t("common.close")} tabIndex={-1} onClick={onClose} />
      <div ref={cardRef} {...stylex.props(styles.card)} data-palette-card="">
        <label {...stylex.props(styles.searchHeader)}>
          <Icon icon={IconMagnifyingGlass} size={16} className={stylex.props(styles.searchIcon).className} />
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

        {/* Scrollable results list */}
        <div id={listboxId} ref={listRef} {...stylex.props(styles.list)} role="listbox" aria-label={t("cmd.title")}>
          {flatRows.length === 0 && !loading ? (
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
              <div key={section.id} {...stylex.props(styles.section)}>
                <div {...stylex.props(styles.sectionLabel)}>{section.label}</div>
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
      </div>
    </div>,
    document.body,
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
