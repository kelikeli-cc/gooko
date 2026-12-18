// One routine: its schedule, where results go, what it does, when it runs next (also while paused) and its past runs,
// each opening as a read-only conversation.
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { IconButton } from "@/components/ui/IconButton";
import { DropdownMenu } from "@/components/ui/Menu";
import { Switch } from "@/components/ui/Switch";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowsRepeat, IconDotGrid1x3Horizontal, IconPencil, IconPlay, IconTrashCan } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import type { GookoClient, ScheduleInfo, ScheduleRunInfo, ScheduleRunStatus } from "../../client.ts";
import { Markdown } from "../../components/Markdown.tsx";
import { language } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { formatTurnDuration } from "../../turnFolding.ts";
import { RoutineSecretWarning } from "./RoutineSecretWarning.tsx";
import { routineStyles } from "./routines.styles.ts";
import { markOf, markTone, outcomeTone, type RunEntry, type RunOutcome, type ScheduleItem } from "./schedule.ts";
import { useRoutineText } from "./useRoutineText.ts";

export const runOutcome = (status: ScheduleRunStatus): RunOutcome =>
  status === "running"
    ? "running"
    : status === "notified"
      ? "needs"
      : status === "blocked"
        ? "blocked"
        : status === "error"
          ? "failed"
          : status === "skipped"
            ? "skipped"
            : "done";

function duration(run: ScheduleRunInfo): string | undefined {
  if (!run.finishedAt) return undefined;
  return formatTurnDuration(Math.max(0, run.finishedAt - run.startedAt), language());
}

