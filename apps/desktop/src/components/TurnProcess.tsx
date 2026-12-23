// Unified, Codex-style collapsible process bar for an assistant turn:
// collapses finished thinking, tool calls, intermediate narration, and intermediate screenshots into one quiet row
// ("已处理 5 分 48 秒 >"), expanding cleanly into a chronological timeline on click.

import * as stylex from "@stylexjs/stylex";
import { createContext, Fragment, memo, type ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { IconChevronRightMedium } from "@/icons/central";
import { turnHeadMarker } from "@/theme/markers.stylex";
import type { RunningToolActivity } from "../../../../src/shared/tool-step.ts";
import type { GookoClient } from "../client.ts";
import { useClock } from "../clock.ts";
import { language, type PlainMessageKey, useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { processStatus, statusSlot, toolTailLine } from "../processStatus.ts";
import { groupStepRuns, type NestedCall, visibleSteps } from "../toolSummary.ts";
import type { ProcessStep } from "../turnAssembly.ts";
import { attachThoughtsToNarration, foldThoughts, formatTurnDuration, previewText, thoughtLine } from "../turnFolding.ts";
import { usePersistedOpen } from "../views/conversation/expandState.tsx";
import { TriggerDetailContent } from "../views/conversation/systemTriggers.tsx";
import { ToolImageStrip } from "../views/conversation/ToolImageStrip.tsx";
import { anyFailed, triggerWords, turnLines } from "../views/conversation/triggerWords.ts";
import { CopyButton } from "./CopyButton.tsx";
import { Markdown } from "./Markdown.tsx";
import { labelText, listedTarget, type StepNames, stepText } from "./stepWords.ts";
import { turnProcessStyles as styles } from "./turnProcess.styles.ts";

/** Gooko's working mark: a 3×3 grid that breathes corner to corner. */
const PIXEL_DELAYS = [0, 120, 240, 120, 240, 360, 240, 360, 480];

export type { ProcessImage, ProcessStep } from "../turnAssembly.ts";

const RUNNING_ACTIVITY_KEY: Record<Exclude<RunningToolActivity, "generic">, PlainMessageKey> = {
  git: "chat.runningActivity.git",
  github: "chat.runningActivity.github",
  test: "chat.runningActivity.test",
  build: "chat.runningActivity.build",
  network: "chat.runningActivity.network",
  script: "chat.runningActivity.script",
  search: "chat.runningActivity.search",
  research: "chat.runningActivity.research",
  read: "chat.runningActivity.read",
  browse: "chat.runningActivity.browse",
  edit: "chat.runningActivity.edit",
  command: "chat.runningActivity.command",
  browser: "chat.runningActivity.browser",
  computer: "chat.runningActivity.computer",
  web: "chat.runningActivity.web",
  session: "chat.runningActivity.session",
  schedule: "chat.runningActivity.schedule",
  task: "chat.runningActivity.task",
  skill: "chat.runningActivity.skill",
  config: "chat.runningActivity.config",
  notify: "chat.runningActivity.notify",
  ask: "chat.runningActivity.ask",
};

export const TurnProcess = memo(function TurnProcess({
  steps,
  durationMs,
  client,
  active: forceActive = false,
  activeLabel,
  autoOpen = false,
  manualOpen,
  segmentKey,
  onManualOpenChange,
  startedAt,
  stopped,
  scopeKey,
}: {
  steps: readonly ProcessStep[];
  durationMs?: number;
  client?: GookoClient;
  active?: boolean;
  activeLabel?: string;
  /** Automatically opens the live timeline while actively working and collapses smoothly once final prose streams or the turn settles. */
  autoOpen?: boolean;
  /** Optional externally managed manual toggle so user expansion survives streaming -> settled transitions. */
  manualOpen?: boolean;
  segmentKey?: string;
  onManualOpenChange?: (open: boolean, segmentKey?: string) => void;
  /** When the live turn began (the owner's message): the head counts up from it. */
  startedAt?: number;
  /** The turn did not finish (stopped, cut off, length limit): said after the duration; the latest one opens on its last steps. */
  stopped?: { kind: "aborted" | "cut" | "length"; latest: boolean };
  /** Turn-scoped prefix for persisting nested tool/thought disclosure state across remounts. */
  scopeKey?: string;
}) {
  const t = useT();
  const triggerSteps = steps.filter((s): s is Extract<ProcessStep, { kind: "trigger" }> => s.kind === "trigger");
  const hasOtherSteps = steps.length > triggerSteps.length;
  const triggerLines = turnLines(triggerSteps.map((s) => s.trigger));
  const triggerFailed = anyFailed(triggerLines);
  const triggerPrefix = triggerWords(triggerLines, t);
  const thinkingCount = steps.reduce((n, s) => n + (s.kind === "thinking" ? 1 : 0), 0);
  const toolSteps = steps.filter((s): s is Extract<ProcessStep, { kind: "tool" }> => s.kind === "tool");
  const liveThinking = steps.some((s) => s.kind === "thinking" && s.streaming);
  const runningTools = toolSteps.filter((s) => s.status === "running");
  const active = forceActive || liveThinking || runningTools.length > 0;
  const expandable = steps.length > 0;

  // Auto-expands while actively working so users can follow live tool calls & progress;
  // auto-collapses once final text streams or the turn finishes unless the user explicitly toggled it.
  const [localManualOpen, setLocalManualOpen] = useState<boolean | undefined>(undefined);
  const effectiveManualOpen = manualOpen !== undefined ? manualOpen : localManualOpen;
  const setManualOpen = onManualOpenChange ?? setLocalManualOpen;
  const autoOpenStopped = Boolean(stopped?.latest && stopped.kind !== "length");
  const open = expandable && (effectiveManualOpen ?? (autoOpen || autoOpenStopped));
  const liveAutoExpanded = (autoOpen || autoOpenStopped) && effectiveManualOpen === undefined;
  const [everOpened, setEverOpened] = useState(open);
  if (open && !everOpened) setEverOpened(true);

  // Live and not pinned open by the user: the steps grow up to a fixed height, then scroll inside it with faded edges.
  // A turn that stopped half-way opens the same way, on its last steps.
  const windowed = open && liveAutoExpanded;
  // Every open timeline stays within the window's height and scrolls inside it; only the live (or just stopped) one
  // follows its end.
  const capped = open;
  const runs = useMemo(() => {
    const folded = attachThoughtsToNarration(foldThoughts(steps)) as ProcessStep[];
    const shown = visibleSteps(
      folded,
      (step) => step.kind === "tool" && step.status === "success" && !step.thought && !step.images && step.label.minor === true,
    );
    return groupStepRuns(shown, (step) => (step.kind === "tool" && step.status === "success" ? step.label.group : undefined));
  }, [steps]);
  const windowRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [fade, setFade] = useState({ top: false, bottom: false });
  const measure = () => {
    const el = windowRef.current;
    if (!el) return;
    const top = el.scrollTop > 1;
    const bottom = el.scrollHeight - el.clientHeight - el.scrollTop > 1;
    setFade((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }));
  };
  const onWindowScroll = () => {
    const el = windowRef.current;
    if (el) stick.current = el.scrollHeight - el.clientHeight - el.scrollTop < 24;
    measure();
  };
  const [now, setNow] = useState(() => Date.now());
  const tailCount = runningTools.reduce((n, step) => n + (toolTailLine(step, now) ? 1 : 0), 0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows new steps, streamed text and output lines
  useLayoutEffect(() => {
    const el = windowRef.current;
    if (!el || !capped) return;
    if (windowed && stick.current) el.scrollTop = el.scrollHeight;
    measure();
  }, [steps, windowed, capped, tailCount]);
  // Installed once per open window, not per streamed token. A picture loading keeps a followed window at its end; a
  // step opened inside, or the window resized, only changes which edges fade (no jump past what was just opened).
  // biome-ignore lint/correctness/useExhaustiveDependencies: measure reads the ref; reinstalled when the window changes
  useEffect(() => {
    const el = windowRef.current;
    if (!el || !capped) return;
    let frame = 0;
    const later = (follow: boolean) => () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (follow && windowed && stick.current) el.scrollTop = el.scrollHeight;
        measure();
      });
    };
    const onLoad = later(true);
    const observer = new MutationObserver(later(false));
    observer.observe(el, { childList: true, subtree: true });
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(later(false));
    resize?.observe(el);
    el.addEventListener("load", onLoad, true);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      resize?.disconnect();
      el.removeEventListener("load", onLoad, true);
    };
  }, [windowed, capped]);

  const ticking = active && startedAt !== undefined && !activeLabel;
  const liveThought = steps.find((s): s is Extract<ProcessStep, { kind: "thinking" }> => s.kind === "thinking" && s.streaming === true);
  const thoughtSince = liveThought?.startedAt;
  // Also ticks while a tool runs: its output line appears once it has run for a second, new output or not.
  const toolRunning = runningTools.length > 0;
  useEffect(() => {
    if (!ticking && thoughtSince === undefined && !toolRunning) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking, thoughtSince, toolRunning]);
  const elapsed = ticking && startedAt !== undefined ? now - startedAt : 0;

  // The line under the window: what is being thought or worked on. A compaction label or stopped note stands alone.
  const said = processStatus(steps, active, now, activeLabel !== undefined || stopped !== undefined);
  const status =
    said?.kind === "thought"
      ? said.text
      : said?.kind === "thinking"
        ? said.forMs !== undefined
          ? t("chat.step.thinkingFor", { duration: formatTurnDuration(said.forMs, language()) })
          : t("chat.step.thinking")
        : undefined;

  let label: string;
  if (ticking && elapsed >= 1000 && elapsed < 86_400_000) {
    label = t("chat.workingFor", { duration: formatTurnDuration(elapsed, language()) });
  } else if (windowed && (runningTools.length > 0 || liveThinking)) {
    label = activeLabel ?? t("chat.working");
  } else if (runningTools.length === 1) {
    const running = runningTools[0]!;
    const activity = running.label.activity;
    label = activity === "generic" ? t("chat.runningTool", { name: running.name }) : t(RUNNING_ACTIVITY_KEY[activity]);
  } else if (runningTools.length > 1) {
    label = t("chat.usingTools");
  } else if (liveThinking || forceActive) {
    label = activeLabel ?? t("chat.working");
  } else if (triggerSteps.length > 0 && !hasOtherSteps) {
    label =
      typeof durationMs === "number" && durationMs >= 1000
        ? `${triggerPrefix} · ${t("chat.workedFor", { duration: formatTurnDuration(durationMs, language()) })}`
        : triggerPrefix;
  } else if (typeof durationMs === "number" && durationMs >= 1000) {
    label = t("chat.workedFor", { duration: formatTurnDuration(durationMs, language()) });
  } else if (thinkingCount > 0 && toolSteps.length > 0) {
    label = t("chat.processBoth", { count: toolSteps.length });
  } else if (toolSteps.length > 0) {
    label = t("chat.processTools", { count: toolSteps.length });
  } else {
    label = t("chat.thought");
  }
  if (triggerPrefix && (active || hasOtherSteps)) {
    label = `${triggerPrefix} · ${label}`;
  }

  // The pictures the tools made are under their rows, live and settled alike: folded, the head says they are there.
  const imageCount = toolSteps.reduce((n, s) => n + (s.images?.length ?? 0), 0);
  if (imageCount > 0 && !active) label = `${label} · ${t("chat.processImages", { count: imageCount })}`;
  // A turn that did not finish says so after its head; the latest one says it in the line under it instead.
  if (stopped && !stopped.latest && !active) {
    const key = stopped.kind === "aborted" ? "chat.stoppedShort" : stopped.kind === "length" ? "chat.truncatedShort" : "chat.cutShort";
    label = `${label} · ${t(key)}`;
  }

  return (
    <div {...stylex.props(styles.root)} data-active={active || undefined}>
      <button
        type="button"
        {...stylex.props(styles.head, !expandable && styles.headStatic, turnHeadMarker)}
        aria-expanded={expandable ? open : undefined}
        disabled={!expandable}
        onClick={() => expandable && setManualOpen(!open, segmentKey)}
      >
        {active && (
          <span {...stylex.props(styles.thinkingMark)} aria-hidden="true">
            {PIXEL_DELAYS.map((delay, i) => (
              <i key={i} {...stylex.props(styles.thinkingPixel, styles.thinkingPixelDelay(delay))} />
            ))}
          </span>
        )}
        {!active && triggerFailed && <span {...stylex.props(styles.triggerDotDanger)} aria-hidden="true" />}
        <span {...stylex.props(styles.label, active && styles.labelActive)}>{label}</span>
        <Icon
          icon={IconChevronRightMedium}
          size={12}
          className={stylex.props(styles.chevron, !expandable && styles.chevronHidden, open && styles.chevronOpen).className}
        />
      </button>
      <div {...stylex.props(styles.body, open && styles.bodyOpen)} data-open={open ? "true" : "false"} inert={!open}>
        <div {...stylex.props(styles.clip)}>
          {everOpened && (
            <div
              ref={windowRef}
              onScroll={onWindowScroll}
              {...stylex.props(styles.timeline, capped && styles.window, capped && styles.windowFade(fade.top, fade.bottom))}
            >
              {runs.map((run, index) => {
                const step = run.items[0]!;
                if (step.kind === "trigger") {
                  // Its detail stands open only in a settled turn: live, it would fold to a row as soon as a step follows.
                  if (!active && !hasOtherSteps && triggerSteps.length === 1) {
                    return <TriggerDetailContent key={step.key} body={step.trigger.body} details={step.trigger.details} client={client} />;
                  }
                  return <TriggerRow key={step.key} step={step} client={client} scopeKey={scopeKey} />;
                }
                if (step.kind === "thinking") {
                  // A live thought, or the one the next step is being written after, is told by the status line: as a
                  // row it would turn into that step's row in place the moment the step arrives.
                  if (step.streaming || (active && index === runs.length - 1)) return null;
                  return <ThoughtRow key={step.key} stepKey={step.key} scopeKey={scopeKey} text={step.text.trim()} />;
                }
                if (step.kind === "narration") return <NarrationStep key={step.key} step={step} client={client} scopeKey={scopeKey} />;
                const tools = run.items as readonly ToolStep[];
                const images = tools.flatMap((tool) => tool.images ?? []);
                return (
                  <Fragment key={step.key}>
                    {tools.length > 1 ? (
                      <MergedRow steps={tools} scopeKey={scopeKey} />
                    ) : (
                      <ToolRow step={step} scopeKey={scopeKey} now={step.status === "running" ? now : undefined} />
                    )}
                    {client && images.length > 0 && (
                      <ToolImageStrip images={images} client={client} stateKey={scopedPersistKey(scopeKey, "images", step.key)} xstyle={styles.images} />
                    )}
                  </Fragment>
                );
              })}
            </div>
          )}
        </div>
      </div>
      {statusSlot(active, open, steps) && <div {...stylex.props(styles.status)}>{status}</div>}
    </div>
  );
});

