// One assistant turn put together from its stored entries, their tool results and what is streaming now: the steps
// (thoughts, tool calls with their state and time), the answer's text, how it stopped, its to-do line. Pure and
// React-free: AssistantTurnItem (views/Conversation.tsx) only calls it, and test/turn-assembly.test.ts runs it over
// test/fixtures/turn-assembly.json, the cases every app's turn must match.

import type { AnswerItem, DraftToolCall, FileObject, LiveDraft, ProjectedEntry } from "../../../src/protocol.ts";
import { latestReceipts, type ToolReceipt } from "../../../src/shared/receipts.ts";
import type { ParsedSystemTrigger } from "../../../src/shared/timeline-events.ts";
import type { ToolStep } from "../../../src/shared/tool-step.ts";
import type { AskQuestion } from "./decisions.ts";
import type { NestedCalls } from "./toolSummary.ts";
import { type NarrationThought, resolveTurnStop, type TurnStop } from "./turnFolding.ts";
import { collectCallImages, shownInAnswer } from "./views/conversation/toolImages.ts";
import type { TriggerTimelineItem } from "./views/conversation/triggerLinking.ts";

type ProjectedAssistantEntry = Extract<ProjectedEntry, { readonly kind: "assistant" }>;
type ProjectedToolResultEntry = Extract<ProjectedEntry, { readonly kind: "tool_result" }>;

export interface ProcessImage {
  readonly key: string;
  readonly file: FileObject;
  readonly source: "inline" | "path";
}

export type ProcessStep =
  | {
      kind: "trigger";
      key: string;
      trigger: ParsedSystemTrigger;
    }
  | {
      kind: "thinking";
      key: string;
      text: string;
      streaming?: boolean;
      /** How long the thinking took, as the server worked it out (`assistant.thinkingMs`). */
      duration?: number;
      /** When the thought now streaming began. */
      startedAt?: number;
    }
  | {
      kind: "narration";
      key: string;
      text: string;
      files?: Readonly<Record<string, FileObject>>;
      /** The thought it was written after (folded onto it, settled turns only). */
      thought?: NarrationThought;
    }
  | {
      kind: "tool";
      key: string;
      id: string;
      name: string;
      args: unknown;
      /** How the row reads, as the server worded it (verb, target, risks…). */
      label: ToolStep;
      status: "running" | "success" | "error";
      result?: string;
      error?: string;
      startedAt?: number;
      duration?: number;
      /** Last line a running tool printed so far. */
      tail?: string;
      /** The thought that led to this call (folded into its row). */
      thought?: { text: string; duration?: number };
      /** Broken off by a stop or a restart rather than failing on its own. */
      interrupted?: boolean;
      /** The calls it made to other tools (a codemode script's), shown in its details. */
      nested?: NestedCalls;
      /** The pictures it made or read, shown under its row (`visibleTurnSegments` takes out what the answer embeds). */
      images?: readonly ProcessImage[];
    };

export type TurnSegment =
  { kind: "process"; key: string; steps: ProcessStep[] } | { kind: "text"; key: string; text: string; files?: Readonly<Record<string, FileObject>> };

/** The tools running now, by call (`runningToolsOf`). */
export type RunningTools = ReadonlyMap<string, DraftToolCall>;

const NO_TOOLS: RunningTools = new Map();

/**
 * The tools running among a draft's parts. `previous` comes back itself while they are the same calls in the same
 * state, so the stored part of a turn is not put together again for every streamed character.
 */
export function runningToolsOf(parts: LiveDraft["parts"] | undefined, previous: RunningTools = NO_TOOLS): RunningTools {
  let next: Map<string, DraftToolCall> | undefined;
  let same = true;
  for (const part of parts ?? []) {
    if (part.type !== "tool_call") continue;
    if (previous.get(part.callId) !== part) same = false;
    next ??= new Map();
    next.set(part.callId, part);
  }
  if (same && (next?.size ?? 0) === previous.size) return previous;
  return next ?? NO_TOOLS;
}

/**
 * A turn's segments as its parts come, in order: steps gather until a text closes them, and a text right after a text
 * joins it. The stored parts go through one, then the draft's parts through another that starts where the stored ones
 * ended (`after`) and leaves what they made as it is: the same rule places what is stored and what is streaming.
 */
