// Pure Codex-style turn-folding and elapsed-duration helpers for finished multi-round assistant turns.
// Kept DOM- and React-free so Node unit tests can exercise every folding and timing edge case directly.
import type { EntryStop } from "../../../src/protocol.ts";

export type RawTurnSegment<TStep, TImage, TFiles> =
  | { readonly kind: "process"; readonly key: string; readonly steps: readonly TStep[]; readonly images?: readonly TImage[] }
  | { readonly kind: "text"; readonly key: string; readonly text: string; readonly files?: TFiles };

export type FoldedStep<TStep, TImage, TFiles> =
  | { readonly kind: "step"; readonly step: TStep }
  | { readonly kind: "narration"; readonly key: string; readonly text: string; readonly files?: TFiles }
  | { readonly kind: "images"; readonly key: string; readonly images: readonly TImage[] };

export interface FoldedTurnView<TStep, TImage, TFiles> {
  /** True when the turn was collapsed into a single summary process bar + optional final text answer. */
  readonly folded: boolean;
  /** Unified chronological timeline shown inside the single collapsed TurnProcess bar when `folded` is true. */
  readonly processTimeline: readonly FoldedStep<TStep, TImage, TFiles>[];
  /** Concluding final text segment (when the turn ended with an assistant answer) or all live segments when unfolded. */
  readonly finalText?: Extract<RawTurnSegment<TStep, TImage, TFiles>, { kind: "text" }>;
}

/**
 * Collapses finished assistant turns (Codex-style) so only one quiet summary process row and the final
 * concluding answer remain visible at rest, while preserving every intermediate thought, tool call,
 * narrator update, and screenshot inside the expandable timeline. The answer shows only the pictures it embeds itself:
 * the tools' pictures are the work's, and stay with the steps that made them.
 *
 * Live streaming turns are never folded so the user can follow progress in real time.
 */
export function foldTurnSegments<TStep, TImage, TFiles>(
  segments: readonly RawTurnSegment<TStep, TImage, TFiles>[],
  streaming: boolean,
): FoldedTurnView<TStep, TImage, TFiles> {
  if (streaming || segments.length === 0) {
    return { folded: false, processTimeline: [] };
  }

  const normalized = segments.filter((seg) => seg.kind === "process" || seg.text.trim().length > 0);
  if (normalized.length === 0) {
    return { folded: false, processTimeline: [] };
  }

  // Pure text answer (no thinking/tool process at all): render as-is.
  if (!normalized.some((seg) => seg.kind === "process")) {
    return { folded: false, processTimeline: [] };
  }

  const last = normalized[normalized.length - 1]!;
  const hasFinalText = last.kind === "text";
  const preFinal = hasFinalText ? normalized.slice(0, -1) : normalized;

  const timeline: FoldedStep<TStep, TImage, TFiles>[] = [];
  for (const seg of preFinal) {
    if (seg.kind === "process") {
      for (const step of seg.steps) {
        timeline.push({ kind: "step", step });
      }
      if (seg.images && seg.images.length > 0) {
        timeline.push({ kind: "images", key: `${seg.key}-imgs`, images: seg.images });
      }
    } else if (seg.text.trim()) {
      timeline.push({ kind: "narration", key: seg.key, text: seg.text, files: seg.files });
    }
  }

  return {
    folded: true,
    processTimeline: timeline,
    finalText: hasFinalText ? last : undefined,
  };
}

/** Converts a folded turn's timeline into flat `ProcessStep` entries for `<TurnProcess>`. */
export function flattenFoldedTimeline<TStep, TImage, TFiles>(
  folded: FoldedTurnView<TStep, TImage, TFiles>,
): (TStep | { kind: "narration"; key: string; text: string; files?: TFiles } | { kind: "images"; key: string; images: readonly TImage[] })[] {
  if (!folded.folded) return [];
  const out: (TStep | { kind: "narration"; key: string; text: string; files?: TFiles } | { kind: "images"; key: string; images: readonly TImage[] })[] = [];
  for (const item of folded.processTimeline) {
    if (item.kind === "step") out.push(item.step);
    else if (item.kind === "narration") out.push({ kind: "narration", key: item.key, text: item.text, files: item.files });
    else if (item.kind === "images" && item.images.length > 0) out.push({ kind: "images", key: item.key, images: item.images });
  }
  return out;
}

