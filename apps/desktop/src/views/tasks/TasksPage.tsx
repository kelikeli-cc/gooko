// The "For you" page is a list: across projects, what waits on the
// person now (waiting on you, new replies) under one line of what runs, then what waits to be started (what they asked
// to note, then suggestions); what is set aside; what is done, all of it. Open tasks are also in the sidebar, by project.
import * as stylex from "@stylexjs/stylex";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import type { MenuItem } from "@/components/ui/Menu";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import {
  IconArrowCornerUpLeft,
  IconCheckCircle2,
  IconCheckmark1,
  IconChevronDownMedium,
  IconChevronRightMedium,
  IconEyeOpen,
  IconTextEdit,
} from "@/icons/central";
import { colors, motion, radii } from "@/theme/tokens.stylex";
import type { SuggestionInfo, TaskCounts, TaskInfo } from "../../../../../src/protocol.ts";
import type { AssistantInfo, GookoClient } from "../../client.ts";
import { modalIsOpen } from "../../components/focusTrap.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { tasksFromOlderServer } from "../../olderServer.ts";
import { ago } from "../../time.ts";
import { settingsStyles } from "../settings/settings.styles.ts";
import { useOnboarding } from "../setup/useOnboarding.ts";
import { SuggestionCardDialog } from "./SuggestionCardDialog.tsx";
import { SuggestionRow } from "./SuggestionRow.tsx";
import { TaskList, TaskRow } from "./TaskRow.tsx";
import { sessionBusy } from "./taskFinish.ts";
import {
  canPark,
  type DoneSpan,
  doneGroups,
  parkedTasks,
  runningTasks,
  SUGGESTIONS_SHOWN,
  type TaskFilter,
  type WaitingZone,
  waitingSections,
} from "./taskList.ts";
import { useSuggestionActions, useTaskActions, useTaskListName, useTaskText } from "./taskText.ts";

const DONE_PAGE = 50;
const DONE_HEADING = {
  today: "tasks.done.today",
  yesterday: "tasks.done.yesterday",
  week: "tasks.done.week",
  month: "tasks.done.month",
  earlier: "tasks.done.earlier",
} as const satisfies Record<DoneSpan, string>;
const ZONE_HEADING = { waiting: "tasks.section.waiting", news: "tasks.section.news" } as const satisfies Record<WaitingZone, string>;