class TurnSegments {
  #closed: TurnSegment[];
  #steps: ProcessStep[];
  /** Still the stored turn's own arrays: copied before the first change. */
  #closedShared: boolean;
  #stepsShared: boolean;

  constructor(after?: Pick<TurnBase, "baseSegments" | "trailingSteps">) {
    this.#closed = after?.baseSegments ?? [];
    this.#steps = after?.trailingSteps ?? [];
    this.#closedShared = this.#stepsShared = after !== undefined;
  }

  /** The segments closed so far. */
  get closed(): TurnSegment[] {
    return this.#closed;
  }

  /** The steps after the last text. */
  get steps(): ProcessStep[] {
    return this.#steps;
  }

  step(step: ProcessStep): void {
    if (this.#stepsShared) {
      this.#steps = [...this.#steps];
      this.#stepsShared = false;
    }
    this.#steps.push(step);
  }

  text(text: string, files?: Readonly<Record<string, FileObject>>): void {
    this.#close();
    const prev = this.#closed[this.#closed.length - 1];
    // Keys in `files` are content-addressed SHA-256 IDs so consecutive text segments never clash. A blank line between
    // the pieces: each is a paragraph of its own, and a single line break would run the next into the last one's.
    if (prev && prev.kind === "text") {
      this.#own()[this.#closed.length - 1] = { ...prev, text: `${prev.text}\n\n${text}`, ...(files ? { files: { ...prev.files, ...files } } : {}) };
    } else {
      this.#own().push({ kind: "text", key: `txt-${this.#closed.length}`, text, files });
    }
  }

  /** Every segment, the steps still open as the last one. */
  all(): TurnSegment[] {
    this.#close();
    return this.#closed;
  }

  #own(): TurnSegment[] {
    if (this.#closedShared) {
      this.#closed = [...this.#closed];
      this.#closedShared = false;
    }
    return this.#closed;
  }

  #close(): void {
    if (this.#steps.length === 0) return;
    this.#own().push({ kind: "process", key: `proc-${this.#closed.length}`, steps: this.#steps });
    this.#steps = [];
    this.#stepsShared = false;
  }
}

export interface TurnBaseInput {
  readonly entries: readonly ProjectedAssistantEntry[];
  readonly results: ReadonlyMap<string, ProjectedToolResultEntry>;
  /** The tools running now: a stored call among them shows its start and its last output line. */
  readonly runningTools?: RunningTools;
  readonly streaming: boolean;
  /** System wake-ups folded into this turn's first process bar. */
  readonly triggers?: readonly TriggerTimelineItem[];
}

/** What the stored entries of a turn come to, before the streamed draft is added. */
export interface TurnBase {
  readonly baseSegments: TurnSegment[];
  /** Files the answer's Markdown embeds itself: the same picture from a tool is hidden. */
  readonly embeddedFileIds: ReadonlySet<string>;
  readonly embeddedSourcePaths: ReadonlySet<string>;
  readonly turnFiles: Readonly<Record<string, FileObject>>;
  /** Steps after the last text: the draft's steps join them. */
  readonly trailingSteps: ProcessStep[];
  readonly seenToolIds: ReadonlySet<string>;
  readonly baseText: string;
  /** `ask_user` calls that asked something, shown as cards instead of steps. */
  readonly askedBatches: { callId: string; questions: AskQuestion[] }[];
  /** What those cards got while the turn waited on them (`tool_result.answers`), in order. */
  readonly answeredInTurn: readonly AnswerItem[];
  /** How long the turn waited on them: its live clock leaves it out. */
  readonly waitedMs: number;
  /** What the turn's calls changed for good, one for each thing changed. */
  readonly receipts: readonly ToolReceipt[];
  readonly stopNote: TurnStop | undefined;
  readonly todo: string | undefined;
  /** How long the turn has taken, as its last message or result says (`turnMs`, worked out by the server). */
  readonly turnMs: number | undefined;
  /** When its last message was stored. */
  readonly repliedAt: number | undefined;
  /** When the last stored step ended: a thought streaming now began then. */
  readonly lastAt: number | undefined;
}