const MAX_PRECEDING_TRIGGER_GAP_MS = 15 * 60 * 1000;
const MAX_TURN_DURATION_MS = 24 * 60 * 60 * 1000;

/**
 * Computes elapsed turn duration in milliseconds from stored entry and tool-result timestamps.
 * Uses the immediately preceding trigger (user message or background notice) as start when it is
 * within 15 minutes of the first assistant entry so initial thinking latency is included.
 */
export function computeTurnDurationMs(params: {
  readonly entryTimestamps: readonly number[];
  readonly toolResultTimestamps: readonly number[];
  readonly triggerTimestamp?: number;
  /** Time the turn waited on its person (`ask_user` cards answered in it): not the turn's own. */
  readonly waitedMs?: number;
}): number | undefined {
  const validEntries = params.entryTimestamps.filter((ts) => Number.isFinite(ts) && ts > 0);
  const validResults = params.toolResultTimestamps.filter((ts) => Number.isFinite(ts) && ts > 0);
  if (validEntries.length === 0 && validResults.length === 0) return undefined;

  const firstAssistantTs = validEntries.length > 0 ? Math.min(...validEntries) : Math.min(...validResults);
  const lastTs = Math.max(...validEntries, ...validResults);

  let startTs = firstAssistantTs;
  if (
    typeof params.triggerTimestamp === "number" &&
    Number.isFinite(params.triggerTimestamp) &&
    params.triggerTimestamp > 0 &&
    params.triggerTimestamp <= firstAssistantTs &&
    firstAssistantTs - params.triggerTimestamp <= MAX_PRECEDING_TRIGGER_GAP_MS
  ) {
    startTs = params.triggerTimestamp;
  }

  const diff = lastTs - startTs - (params.waitedMs ?? 0);
  if (!Number.isFinite(diff) || diff < 1000 || diff >= MAX_TURN_DURATION_MS) return undefined;
  return diff;
}

// `Intl.DurationFormat` is in Chromium since 129 and Node since 23; TypeScript's es2024 lib does not declare it yet.
type DurationFormat = { format(duration: { hours?: number; minutes?: number; seconds?: number }): string };
type DurationFormatConstructor = new (locale: string, options: { style: "narrow"; secondsDisplay?: "always" }) => DurationFormat;
const DurationFormatImpl: DurationFormatConstructor | undefined = Reflect.get(Intl, "DurationFormat");
const durationFormats = new Map<string, DurationFormat>();

/**
 * Whole seconds as a short duration in `lang`'s words: "5m 48s", "5分钟48秒", "1h 2m", "0s". Hours drop the seconds;
 * units that are 0 are left out.
 */