type ToolStep = Extract<ProcessStep, { kind: "tool" }>;
const INPUT_LINES = 4;
const INPUT_CHARS = 300;
const OUTPUT_LINES = 10;
const OUTPUT_CHARS = 800;
type T = ReturnType<typeof useT>;

function Row({
  text,
  error,
  running,
  thought,
  tail,
  interrupted,
  time,
  open,
  onToggle,
  children,
}: {
  text: string;
  error?: boolean;
  interrupted?: boolean;
  running?: boolean;
  /** Set in italics: what the agent thought, not what it did. */
  thought?: boolean;
  /** Under the row: the last line a running tool printed. */
  tail?: string;
  /** When it ran, shown while the row is hovered (its room is kept, so nothing moves). */
  time?: string;
  open: boolean;
  onToggle: () => void;
  children?: ReactNode;
}) {
  const t = useT();
  return (
    <div>
      <button type="button" {...stylex.props(styles.row, turnHeadMarker)} aria-expanded={open} onClick={onToggle}>
        <span {...stylex.props(styles.rowText, running && styles.rowRunning, thought && styles.rowThought)}>{text}</span>
        {error && <span {...stylex.props(styles.rowTag)}>{t(interrupted ? "chat.step.interrupted" : "chat.step.failed")}</span>}
        <Icon icon={IconChevronRightMedium} size={11} className={stylex.props(styles.rowChevron, open && styles.chevronOpen).className} />
        {time && (
          <span {...stylex.props(styles.rowTime)} aria-hidden="true">
            {time}
          </span>
        )}
      </button>
      {tail && <div {...stylex.props(styles.rowTail)}>{tail}</div>}
      {open && children}
    </div>
  );
}