export function assembleTurnBase({ entries, results, runningTools, streaming, triggers }: TurnBaseInput): TurnBase {
  const run = new TurnSegments();
  // Files embedded via `![](gooko://files/<id>)` in this turn's Markdown: tool images already shown there are hidden.
  const embeddedFileIds = new Set<string>();
  const embeddedSourcePaths = new Set<string>();
  const turnFiles: Record<string, FileObject> = {};
  for (const trig of triggers ?? []) run.step({ kind: "trigger", key: `trig-${trig.id}`, trigger: trig.trigger });
  const seenImagePaths = new Set<string>();
  const callIds = new Set<string>();
  const receipts: ToolReceipt[] = [];
  const askedBatches: { callId: string; questions: AskQuestion[] }[] = [];
  const answeredInTurn: AnswerItem[] = [];
  let waitedMs = 0;
  const textParts: string[] = [];
  let stopNote: TurnStop | undefined;
  let lastCalls: ProcessStep[] = [];
  let todo: string | undefined;

  let last: ProjectedAssistantEntry | ProjectedToolResultEntry | undefined;
  const brokenOff = new Set<string>();
  let repliedAt: number | undefined;
  // When the last stored step ended: a thought streaming now began then.
  let lastAt: number | undefined;

  for (const entry of entries) {
    const storedAt = entry.timestamp;
    if (!last || entry.seq > last.seq) last = entry;
    if (entry.stop?.kind === "aborted") for (const callId of entry.stop.brokenOff ?? []) brokenOff.add(callId);
    // The message's thinking time is its first thought's.
    let took = entry.thinkingMs;
    if (storedAt !== undefined && Number.isFinite(storedAt)) {
      repliedAt = storedAt;
      lastAt = Math.max(lastAt ?? 0, storedAt);
    }
    // The last message of the turn says whose turn it is: one that follows without a line clears the line before it.
    todo = entry.todo;
    let unanswered = false;
    const calls: ProcessStep[] = [];
    for (let i = 0; i < entry.parts.length; i++) {
      const part = entry.parts[i]!;
      if (part.type === "thinking" && part.text.trim()) {
        run.step({ kind: "thinking", key: `${entry.id}-th-${i}`, text: part.text, ...(took !== undefined ? { duration: took } : {}) });
        took = undefined;
      } else if (part.type === "tool_call") {
        callIds.add(part.callId);
        const result = results.get(part.callId);
        if (result && (!last || result.seq > last.seq)) last = result;
        if (result?.receipt) receipts.push(result.receipt);
        if (part.name === "ask_user" && part.questions?.length && !result?.isError) {
          askedBatches.push({ callId: part.callId, questions: [...part.questions] });
          if (result?.answers?.length) {
            answeredInTurn.push(...result.answers);
            waitedMs += result.durationMs ?? 0;
          }
          continue;
        }
        if (!result) unanswered = true;
        if (result?.timestamp !== undefined && Number.isFinite(result.timestamp)) {
          lastAt = Math.max(lastAt ?? 0, result.timestamp);
        }
        const running = runningTools?.get(part.callId);
        const images = collectCallImages(part, results, seenImagePaths);
        const step: ProcessStep = {
          kind: "tool",
          key: part.callId,
          id: part.callId,
          name: part.name,
          args: part.args,
          label: part.step,
          // No result: still running while the turn streams; once it does not, it never got one.
          status: result ? (result.isError ? "error" : "success") : running || streaming ? "running" : "error",
          result: result?.output,
          startedAt: running?.startedAt ?? storedAt,
          duration: result?.durationMs,
          ...(running?.tail ? { tail: running.tail } : {}),
          nested: result?.nestedCalls,
          interrupted: result?.aborted || undefined,
          ...(images.length > 0 ? { images } : {}),
        };
        run.step(step);
        calls.push(step);
      } else if (part.type === "text" && part.text.trim()) {
        const text = part.text;
        textParts.push(text);
        if (entry.files) {
          Object.assign(turnFiles, entry.files);
        }
        for (const id of entry.embeddedFileIds ?? []) {
          embeddedFileIds.add(id);
          const srcPath = entry.files?.[id]?.sourcePath;
          if (srcPath) embeddedSourcePaths.add(srcPath);
        }
        run.text(text, entry.files);
      }
    }
    // A stop during a tool comes as one more (empty) message after the one that called it.
    if (calls.length) lastCalls = calls;
    stopNote = resolveTurnStop(entry.stop, entry.expectingTools, unanswered && !streaming);
  }

  // What the stop or the cut-off broke off is not a failure of its own: the calls left without a result, and those the
  // server says so of (it knows which one the stop ended).
  if (stopNote?.kind === "aborted" || stopNote?.kind === "cut") {
    for (const step of lastCalls)
      if (step.kind === "tool" && step.status === "error" && (!results.has(step.id) || brokenOff.has(step.id))) step.interrupted = true;
  }

  return {
    baseSegments: run.closed,
    embeddedFileIds,
    embeddedSourcePaths,
    turnFiles,
    trailingSteps: run.steps,
    seenToolIds: callIds,
    baseText: textParts.join("\n"),
    askedBatches,
    answeredInTurn,
    waitedMs,
    receipts: latestReceipts(receipts),
    stopNote,
    todo,
    turnMs: last?.turnMs,
    repliedAt,
    lastAt,
  };
}