export function formatSeconds(totalSec: number, lang: string): string {
  const sec = Math.max(0, Math.round(totalSec));
  const hours = Math.floor(sec / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  const seconds = sec % 60;
  const parts = hours > 0 ? { hours, minutes } : minutes > 0 ? { minutes, seconds } : { seconds };
  if (!DurationFormatImpl) {
    // Not in this runtime: the narrow English form.
    const units = Object.entries(parts).filter(([, value], i) => i === 0 || value > 0);
    return units.map(([unit, value]) => `${value}${unit[0]}`).join(" ");
  }
  // Units that are 0 are left out, which would leave nothing of 0 seconds: that one writes its 0.
  const zero = sec === 0;
  const key = `${lang}|${zero}`;
  let format = durationFormats.get(key);
  if (!format) {
    format = new DurationFormatImpl(lang, zero ? { style: "narrow", secondsDisplay: "always" } : { style: "narrow" });
    durationFormats.set(key, format);
  }
  return format.format(parts);
}

/** Elapsed work as a short duration in `lang`'s words ("5m 48s", "5分钟48秒"), at least a second. */
export function formatTurnDuration(ms: number, lang: string): string {
  return formatSeconds(Math.max(1, Math.round(ms / 1000)), lang);
}

/** Max visible text height (~10 lines at 14px/1.55) for a collapsed long user message, matching iOS's 10-line fold. */
export const USER_MESSAGE_COLLAPSED_HEIGHT = 220;

/** Collapse only when natural height clears the cap by >2 lines, avoiding a toggle that hides less than its own height. */
export const USER_MESSAGE_COLLAPSE_THRESHOLD = USER_MESSAGE_COLLAPSED_HEIGHT + 48;

const MIN_CANDIDATE_CHARS = 140;
const MIN_CANDIDATE_NEWLINES = 8;

/**
 * Fast lower-bound pre-filter so short user bubbles skip DOM measurement and ResizeObserver overhead.
 * Even in a narrow split-view column, text below both thresholds cannot exceed `USER_MESSAGE_COLLAPSE_THRESHOLD`.
 */
export function mightNeedUserMessageCollapse(text: string): boolean {
  if (text.length >= MIN_CANDIDATE_CHARS) return true;
  let newlines = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      newlines += 1;
      if (newlines >= MIN_CANDIDATE_NEWLINES) return true;
    }
  }
  return false;
}

/** True when a user message's rendered text height warrants collapsing behind a "Show all" toggle. */
export function shouldCollapseUserMessageHeight(scrollHeight: number): boolean {
  return Number.isFinite(scrollHeight) && scrollHeight > USER_MESSAGE_COLLAPSE_THRESHOLD;
}

/**
 * One line for a thought: its heading when it opens with one (`**Checking the layout**`), else its first sentence,
 * without Markdown. What a thought row and the live status line say instead of "thought for 2 s".
 */