/** The names the app knows for the ids tools are given (sessions, assistants, projects), for the rows' words. */
export const StepNamesContext = createContext<StepNames>({});

function scopedPersistKey(scopeKey: string | undefined, kind: string, stepKey: string): string | undefined {
  if (!scopeKey || stepKey.startsWith("draft-")) return undefined;
  return `${scopeKey}:${kind}:${stepKey}`;
}

const ToolRowDetail = memo(function ToolRowDetail({ step, scopeKey }: { step: ToolStep; scopeKey?: string }) {
  const t = useT();
  const command = typeof step.args === "object" && step.args && "command" in step.args && typeof step.args.command === "string" ? step.args.command : undefined;
  const input = command ?? (typeof step.args === "string" ? step.args : JSON.stringify(step.args ?? {}, null, 2));
  const output = step.error ?? step.result;
  const meta = [
    output ? t("chat.step.lines", { count: output.trimEnd().split("\n").length }) : undefined,
    typeof step.duration === "number" && step.status !== "running" ? stepDuration(step.duration) : undefined,
  ].filter(Boolean);
  const nested = step.nested;
  const persist = (kind: string) => scopedPersistKey(scopeKey, kind, step.key);
  return (
    <div {...stylex.props(styles.detail)}>
      <div {...stylex.props(styles.detailTitle, styles.detailTitleBar)}>
        <span {...stylex.props(styles.detailTitleText)}>{command ? t("chat.step.command") : `${step.name} · ${t("chat.step.input")}`}</span>
        {command && <CopyButton value={command} label={t("chat.step.copyCommand")} />}
      </div>
      <DetailText text={input} lines={INPUT_LINES} chars={INPUT_CHARS} from="head" persistKey={persist("toolWhole")} />
      {nested && (
        <>
          <div {...stylex.props(styles.detailTitle, styles.detailRule)}>
            {[t("chat.step.calls", { count: nested.calls.length }), nested.complete ? undefined : t("chat.step.callsIncomplete")].filter(Boolean).join(" · ")}
          </div>
          <DetailText
            text={nested.calls.map((call) => nestedCallLine(t, call)).join("\n")}
            lines={OUTPUT_LINES}
            chars={OUTPUT_CHARS}
            from="head"
            output
            persistKey={persist("toolCalls")}
          />
        </>
      )}
      {output ? (
        <>
          <div {...stylex.props(styles.detailTitle, styles.detailTitleBar, styles.detailRule)}>
            <span {...stylex.props(styles.detailTitleText)}>{[t("chat.step.output"), ...meta].join(" · ")}</span>
            <CopyButton value={output} label={t("chat.step.copyOutput")} />
          </div>
          {/* A command's result and an error are at the end of what it printed; anything else reads from the start. */}
          <DetailText
            text={output}
            lines={OUTPUT_LINES}
            chars={OUTPUT_CHARS}
            from={command || step.status === "error" ? "tail" : "head"}
            output
            persistKey={persist("toolOutput")}
          />
        </>
      ) : meta.length > 0 ? (
        <div {...stylex.props(styles.detailTitle, styles.detailRule, styles.detailLast)}>{meta.join(" · ")}</div>
      ) : null}
      {step.thought && <DetailThought thought={step.thought} persistKey={persist("toolThought")} />}
    </div>
  );
});