export interface TurnDraftInput {
  readonly streaming: boolean;
  /** What is streaming now (`LiveDraft.parts`). */
  readonly draftParts?: LiveDraft["parts"];
  /** When the live turn began (`liveTurnStartedAt`): a thought streaming now began no earlier. */
  readonly startedAt?: number;
}

/**
 * The turn's segments with what is streaming now after the stored ones, each draft part where it stands, and the
 * answer's text so far. A running tool the stored entries already hold is shown there (`TurnBaseInput.runningTools`).
 */
export function mergeTurnDraft(base: TurnBase, { streaming, draftParts, startedAt }: TurnDraftInput): { segments: TurnSegment[]; assistantText: string } {
  const run = new TurnSegments(base);
  const written: string[] = [];
  // Thoughts are keyed by their place among what the model writes, which a tool starting or ending does not move.
  let block = 0;
  // A live turn on top of a stored one (its first message not stored yet) would count the thought from that one's end.
  const thoughtSince = startedAt === undefined ? undefined : Math.max(base.lastAt ?? 0, startedAt);
  for (const part of streaming ? (draftParts ?? []) : []) {
    if (part.type === "tool_call") {
      if (base.seenToolIds.has(part.callId)) continue;
      run.step({
        kind: "tool",
        key: part.callId,
        id: part.callId,
        name: part.name,
        args: part.args,
        label: part.step,
        status: "running",
        startedAt: part.startedAt,
        tail: part.tail,
      });
      continue;
    }
    // Blank so far (a line break between two rounds of tools) is nothing to show, as in a stored message: it would
    // close the steps before it and open a piece of answer that the stored message then takes away again.
    if (part.type === "thinking" && part.text.trim()) {
      run.step({ kind: "thinking", key: `draft-th-${block}`, text: part.text, streaming: !part.done, startedAt: thoughtSince });
    } else if (part.type === "text" && part.text.trim()) {
      written.push(part.text);
      run.text(part.text);
    }
    block += 1;
  }
  const text = written.length === 0 ? base.baseText : base.baseText ? `${base.baseText}\n${written.join("\n")}` : written.join("\n");
  return { segments: run.all(), assistantText: text.trim() };
}

/** The segments as shown: each call with only the pictures the answer's Markdown does not embed itself (the same objects when none goes). */
export function visibleTurnSegments(base: Pick<TurnBase, "embeddedFileIds" | "embeddedSourcePaths">, segments: readonly TurnSegment[]): readonly TurnSegment[] {
  const { embeddedFileIds, embeddedSourcePaths } = base;
  if (embeddedFileIds.size === 0) return segments;
  return segments.map((seg) => {
    if (seg.kind !== "process") return seg;
    let changed = false;
    const steps = seg.steps.map((step) => {
      if (step.kind !== "tool" || !step.images) return step;
      const images = step.images.filter((image) => !shownInAnswer(image, embeddedFileIds, embeddedSourcePaths));
      if (images.length === step.images.length) return step;
      changed = true;
      return { ...step, images: images.length > 0 ? images : undefined };
    });
    return changed ? { ...seg, steps } : seg;
  });
}

/** How the turn stopped. At the end of a history window the next entries (a tool's result) are not loaded: no cut-off is inferred there. */
export function turnStopNote(base: Pick<TurnBase, "stopNote">, atWindowEdge: boolean): TurnStop | undefined {
  return atWindowEdge && base.stopNote?.kind === "cut" ? undefined : base.stopNote;
}