export function RoutineDetail({
  client,
  item,
  schedule,
  runs,
  runsLoading,
  running,
  targetName,
  onRunNow,
  onToggle,
  onEdit,
  onDelete,
  onOpenRun,
  onChanged,
  onClose,
}: {
  client: GookoClient;
  item: ScheduleItem;
  schedule: ScheduleInfo;
  runs?: readonly ScheduleRunInfo[];
  runsLoading: boolean;
  running: boolean;
  targetName: string;
  onRunNow: () => void;
  onToggle: (enabled: boolean) => void;
  onEdit: () => void;
  onDelete: () => void;
  onOpenRun: (conversationId: string) => void;
  onChanged: () => unknown;
  onClose: () => void;
}) {
  const { t, when, rel, outcome } = useRoutineText();
  const now = Date.now();
  const scriptOnly = !schedule.prompt && Boolean(schedule.precheckScript);
  // A run with no conversation (only a script ran): its stored result, read on demand.
  const [result, setResult] = useState<{ at: number; text?: string } | null>(null);
  const openResult = (run: ScheduleRunInfo) => {
    setResult({ at: run.startedAt });
    client
      .request<{ run: ScheduleRunInfo }>("schedule_run", { run: run.id })
      .then((res) => setResult((prev) => (prev?.at === run.startedAt ? { at: run.startedAt, text: res.run.result ?? res.run.summary ?? "" } : prev)))
      .catch(() => setResult((prev) => (prev?.at === run.startedAt ? { at: run.startedAt, text: run.summary ?? "" } : prev)));
  };

  // Runs newest first; a streak of skipped runs (a precheck saying "nothing new") reads as one line.
  // biome-ignore lint/correctness/useExhaustiveDependencies: openResult only reads the client and sets state
  const history = useMemo<RunEntry[]>(() => {
    const out: RunEntry[] = [];
    let skipped: { first: ScheduleRunInfo; count: number } | undefined;
    const flush = () => {
      if (!skipped) return;
      const { first, count } = skipped;
      const why = first.summary ? ` · ${first.summary}` : "";
      out.push({
        key: `skip-${first.id}`,
        at: first.startedAt,
        outcome: "skipped",
        summary: count > 1 ? `${t("routines.skippedTimes", { count })}${why}` : (first.summary ?? ""),
      });
      skipped = undefined;
    };
    for (const run of runs ?? []) {
      if (run.status === "skipped") {
        skipped = skipped ? { ...skipped, count: skipped.count + 1 } : { first: run, count: 1 };
        continue;
      }
      flush();
      const late = run.scheduledAt !== undefined && run.startedAt - run.scheduledAt > 5 * 60_000;
      const conversationId = run.conversationId;
      out.push({
        key: String(run.id),
        at: run.startedAt,
        outcome: runOutcome(run.status),
        summary: run.summary ?? "",
        duration: duration(run),
        note: run.manual ? t("routines.byHand") : late ? t("routines.catchUp") : undefined,
        onOpen: conversationId ? () => onOpenRun(conversationId) : run.status !== "running" ? () => openResult(run) : undefined,
      });
    }
    flush();
    return out;
  }, [runs, t, onOpenRun]);

  const meta = [
    schedule.delivery === "conversation"
      ? t("routines.metaConversation", { name: targetName })
      : schedule.delivery === "findings"
        ? t("routines.metaFindings")
        : t("routines.metaRecord"),
    schedule.timeSensitive && schedule.delivery !== "record" ? t("routines.timeSensitive") : undefined,
    scriptOnly ? t("routines.metaScript") : undefined,
    t("routines.metaTimeout", { minutes: schedule.timeoutMinutes }),
    schedule.secrets?.length ? t("routines.secretsCount", { count: schedule.secrets.length }) : undefined,
  ]
    .filter(Boolean)
    .join(" · ");

  const upcoming = schedule.upcoming ?? [];

  const promptContent = (
    <div {...stylex.props(routineStyles.promptProse)}>
      <Markdown client={client} disableLinkPreview>
        {scriptOnly ? `\`\`\`bash\n${schedule.precheckScript}\n\`\`\`` : schedule.prompt}
      </Markdown>
    </div>
  );

  return (
    <>
      {result && (
        <Dialog open onOpenChange={(open) => !open && setResult(null)} title={schedule.name} size="md" closeLabel={t("common.close")}>
          {result.text === undefined ? <p>{t("chat.loading")}</p> : <Markdown client={client}>{`\`\`\`\n${result.text}\n\`\`\``}</Markdown>}
        </Dialog>
      )}
      <Dialog open onOpenChange={(open) => !open && onClose()} title={schedule.name} size="md" closeLabel={t("common.close")}>
        {schedule.missingSecrets?.length ? (
          <RoutineSecretWarning client={client} routine={schedule.id} secrets={schedule.missingSecrets} spaced onAllowed={onChanged} />
        ) : null}
        <div {...stylex.props(styles.head)}>
          <span dir="auto" {...stylex.props(styles.sub)}>
            <span aria-hidden="true" {...stylex.props(styles.mark, markTone[markOf(item)])} />
            <Icon icon={IconArrowsRepeat} size={13} />
            {[item.cadence, item.owner].filter(Boolean).join(" · ")}
          </span>
          {schedule.description && (
            <span dir="auto" {...stylex.props(styles.desc)}>
              {schedule.description}
            </span>
          )}
          <span {...stylex.props(styles.meta)}>{meta}</span>
        </div>
        <div {...stylex.props(routineStyles.detailActions)}>
          <Button size="sm" variant="primary" icon={<Icon icon={IconPlay} size={14} />} loading={running} onClick={onRunNow}>
            {running ? t("routines.runningNow") : t("routines.runNow")}
          </Button>
          <Button size="sm" variant="secondary" icon={<Icon icon={IconPencil} size={14} />} onClick={onEdit}>
            {t("routines.edit")}
          </Button>
          <div {...stylex.props(routineStyles.detailEnd)}>
            {schedule.kind !== "manual" && (
              <Switch size="sm" placement="end" label={t("routines.enabled")} checked={schedule.enabled} onCheckedChange={(next) => onToggle(next)} />
            )}
            <DropdownMenu
              align="end"
              aria-label={t("routines.more")}
              items={[{ label: t("routines.delete"), icon: IconTrashCan, danger: true, onSelect: onDelete }]}
              trigger={({ triggerProps }) => (
                <Tooltip content={t("routines.more")}>
                  <IconButton icon={IconDotGrid1x3Horizontal} label={t("routines.more")} title="" {...triggerProps} />
                </Tooltip>
              )}
            />
          </div>
        </div>
        <Section title={scriptOnly ? t("routines.script") : t("routines.whatItDoes")}>
          <PromptFold>{promptContent}</PromptFold>
        </Section>
        {schedule.kind !== "manual" && upcoming.length > 0 && (
          <Section title={t("routines.nextRuns")} note={schedule.enabled ? undefined : t("routines.pausedNext")}>
            <ul {...stylex.props(styles.list)}>
              {upcoming.map((at) => (
                <li key={at} {...stylex.props(styles.item, styles.upcoming)}>
                  <span {...stylex.props(styles.when)}>{when(at, now)}</span>
                  <span {...stylex.props(styles.faint)}>{rel(at, now)}</span>
                </li>
              ))}
            </ul>
          </Section>
        )}
        <Section title={t("routines.lastRuns")}>
          {history.length === 0 ? (
            <p {...stylex.props(styles.empty)}>{runsLoading ? t("chat.loading") : t("routines.historyEmpty")}</p>
          ) : (
            <ul {...stylex.props(styles.list)}>
              {history.map((run) => (
                <li key={run.key} {...stylex.props(styles.item)}>
                  <RunLine run={run} label={outcome(run.outcome)}>
                    <span dir="auto" {...stylex.props(styles.summary)}>
                      {run.summary || outcome(run.outcome)}
                    </span>
                    <span {...stylex.props(styles.faint)}>{[when(run.at, now), run.duration, run.note].filter(Boolean).join(" · ")}</span>
                  </RunLine>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </Dialog>
    </>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section {...stylex.props(styles.section)}>
      <h4 {...stylex.props(styles.label)}>
        {title}
        {note && <span {...stylex.props(styles.labelNote)}>{note}</span>}
      </h4>
      {children}
    </section>
  );
}

function RunLine({ run, label, children }: { run: RunEntry; label: string; children: ReactNode }) {
  const { t } = useRoutineText();
  const inner = (
    <>
      <span {...stylex.props(styles.runText)}>{children}</span>
      <Badge tone={outcomeTone[run.outcome]} dot={run.outcome === "running"} live={run.outcome === "running"}>
        {label}
      </Badge>
    </>
  );
  if (!run.onOpen) return <div {...stylex.props(styles.run)}>{inner}</div>;
  return (
    <button type="button" title={t("routines.openRun")} onClick={run.onOpen} {...stylex.props(styles.run, styles.runButton)}>
      {inner}
    </button>
  );
}

const FOLD = 160;

/** A long prompt shows its first lines, faded out, with a button to show all of it. */
function PromptFold({ children }: { children: ReactNode }) {
  const { t } = useRoutineText();
  const ref = useRef<HTMLQuoteElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setLong(el.scrollHeight > FOLD + 24);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el.firstElementChild ?? el);
    return () => observer.disconnect();
  }, []);
  const folded = long && !open;
  return (
    <div {...stylex.props(styles.promptWrap)}>
      <blockquote ref={ref} dir="auto" {...stylex.props(styles.prompt, folded && styles.promptFolded)}>
        {children}
      </blockquote>
      {long && (
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} {...stylex.props(styles.more)}>
          {open ? t("tool.showLess") : t("tool.showAll")}
        </button>
      )}
    </div>
  );
}

const styles = stylex.create({
  head: { display: "grid", gap: 4, marginBottom: 16 },
  sub: { display: "flex", alignItems: "center", gap: 6, minWidth: 0, color: colors.muted, fontSize: 13, lineHeight: "18px" },
  mark: { flex: "none", width: 8, height: 8, marginRight: 2, borderRadius: 2 },
  desc: { color: colors.text, fontSize: 13, lineHeight: "20px" },
  meta: { color: colors.muted, fontSize: 13, lineHeight: "18px" },
  section: { display: "grid", gap: 8, marginTop: 20 },
  label: { display: "flex", gap: 6, margin: 0, color: colors.muted, fontSize: 13, fontWeight: 500, lineHeight: "18px" },
  labelNote: { color: colors.muted, fontWeight: 400 },
  promptWrap: { display: "grid", justifyItems: "start", gap: 4, minWidth: 0 },
  prompt: {
    width: "100%",
    minWidth: 0,
    margin: 0,
    paddingLeft: 14,
    borderLeftWidth: 2,
    borderLeftStyle: "solid",
    borderLeftColor: colors.line,
    color: colors.text,
    overflow: "hidden",
  },
  promptFolded: {
    maxHeight: FOLD,
    maskImage: "linear-gradient(to bottom, black 70%, transparent)",
  },
  more: {
    paddingBlock: 2,
    paddingInline: 14,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: { default: colors.muted, ":hover": colors.ink },
    fontFamily: "inherit",
    fontSize: 13,
    transitionProperty: "color",
    transitionDuration: "120ms",
  },
  list: {
    display: "grid",
    margin: 0,
    paddingBlock: 4,
    paddingInline: 4,
    listStyle: "none",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.line,
    borderRadius: 12,
  },
  item: {
    borderTopWidth: { default: 1, ":first-child": 0 },
    borderTopStyle: "solid",
    borderTopColor: colors.line,
    marginInline: 12,
  },
  upcoming: { display: "flex", alignItems: "baseline", gap: 12, minHeight: 44, paddingBlock: 12 },
  when: { color: colors.text, fontSize: 14, fontVariantNumeric: "tabular-nums" },
  faint: { color: colors.muted, fontSize: 13, fontVariantNumeric: "tabular-nums" },
  empty: { margin: 0, color: colors.muted, fontSize: 13 },
  run: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    width: "calc(100% + 24px)",
    marginInline: -12,
    paddingBlock: 10,
    paddingInline: 12,
    borderWidth: 0,
    borderRadius: 8,
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
    textAlign: "start",
  },
  runButton: {
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    transitionProperty: "background-color",
    transitionDuration: "120ms",
  },
  runText: { display: "grid", flex: 1, gap: 2, minWidth: 0 },
  summary: { overflow: "hidden", color: colors.text, fontSize: 14, lineHeight: "20px", textOverflow: "ellipsis", whiteSpace: "nowrap" },
});