/**
 * A long input or output at a fixed size, opened whole in place: no box that scrolls inside the timeline's own. The
 * control sits on the side that was left out (after the first lines, before the last), and opening grows the text from
 * where it was clicked, so what is above it stays put.
 */
function DetailText({
  text,
  lines,
  chars,
  from,
  output,
  persistKey,
}: {
  text: string;
  lines: number;
  chars: number;
  from: "head" | "tail";
  output?: boolean;
  persistKey?: string;
}) {
  const t = useT();
  const [whole, setWhole] = usePersistedOpen(persistKey);
  const preview = previewText(text, lines, chars, from);
  const more =
    !whole && preview.cut ? (
      // aria-expanded: the conversation stops following its end for a click on a disclosure, so the text opens in place.
      <button
        type="button"
        {...stylex.props(styles.detailMore, from === "tail" && styles.detailMoreBefore)}
        aria-expanded={false}
        onClick={() => setWhole(true)}
      >
        {preview.hiddenLines === 0
          ? t("chat.step.showAll")
          : from === "tail"
            ? t("chat.step.earlierLines", { count: preview.hiddenLines })
            : t("chat.step.moreLines", { count: preview.hiddenLines })}
      </button>
    ) : null;
  return (
    <>
      {from === "tail" && more}
      <pre {...stylex.props(styles.detailCode, output && styles.detailOutput, more !== null && from === "head" && styles.detailCodeCut)}>
        {whole || !preview.cut ? text.trimEnd() : preview.text}
      </pre>
      {from === "head" && more}
    </>
  );
}