export function TasksPage({
  client,
  tasks,
  counts,
  suggestions,
  assistants,
  homeId,
  showDone,
  onOpenConversation,
  onRename,
}: {
  readonly client: GookoClient;
  readonly tasks: readonly TaskInfo[];
  readonly counts: TaskCounts;
  /** What waits to be started: what the person asked to note, and what scheduled tasks and assistants noticed. */
  readonly suggestions: readonly SuggestionInfo[];
  readonly assistants: readonly AssistantInfo[];
  /** The person's own Gooko: the list a task goes on unless an assistant is picked. */
  readonly homeId: string;
  /** Came here for what is done: selects the Done filter. */
  readonly showDone?: boolean;
  readonly onOpenConversation: (id: string, title?: string) => void;
  readonly onRename: (id: string, title: string) => void;
}) {
  const t = useT();
  const listName = useTaskListName(assistants, homeId);
  const { rowLine } = useTaskText(listName);
  const actions = useTaskActions(client);
  const suggestionActions = useSuggestionActions(client, onOpenConversation);
  const listRootRef = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState<TaskFilter>(showDone ? "done" : "waiting");
  const [suggestionCard, setSuggestionCard] = useState<string>();
  const [runningOpen, setRunningOpen] = useState(false);
  const [allSuggestions, setAllSuggestions] = useState(false);
  // Someone new, with nothing yet: what will land here, rather than "all caught up".
  const onboarding = useOnboarding(client);
  const firstRun = tasks.length === 0 && Boolean(onboarding?.eligible && !onboarding.dismissed && !onboarding.done.task);

  useEffect(() => {
    if (showDone) setFilter("done");
  }, [showDone]);

  const projects = client.projects;
  const projectTitle = useMemo(() => new Map(projects.map((p) => [p.id, p.title])), [projects]);
  const sessionOf = useMemo(() => new Map(client.conversations.filter((c) => c.kind === "session").map((c) => [c.id, c])), [client.conversations]);
  const sections = useMemo(() => waitingSections(tasks), [tasks]);
  const running = useMemo(() => runningTasks(tasks), [tasks]);
  const parked = useMemo(() => parkedTasks(tasks), [tasks]);
  // The live list has only the last days' finished ones; the others are asked for, a page at a time.
  const history = useInfiniteQuery({
    queryKey: ["task-history"],
    queryFn: ({ pageParam }) =>
      client.request<{ tasks: readonly TaskInfo[]; more: boolean }>("task_history", { limit: DONE_PAGE, ...(pageParam ? { after: pageParam } : {}) }),
    initialPageParam: undefined as { doneAt?: number; id: string } | undefined,
    getNextPageParam: ({ more, tasks: page }) => {
      const last = page.at(-1);
      return more && last ? { doneAt: last.doneAt, id: last.id } : undefined;
    },
    enabled: filter === "done",
  });
  const done = useMemo(() => doneGroups(history.data?.pages.flatMap((page) => tasksFromOlderServer(page.tasks)) ?? [], tasks), [history.data, tasks]);
  // "For you" counts its rows, not the suggestions.
  const forYou = counts.waiting + counts.news;
  // The project (or assistant) a row is filed under is said only when not all of them are in one.
  const manyScopes = useMemo(
    () => new Set(tasks.map((task) => (task.project && projectTitle.has(task.project) ? `p:${task.project}` : `l:${task.list}`))).size > 1,
    [tasks, projectTitle],
  );

  const metaOf = (task: TaskInfo, at = task.updatedAt): string | undefined => {
    const scope = !manyScopes
      ? undefined
      : task.project && projectTitle.has(task.project)
        ? projectTitle.get(task.project)
        : task.list !== homeId
          ? listName(task.list)
          : undefined;
    return [scope, at > 0 ? ago(at) : undefined].filter(Boolean).join(" · ") || undefined;
  };

  const asked = useMemo(() => suggestions.filter((s) => s.asked), [suggestions]);
  const noticed = useMemo(() => suggestions.filter((s) => !s.asked), [suggestions]);
  const whereOf = (s: SuggestionInfo) => (s.project ? projectTitle.get(s.project) : undefined) ?? (s.list !== homeId ? listName(s.list) : undefined);
  const start = (s: SuggestionInfo) => suggestionActions.start(s.id);

  const suggestionMenu = (s: SuggestionInfo): MenuItem[] => [
    { label: t("tasks.suggestion.start"), onSelect: () => void start(s) },
    { label: t("tasks.details"), onSelect: () => setSuggestionCard(s.id) },
    ...(s.asked
      ? [{ label: t("tasks.suggestion.remove"), divider: true, onSelect: () => suggestionActions.dismiss(s.id) }]
      : (["irrelevant", "handled", "later"] as const).map((reason, i) => ({
          label: t(`tasks.suggestion.${reason}`),
          divider: i === 0,
          onSelect: () => suggestionActions.dismiss(s.id, reason),
        }))),
  ];

  const openSuggestion = suggestions.find((s) => s.id === suggestionCard);
  if (suggestionCard && !openSuggestion) setSuggestionCard(undefined);

  function menuOf(task: TaskInfo): MenuItem[] {
    const isDone = task.attention === "done";
    return [
      ...(isDone
        ? [{ label: t("tasks.reopen"), icon: IconArrowCornerUpLeft, onSelect: () => void actions.reopen(task) }]
        : [{ label: t("tasks.markDone"), icon: IconCheckmark1, disabled: sessionBusy(sessionOf.get(task.id)), onSelect: () => void actions.done(task) }]),
      ...(task.attention === "parked" ? [{ label: t("tasks.unpark"), icon: IconEyeOpen, onSelect: () => void actions.unpark(task) }] : []),
      { label: t("tasks.rename"), icon: IconTextEdit, onSelect: () => onRename(task.id, task.title) },
    ];
  }

  /** Linear-style J/K (page-wide) and Up/Down (within the list) traversal across visible task rows. */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (modalIsOpen() || document.querySelector("[data-menu]:not([data-ending-style])")) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable)) return;
      const root = listRootRef.current;
      if (!root) return;
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const key = e.key;
      const isJK = key === "j" || key === "k";
      const isArrow = key === "ArrowDown" || key === "ArrowUp";
      if (!isJK && !isArrow) return;
      if (isArrow && (!active || !root.contains(active))) return;
      if (isJK && active?.closest("aside")) return;
      const rows = Array.from(root.querySelectorAll<HTMLElement>("[data-inbox-row]"));
      if (rows.length === 0) return;
      const current = active ? rows.indexOf(active) : -1;
      e.preventDefault();
      if (key === "ArrowDown" || key === "j") {
        rows[current < 0 ? 0 : Math.min(current + 1, rows.length - 1)]?.focus();
      } else {
        rows[current < 0 ? rows.length - 1 : Math.max(current - 1, 0)]?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const rows = (label: string, items: readonly TaskInfo[], at?: (task: TaskInfo) => number | undefined) => (
    <TaskList label={label}>
      {items.map((task) => {
        const busy = sessionBusy(sessionOf.get(task.id));
        const isDone = task.attention === "done";
        return (
          <TaskRow
            key={task.id}
            task={task}
            second={rowLine(task)}
            who={metaOf(task, at?.(task))}
            menu={menuOf(task)}
            onOpen={() => onOpenConversation(task.id, task.title)}
            onDone={!isDone ? () => void actions.done(task) : undefined}
            doneDisabled={busy}
            doneTooltip={busy ? t("tasks.stopFirst") : t("tasks.markDone")}
            onPark={canPark(task) ? (until, note) => void actions.park(task, until, note) : undefined}
            onUnpark={task.attention === "parked" ? () => void actions.unpark(task) : undefined}
            onReopen={isDone ? () => void actions.reopen(task) : undefined}
          />
        );
      })}
    </TaskList>
  );

  // Small headings only where there is more than one kind of thing to tell apart.
  const headed = sections.length + (asked.length > 0 ? 1 : 0) + (noticed.length > 0 ? 1 : 0) > 1;
  const heading = (title: string, count: number) =>
    headed && (
      <h3 {...stylex.props(styles.heading)}>
        {title}
        <span {...stylex.props(styles.count)}>{count}</span>
      </h3>
    );
  const suggestionRows = (label: string, items: readonly SuggestionInfo[]) => (
    <TaskList label={label}>
      {items.map((s) => (
        <SuggestionRow
          key={s.id}
          suggestion={s}
          who={whereOf(s)}
          menu={suggestionMenu(s)}
          busy={suggestionActions.isBusy(s.id)}
          onOpen={() => setSuggestionCard(s.id)}
          onStart={() => void start(s)}
        />
      ))}
    </TaskList>
  );

  const waiting = (
    <>
      {running.length > 0 && (
        <section {...stylex.props(styles.running)}>
          <button type="button" aria-expanded={runningOpen} onClick={() => setRunningOpen((was) => !was)} {...stylex.props(styles.runningLine)}>
            <Icon icon={runningOpen ? IconChevronDownMedium : IconChevronRightMedium} size={12} className={stylex.props(styles.chevron).className} />
            <span {...stylex.props(styles.runningCount)}>{t("tasks.runningCount", { count: running.length })}</span>
            {!runningOpen && <span {...stylex.props(styles.runningTitles)}>{running.map((task) => task.title).join(" · ")}</span>}
          </button>
          {runningOpen && rows(t("tasks.runningCount", { count: running.length }), running)}
        </section>
      )}
      {sections.length === 0 && suggestions.length === 0 ? (
        firstRun ? (
          <EmptyState bare icon={IconCheckCircle2} title={t("tasks.inboxFirstRun")} text={t("tasks.inboxFirstRunHint")} xstyle={styles.empty} />
        ) : (
          <EmptyState bare icon={IconCheckCircle2} title={t("tasks.inboxEmpty")} text={t("tasks.inboxEmptyHint")} xstyle={styles.empty} />
        )
      ) : (
        <>
          {sections.map((section) => (
            <section key={section.zone} {...stylex.props(headed ? styles.section : styles.sectionPlain)}>
              {heading(t(ZONE_HEADING[section.zone]), section.tasks.length)}
              {rows(t(ZONE_HEADING[section.zone]), section.tasks)}
            </section>
          ))}
          {asked.length > 0 && (
            <section {...stylex.props(headed ? styles.section : styles.sectionPlain)}>
              {heading(t("tasks.section.asked"), asked.length)}
              {suggestionRows(t("tasks.section.asked"), asked)}
            </section>
          )}
          {noticed.length > 0 && (
            <section {...stylex.props(headed ? styles.section : styles.sectionPlain)}>
              {heading(t("tasks.section.suggestions"), noticed.length)}
              {suggestionRows(t("tasks.section.suggestions"), allSuggestions ? noticed : noticed.slice(0, SUGGESTIONS_SHOWN))}
              {noticed.length > SUGGESTIONS_SHOWN && !allSuggestions && (
                <button type="button" onClick={() => setAllSuggestions(true)} {...stylex.props(styles.more)}>
                  {t("tasks.moreSuggestions", { count: noticed.length - SUGGESTIONS_SHOWN })}
                </button>
              )}
            </section>
          )}
        </>
      )}
    </>
  );

  return (
    <div ref={listRootRef} {...stylex.props(settingsStyles.body)}>
      <div {...stylex.props(settingsStyles.inner)}>
        <div {...stylex.props(styles.header)}>
          <h2 {...stylex.props(settingsStyles.pageHeadTitle)}>{t("tasks.title")}</h2>
          <SegmentedControl<TaskFilter>
            variant="underline"
            kind="tabs"
            size="md"
            aria-label={t("tasks.title")}
            value={filter}
            onChange={setFilter}
            options={[
              { value: "waiting", label: t("tasks.tab.waiting"), count: forYou > 0 ? forYou : undefined },
              { value: "parked", label: t("tasks.tab.parked"), count: parked.length > 0 ? parked.length : undefined },
              { value: "done", label: t("tasks.tab.done") },
            ]}
          />
        </div>

        {filter === "waiting" && waiting}

        {filter === "parked" &&
          (parked.length === 0 ? (
            <EmptyState bare icon={IconCheckCircle2} title={t("tasks.parkedEmpty")} text={t("tasks.parkedEmptyHint")} xstyle={styles.empty} />
          ) : (
            <section {...stylex.props(styles.sectionPlain)}>{rows(t("tasks.tab.parked"), parked)}</section>
          ))}

        {filter === "done" &&
          (done.length > 0 ? (
            <>
              {done.map((group) => (
                <section key={group.span} {...stylex.props(styles.section)}>
                  <h3 {...stylex.props(styles.heading)}>{t(DONE_HEADING[group.span])}</h3>
                  {rows(t(DONE_HEADING[group.span]), group.tasks, (task) => task.doneAt)}
                </section>
              ))}
              {history.hasNextPage && (
                <Button size="sm" variant="ghost" loading={history.isFetchingNextPage} xstyle={styles.olderDone} onClick={() => void history.fetchNextPage()}>
                  {t("tasks.done.more")}
                </Button>
              )}
            </>
          ) : history.isPending ? null : history.isError ? (
            <EmptyState bare icon={IconCheckCircle2} title={t("tasks.done.failed")} text={history.error.message} xstyle={styles.empty} />
          ) : (
            <EmptyState bare icon={IconCheckCircle2} title={t("tasks.doneEmpty")} xstyle={styles.empty} />
          ))}
      </div>
      <SuggestionCardDialog
        suggestion={openSuggestion}
        where={openSuggestion && whereOf(openSuggestion)}
        busy={Boolean(openSuggestion && suggestionActions.isBusy(openSuggestion.id))}
        onClose={() => setSuggestionCard(undefined)}
        onStart={(s) => void start(s)}
        onDismiss={(s, reason) => suggestionActions.dismiss(s.id, reason)}
      />
    </div>
  );
}

