// The "For you" page is a list: across projects, what waits on the
// person now (stuck on you, your turn, new replies) under one line of what runs, then suggestions; what is set aside;
// what is done. Every task is also in the sidebar, by project, which is where all of them are.
import * as stylex from "@stylexjs/stylex";
import { useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "@/components/ui/EmptyState";
import type { MenuItem } from "@/components/ui/Menu";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import {
  IconArchive,
  IconArrowCornerUpLeft,
  IconCheckCircle2,
  IconCheckmark1,
  IconChevronDownMedium,
  IconChevronRightMedium,
  IconEyeOpen,
  IconPencil,
  IconRobot2,
  IconTrashCan,
  IconUser,
} from "@/icons/central";
import { colors, motion, radii } from "@/theme/tokens.stylex";
import type { SuggestionInfo, TaskInfo } from "../../../../../src/protocol.ts";
import type { AssistantInfo, GookoClient } from "../../client.ts";
import { modalIsOpen } from "../../components/focusTrap.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { ago } from "../../time.ts";
import { settingsStyles } from "../settings/settings.styles.ts";
import { useOnboarding } from "../setup/useOnboarding.ts";
import { type DismissReason, SuggestionCardDialog } from "./SuggestionCardDialog.tsx";
import { SuggestionRow } from "./SuggestionRow.tsx";
import { TaskCardDialog } from "./TaskCardDialog.tsx";
import { TaskList, TaskRow } from "./TaskRow.tsx";
import { sessionBusy } from "./taskFinish.ts";
import {
  canPark,
  doneTasks,
  filterCounts,
  parkedTasks,
  runningTasks,
  SUGGESTIONS_SHOWN,
  type TaskFilter,
  type WaitingZone,
  waitingSections,
} from "./taskList.ts";
import { useSuggestionActions, useTaskActions, useTaskListName, useTaskText } from "./taskText.ts";

const ZONE_HEADING = { blocked: "tasks.section.blocked", yours: "tasks.section.yours", news: "tasks.section.news" } as const satisfies Record<
  WaitingZone,
  string
>;

export function TasksPage({
  client,
  tasks,
  suggestions,
  assistants,
  homeId,
  openTask,
  showDone,
  onOpenTask,
  onOpenConversation,
  onCleanUp,
}: {
  readonly client: GookoClient;
  readonly tasks: readonly TaskInfo[];
  /** What scheduled tasks and assistants hung out for the person to pick up or leave. */
  readonly suggestions: readonly SuggestionInfo[];
  readonly assistants: readonly AssistantInfo[];
  /** The person's own Gooko: the list a task goes on unless an assistant is picked. */
  readonly homeId: string;
  /** The task whose card is open (the sidebar opens a task with no session this way). */
  readonly openTask?: string;
  /** Came here for what is done: selects the Done filter. */
  readonly showDone?: boolean;
  readonly onOpenTask: (id: string | undefined) => void;
  readonly onOpenConversation: (id: string) => void;
  /** Archives a done task's session now, asked first (the server would in time). */
  readonly onCleanUp: (sessionId: string) => void;
}) {
  const t = useT();
  const listName = useTaskListName(assistants, homeId);
  const { rowLine } = useTaskText(listName);
  const actions = useTaskActions(client);
  const suggestionActions = useSuggestionActions(client);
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
  const sessionOf = useMemo(
    () => new Map(client.conversations.filter((c) => c.kind === "session" && c.setup !== "archived").map((c) => [c.id, c])),
    [client.conversations],
  );
  const sections = useMemo(() => waitingSections(tasks), [tasks]);
  const running = useMemo(() => runningTasks(tasks), [tasks]);
  const parked = useMemo(() => parkedTasks(tasks), [tasks]);
  const done = useMemo(() => doneTasks(tasks), [tasks]);
  const counts = useMemo(() => filterCounts(tasks), [tasks]);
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

  const whoOfSuggestion = (list: string) => (list !== homeId ? listName(list) : undefined);
  const accept = (suggestion: SuggestionInfo, start: boolean) => suggestionActions.accept(suggestion.id, start);
  const dismiss = (suggestion: SuggestionInfo, reason: DismissReason) => suggestionActions.dismissWithToast(suggestion.id, reason);

  const suggestionMenu = (suggestion: SuggestionInfo): MenuItem[] => [
    { label: t("tasks.suggestion.start"), onSelect: () => suggestionActions.acceptWithToast(suggestion.id, true) },
    { label: t("tasks.details"), onSelect: () => setSuggestionCard(suggestion.id) },
    { label: t("tasks.suggestion.irrelevant"), divider: true, onSelect: () => dismiss(suggestion, "irrelevant") },
    { label: t("tasks.suggestion.handled"), onSelect: () => dismiss(suggestion, "handled") },
    { label: t("tasks.suggestion.later"), onSelect: () => dismiss(suggestion, "later") },
  ];

  const openSuggestion = suggestions.find((s) => s.id === suggestionCard);
  if (suggestionCard && !openSuggestion) setSuggestionCard(undefined);

  function open(task: TaskInfo) {
    if (task.sessionId && sessionOf.has(task.sessionId)) onOpenConversation(task.sessionId);
    else onOpenTask(task.id);
  }

  function menuOf(task: TaskInfo): MenuItem[] {
    const session = task.sessionId ? sessionOf.get(task.sessionId) : undefined;
    const isDone = task.attention === "done";
    return [
      ...(!isDone ? [{ label: t("tasks.markDone"), icon: IconCheckmark1, disabled: sessionBusy(session), onSelect: () => void actions.done(task) }] : []),
      ...(task.attention === "parked" ? [{ label: t("tasks.unpark"), icon: IconEyeOpen, onSelect: () => void actions.unpark(task) }] : []),
      ...(isDone
        ? [{ label: task.auto ? t("tasks.restore") : t("tasks.reopen"), icon: IconArrowCornerUpLeft, onSelect: () => void actions.reopen(task) }]
        : []),
      ...(session ? [{ label: t("tasks.openSession"), onSelect: () => onOpenConversation(session.id) }] : []),
      { label: t("tasks.details"), icon: IconPencil, onSelect: () => onOpenTask(task.id) },
      ...(!isDone && task.owner === "person"
        ? [{ label: t("tasks.handTo", { name: listName(task.list) }), icon: IconRobot2, onSelect: () => void actions.hand(task, "assistant") }]
        : []),
      ...(!isDone && task.owner === "assistant" ? [{ label: t("tasks.takeBack"), icon: IconUser, onSelect: () => void actions.hand(task, "person") }] : []),
      ...(isDone && session
        ? [{ label: t("tasks.cleanUp"), icon: IconArchive, divider: true, disabled: sessionBusy(session), onSelect: () => onCleanUp(session.id) }]
        : []),
      {
        label: t("tasks.remove"),
        icon: IconTrashCan,
        danger: true,
        divider: !(isDone && session),
        disabled: sessionBusy(session),
        onSelect: () => void actions.remove(task),
      },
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
        const session = task.sessionId ? sessionOf.get(task.sessionId) : undefined;
        const busy = sessionBusy(session);
        const isDone = task.attention === "done";
        return (
          <TaskRow
            key={task.id}
            task={task}
            second={rowLine(task)}
            who={metaOf(task, at?.(task))}
            menu={menuOf(task)}
            onOpen={() => open(task)}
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
  const headed = sections.length + (suggestions.length > 0 ? 1 : 0) > 1;
  const heading = (title: string, count: number) =>
    headed && (
      <h3 {...stylex.props(styles.heading)}>
        {title}
        <span {...stylex.props(styles.count)}>{count}</span>
      </h3>
    );
  const shownSuggestions = allSuggestions ? suggestions : suggestions.slice(0, SUGGESTIONS_SHOWN);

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
          {suggestions.length > 0 && (
            <section {...stylex.props(headed ? styles.section : styles.sectionPlain)}>
              {heading(t("tasks.section.suggestions"), suggestions.length)}
              <TaskList label={t("tasks.section.suggestions")}>
                {shownSuggestions.map((suggestion) => (
                  <SuggestionRow
                    key={suggestion.id}
                    suggestion={suggestion}
                    who={whoOfSuggestion(suggestion.list)}
                    menu={suggestionMenu(suggestion)}
                    onOpen={() => setSuggestionCard(suggestion.id)}
                    onAdd={() => suggestionActions.acceptWithToast(suggestion.id, false)}
                  />
                ))}
              </TaskList>
              {suggestions.length > SUGGESTIONS_SHOWN && !allSuggestions && (
                <button type="button" onClick={() => setAllSuggestions(true)} {...stylex.props(styles.more)}>
                  {t("tasks.moreSuggestions", { count: suggestions.length - SUGGESTIONS_SHOWN })}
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
              { value: "waiting", label: t("tasks.tab.waiting"), count: counts.waiting > 0 ? counts.waiting : undefined },
              { value: "parked", label: t("tasks.tab.parked"), count: counts.parked > 0 ? counts.parked : undefined },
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
          (done.length === 0 ? (
            <EmptyState bare icon={IconCheckCircle2} title={t("tasks.doneEmpty")} xstyle={styles.empty} />
          ) : (
            <section {...stylex.props(styles.sectionPlain)}>{rows(t("tasks.tab.done"), done, (task) => task.doneAt)}</section>
          ))}
      </div>
      <SuggestionCardDialog
        suggestion={openSuggestion}
        listName={listName}
        onClose={() => setSuggestionCard(undefined)}
        onAccept={accept}
        onDismiss={dismiss}
      />
      <TaskCardDialog client={client} taskId={openTask} listName={listName} onClose={() => onOpenTask(undefined)} onOpenSession={onOpenConversation} />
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