/** The thought that led to a call: last in its details and closed, so the command and what it printed come first. */
function DetailThought({ thought, persistKey }: { thought: { text: string; duration?: number }; persistKey?: string }) {
  const t = useT();
  const [open, setOpen] = usePersistedOpen(persistKey);
  return (
    <>
      <button
        type="button"
        {...stylex.props(styles.detailTitle, styles.detailRule, styles.detailToggle, !open && styles.detailLast, turnHeadMarker)}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {thoughtLabel(t, thought.duration)}
        <Icon icon={IconChevronRightMedium} size={10} className={stylex.props(styles.rowChevron, open && styles.chevronOpen).className} />
      </button>
      {open && <div {...stylex.props(styles.thought, styles.detailThought)}>{thought.text}</div>}
    </>
  );
}

function stepDuration(ms: number): string {
  return ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : formatTurnDuration(ms, language());
}

const NESTED_MARK: Record<NestedCall["status"], string> = { ok: "✓", error: "✗", unfinished: "…" };

/** One call a tool made, as Pi's HTML export lists it: status, name, arguments, time, and the error under it. */
function nestedCallLine(t: T, call: NestedCall): string {
  const args = call.summary ? call.summary : call.argumentsBytes !== undefined ? t("chat.step.argsOmitted", { size: call.argumentsBytes }) : "";
  const head = [NESTED_MARK[call.status] ?? "?", call.name, args, call.durationMs !== undefined ? stepDuration(call.durationMs) : ""].filter(Boolean).join(" ");
  return call.error ? `${head}\n    ${call.error.split("\n").join("\n    ")}` : head;
}