export function thoughtLine(text: string, max = 80, whole = false): string {
  const heading = /^\s*\*\*([^*\r\n]+)\*\*[ \t]*\r?(?:\n|$)/.exec(text)?.[1];
  const plain = (heading ?? text)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*(?:#{1,6}|[-*+]|\d+\.)[ \t]+/gm, "")
    .replace(/`+|\*\*|~~/g, "")
    .replace(/\s+/g, " ")
    .trim();
  // CJK sentences end in full-width marks with no space after them.
  const end = heading === undefined ? /[.?!]["'”’)]?(?=\s)|[。！？]["'”’）」』]?/.exec(plain) : null;
  // A thought still streaming has a line once its heading or first sentence is complete, not while it is half-typed.
  if (whole && heading === undefined && !end && plain.length < max) return "";
  const line = end ? plain.slice(0, end.index + end[0].length) : plain;
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

interface FoldableThought {
  readonly kind: "thinking";
  readonly key: string;
  readonly text: string;
  readonly streaming?: boolean;
  readonly duration?: number;
}

/**
 * Joins back-to-back thoughts, then hands a finished thought to the tool step it led to (`thought` on that step), so the
 * timeline reads as what was done instead of "thought, step, thought, step". One before narration or the end, and the
 * one streaming now, stay thoughts (the timeline decides how to show them).
 */
export function foldThoughts<T extends { readonly kind: string }>(
  steps: readonly (T | FoldableThought)[],
): (T | FoldableThought | (T & { readonly thought: { readonly text: string; readonly duration?: number } }))[] {
  const joined: (T | FoldableThought)[] = [];
  for (const step of steps) {
    const prev = joined[joined.length - 1];
    if (step.kind === "thinking" && prev?.kind === "thinking" && !(prev as FoldableThought).streaming) {
      const a = prev as FoldableThought;
      const b = step as FoldableThought;
      const duration = a.duration !== undefined || b.duration !== undefined ? (a.duration ?? 0) + (b.duration ?? 0) : undefined;
      joined[joined.length - 1] = { ...b, text: `${a.text.trim()}\n\n${b.text.trim()}`, ...(duration !== undefined ? { duration } : {}) };
    } else {
      joined.push(step);
    }
  }
  const out: (T | FoldableThought | (T & { readonly thought: { readonly text: string; readonly duration?: number } }))[] = [];
  for (let i = 0; i < joined.length; i++) {
    const step = joined[i]!;
    const next = joined[i + 1];
    if (step.kind === "thinking" && next?.kind === "tool") {
      const thought = step as FoldableThought;
      if (!thought.streaming) {
        out.push({ ...(next as T), thought: { text: thought.text.trim(), ...(thought.duration !== undefined ? { duration: thought.duration } : {}) } });
        i += 1;
        continue;
      }
    }
    out.push(step);
  }
  return out;
}

/** A thought handed to the narration written right after it. */
export interface NarrationThought {
  readonly key: string;
  readonly text: string;
  readonly duration?: number;
}

/**
 * Hands a finished thought to the narration right after it (`thought` on that narration): the narration says much the
 * same in the open, so the thought is a quiet link on it instead of a row of its own. Only ever applied to a settled
 * timeline (narration is in one only once the turn folds), so no row comes or goes while it streams.
 */
export function attachThoughtsToNarration<T extends { readonly kind: string }>(
  steps: readonly (T | FoldableThought)[],
): (T | FoldableThought | (T & { readonly thought: NarrationThought }))[] {
  const out: (T | FoldableThought | (T & { readonly thought: NarrationThought }))[] = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    const next = steps[i + 1];
    if (step.kind === "thinking" && next?.kind === "narration") {
      const thought = step as FoldableThought;
      const text = thought.text.trim();
      if (!thought.streaming && text) {
        out.push({ ...(next as T), thought: { key: thought.key, text, ...(thought.duration !== undefined ? { duration: thought.duration } : {}) } });
        i += 1;
        continue;
      }
    }
    out.push(step);
  }
  return out;
}

/** What a long tool text shows before it is opened whole. */
export interface TextPreview {
  readonly text: string;
  /** Whole lines left out (0 when only a long line was cut). */
  readonly hiddenLines: number;
  readonly cut: boolean;
}

/**
 * The first lines of a long tool text, or the last (a command's output, where its result is), and no more than `chars`
 * characters of them: a preview at a fixed size, opened whole in place instead of scrolling inside a box.
 */
export function previewText(text: string, lines: number, chars: number, from: "head" | "tail"): TextPreview {
  const all = text.trimEnd().split("\n");
  // One line more than the preview shows whole: the control would take the line it hides.
  const picked = all.length <= lines + 1 ? all : from === "head" ? all.slice(0, lines) : all.slice(-lines);
  let shown = picked.join("\n");
  let cut = picked.length < all.length;
  let kept = picked.length;
  if (shown.length > chars) {
    // Not between the two halves of a character outside the BMP (an emoji).
    let at = from === "head" ? chars : shown.length - chars;
    if (/[\uDC00-\uDFFF]/.test(shown[at] ?? "")) at += from === "head" ? -1 : 1;
    shown = from === "head" ? `${shown.slice(0, at)}…` : `…${shown.slice(at)}`;
    kept = shown.split("\n").length;
    cut = true;
  }
  return { text: cut ? shown : text.trimEnd(), hiddenLines: all.length - kept, cut };
}

export type TurnStop = EntryStop | { readonly kind: "cut" };

/**
 * Resolves how a turn's last assistant entry ended: server-projected `EntryStop` (`aborted`/`length`/`error`),
 * or `"cut"` when the entry expected tool results that never arrived after streaming ended.
 */
export function resolveTurnStop(stop: EntryStop | undefined, expectingTools: boolean | undefined, unanswered: boolean): TurnStop | undefined {
  if (stop) return stop;
  return expectingTools && unanswered ? { kind: "cut" } : undefined;
}