const styles = stylex.create({
  header: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
  },
  empty: { marginTop: 48 },
  olderDone: { marginTop: 8, marginInlineStart: -8 },
  section: { marginTop: 22 },
  sectionPlain: { marginTop: 14 },
  heading: {
    display: "flex",
    alignItems: "baseline",
    gap: 6,
    marginTop: 0,
    marginBottom: 4,
    marginInline: 0,
    paddingInline: 0,
    color: colors.muted,
    fontSize: 12.5,
    fontWeight: 500,
    lineHeight: "20px",
  },
  count: { color: colors.muted, fontSize: 12, fontWeight: 400, fontVariantNumeric: "tabular-nums" },
  running: { marginTop: 14 },
  // One quiet line: how many run and which; the rows only once it is opened.
  runningLine: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    width: "calc(100% + 24px)",
    minWidth: 0,
    minHeight: 30,
    marginInline: -12,
    paddingInline: 12,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    color: colors.muted,
    font: "inherit",
    fontSize: 12.5,
    textAlign: "start",
    outline: { default: null, ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: -2,
    transitionProperty: "background-color",
    transitionDuration: motion.fast,
  },
  chevron: { flex: "none", color: colors.hint },
  runningCount: { flex: "none", color: colors.text, fontWeight: 500 },
  runningTitles: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  more: {
    marginTop: 4,
    paddingBlock: 4,
    paddingInline: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    borderRadius: radii.sm,
    color: { default: colors.muted, ":hover": colors.ink },
    font: "inherit",
    fontSize: 12.5,
    outline: { default: null, ":focus-visible": `2px solid ${colors.focus}` },
    transitionProperty: "color",
    transitionDuration: motion.fast,
  },
});