const ToolRow = memo(function ToolRow({ step, scopeKey, now }: { step: ToolStep; scopeKey?: string; now?: number }) {
  const t = useT();
  const clock = useClock();
  const names = useContext(StepNamesContext);
  const [open, setOpen] = usePersistedOpen(scopedPersistKey(scopeKey, "tool", step.key));
  return (
    <Row
      text={labelText(t, step.label, step.status === "running", names) || step.name}
      error={step.status === "error"}
      interrupted={step.interrupted}
      running={step.status === "running"}
      tail={now === undefined ? undefined : toolTailLine(step, now)}
      time={step.status !== "running" && step.startedAt !== undefined ? clock.time(step.startedAt) : undefined}
      open={open}
      onToggle={() => setOpen(!open)}
    >
      {open ? <ToolRowDetail step={step} scopeKey={scopeKey} /> : null}
    </Row>
  );
});

/** Adjacent reads, searches or listings as one row; opened, each call is its own row. */
const MergedRow = memo(function MergedRow({ steps, scopeKey }: { steps: readonly ToolStep[]; scopeKey?: string }) {
  const t = useT();
  const [open, setOpen] = usePersistedOpen(steps[0] ? scopedPersistKey(scopeKey, "merged", steps[0].key) : undefined);
  const labels = steps.map((step) => step.label);
  const targets = labels.map((label) => listedTarget(t, label)).filter(Boolean);
  return (
    <Row text={stepText(t, labels[0]!.verb, targets.join(t("common.listJoin")))} open={open} onToggle={() => setOpen(!open)}>
      {open ? (
        <div {...stylex.props(styles.nested)}>
          {steps.map((step) => (
            <ToolRow key={step.key} step={step} scopeKey={scopeKey} />
          ))}
        </div>
      ) : null}
    </Row>
  );
});

type NarrationStepData = Extract<ProcessStep, { kind: "narration" }>;

/**
 * What the agent said between steps. The thought it was written after is a quiet link at the end of its first line
 * (floated, so it takes no line of its own and nothing moves), opening the whole thought under the narration.
 */
const NarrationStep = memo(function NarrationStep({ step, client, scopeKey }: { step: NarrationStepData; client?: GookoClient; scopeKey?: string }) {
  const t = useT();
  const thought = step.thought;
  // A code block or table first would sit beside the float for its whole height: then the link takes its own line.
  const blockFirst = /^\s*(```|~~~|\|)/.test(step.text);
  // The same key the thought's own row used, so one opened before stays open.
  const [open, setOpen] = usePersistedOpen(thought ? scopedPersistKey(scopeKey, "thought", thought.key) : undefined);
  return (
    <div {...stylex.props(styles.narration)}>
      {thought && (
        <button
          type="button"
          {...stylex.props(styles.narrationThought, blockFirst && styles.narrationThoughtLine, turnHeadMarker)}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {thoughtLabel(t, thought.duration)}
          <Icon icon={IconChevronRightMedium} size={10} className={stylex.props(styles.rowChevron, open && styles.chevronOpen).className} />
        </button>
      )}
      {client ? (
        <Markdown client={client} files={step.files}>
          {step.text}
        </Markdown>
      ) : (
        step.text
      )}
      {thought && open && <div {...stylex.props(styles.thought, styles.narrationThoughtText)}>{thought.text}</div>}
    </div>
  );
});

function thoughtLabel(t: T, duration: number | undefined): string {
  return duration !== undefined && duration >= 1000
    ? t("chat.step.thoughtFor", { duration: formatTurnDuration(duration, language()) })
    : t("chat.step.thought");
}

/** A thought with nothing of its own to go with (the end, or before a step it was not folded into): what it was about,
 * the whole of it a click away. One before narration is a link on that narration instead. */
const ThoughtRow = memo(function ThoughtRow({ stepKey, scopeKey, text }: { stepKey: string; scopeKey?: string; text: string }) {
  const t = useT();
  const [open, setOpen] = usePersistedOpen(scopedPersistKey(scopeKey, "thought", stepKey));
  return (
    <Row text={thoughtLine(text) || t("chat.step.thought")} thought open={open} onToggle={() => setOpen(!open)}>
      {open ? <div {...stylex.props(styles.thought)}>{text}</div> : null}
    </Row>
  );
});

type TriggerStep = Extract<ProcessStep, { kind: "trigger" }>;

const TriggerRow = memo(function TriggerRow({ step, client, scopeKey }: { step: TriggerStep; client?: GookoClient; scopeKey?: string }) {
  const t = useT();
  const [open, setOpen] = usePersistedOpen(scopedPersistKey(scopeKey, "trigger", step.key));
  return (
    <Row text={triggerWords([step.trigger.line], t)} open={open} onToggle={() => setOpen(!open)}>
      {open ? <TriggerDetailContent body={step.trigger.body} details={step.trigger.details} client={client} /> : null}
    </Row>
  );
});
