// Compactions of one session: when one is due, what is told of it, and the retry after a context overflow. What it cuts
// is chosen in compaction.ts. The rules are those of Pi's AgentSession (MIT).
import { type AssistantMessage, getCurrentSystemMessage, isContextOverflow, isRecoverableLength, type Model } from "@earendil-works/pi-ai";
import {
  type CompactionResult,
  type CompactOptions,
  type ContextUsage,
  calculateContextTokens,
  compact,
  type JsonAgentSessionEvent,
  shouldCompact,
} from "@earendil-works/pi-coding-agent";
import { type CompactionPreparation, contextTokens, prepareCompaction, projectedTokens, reportedUsage, sumTokens } from "./compaction.ts";
import { type Core, messageOf, type StreamCall } from "./core.ts";
import type { Turn } from "./phase.ts";
import { requestOptions } from "./requests.ts";
import { compactionDrafts } from "./transcript.ts";

type Reason = Extract<JsonAgentSessionEvent, { type: "compaction_start" }>["reason"];

const FAILED: Record<Reason, string> = {
  manual: "Compaction failed",
  threshold: "Auto-compaction failed",
  overflow: "Context overflow recovery failed",
};

/** Pi's `ctx.compact()` ends the turn at work. With `betweenTurns` it ends nothing, not a question that waits for its person
 * either: it is done as soon as nothing goes on, if it is still wanted then. */
export interface CompactOptionsGiven extends CompactOptions {
  readonly betweenTurns?: () => boolean;
}

interface Due {
  readonly isWanted: () => boolean;
  readonly begin: () => void;
}

interface Running {
  readonly stop: AbortController;
  /** Resolves once everybody was told of its end: whether the conversation is shorter now. */
  readonly over: PromiseWithResolvers<boolean>;
}

export class Compactor {
  readonly #core: Core;
  readonly #turn: Turn;
  readonly #ended: () => void;
  #due: Due | undefined;
  /** One at a time: one asked for takes the place of the last (`#run`), one that is due waits for it (`#now`). */
  #running: Running | undefined;
  #overflowed = false;

  constructor(core: Core, turn: Turn, ended: () => void) {
    this.#core = core;
    this.#turn = turn;
    this.#ended = ended;
  }

  get running(): boolean {
    return this.#running !== undefined;
  }

  /** The run it would be done for is. */
  get #isStopped(): boolean {
    return this.#turn.run?.stop.signal.aborted === true;
  }

  /** Ends the one at work, and what is due unless it `goesOn`: a Stop is followed by none. */
  abort(goesOn: boolean): void {
    if (!goesOn) this.#due = undefined;
    this.#running?.stop.abort();
  }

  /** The context fits again (an answer came through, or a new message did): a later overflow gets its own second try. */
  fits(): void {
    this.#overflowed = false;
  }

  /** Before the next request of a run: whether the conversation has grown too long for it. */
  async beforeRequest(): Promise<void> {
    const { model, settings, transcript } = this.#core;
    if (!model || model.contextWindow <= 0) return;
    if (shouldCompact(projectedTokens(transcript).tokens, model.contextWindow, settings.getCompactionSettings(model))) await this.#now("threshold", false);
  }

  /** Whether `answer` shows the conversation has outgrown the model. True: ask again, the answer was lost to it. */
  async check(answer: AssistantMessage, afterRun: boolean): Promise<boolean> {
    const { transcript, model } = this.#core;
    const settings = this.#core.settings.getCompactionSettings(model);
    if (this.#isStopped || !settings.enabled || (afterRun && answer.stopReason === "aborted")) return false;
    const compactedAt = Date.parse(transcript.getLatestCompaction()?.timestamp ?? "");
    if (answer.timestamp <= compactedAt) return false;
    const [stored, ...later] = transcript.from(answer);
    const isRead = transcript.projection.entries.some((entry) => entry.sourceEntry === stored && entry.messages.length > 0);
    const isEdited = later.some((entry) => entry.type === "context_edit");
    const isOmitted = later.some((entry) => entry.type === "context_edit" && entry.targetId === stored?.id && entry.replacement === null);
    const sameModel = model?.provider === answer.provider && model.id === answer.model ? model : undefined;
    const window = model?.contextWindow ?? 0;
    const overflowed =
      sameModel && ((answer.stopReason === "error" && isContextOverflow(answer) && !isOmitted) || (isRead && !isEdited && isContextOverflow(answer, window)));
    if (overflowed || (sameModel && isRead && isRecoverableLength(answer, sameModel.maxTokens))) {
      if (answer.stopReason === "stop") {
        await this.#now("overflow", false);
        return false;
      }
      return this.#recover(answer, overflowed === true);
    }
    if (shouldCompact(this.#sizeAfter(answer, compactedAt), window, settings)) await this.#now("threshold", false);
    return false;
  }

  /** The person or an extension asked for it. */
  async byHand(instructions?: string): Promise<CompactionResult> {
    const outcome = await this.#run("manual", false, instructions);
    if (outcome instanceof Error) throw outcome;
    return outcome;
  }

  /** Resolves once none is at work: one that was due may have begun while a turn was about to. */
  async over(): Promise<void> {
    while (this.#running) await this.#running.over.promise;
  }

  /** Resolves with the outcome, and not at all when it is no longer wanted by the time it could be done. */
  betweenTurns(isWanted: () => boolean): Promise<CompactionResult> {
    const outcome = Promise.withResolvers<CompactionResult>();
    this.#due = { isWanted, begin: () => outcome.resolve(this.byHand()) };
    this.whenFree();
    return outcome.promise;
  }

  /** Something may just have ended. From the look to `running` nothing is awaited, so no message slips in between. */
  whenFree(): void {
    const due = this.#due;
    if (!due || this.#running || !this.#turn.isFree) return;
    this.#due = undefined;
    if (due.isWanted()) due.begin();
  }

  usage(): ContextUsage | undefined {
    const { transcript, model } = this.#core;
    const contextWindow = model?.contextWindow ?? 0;
    if (contextWindow <= 0) return undefined;
    const { tokens, counted } = projectedTokens(transcript);
    // Right after a compaction nobody has counted yet.
    if (!counted && transcript.getLatestCompaction() && !this.#answeredSince()) return { tokens: null, contextWindow, percent: null };
    return { tokens, contextWindow, percent: (tokens / contextWindow) * 100 };
  }

  #answeredSince(): boolean {
    const { transcript } = this.#core;
    const branch = transcript.getBranch();
    const later = branch.slice(branch.findLastIndex((entry) => entry.type === "compaction") + 1);
    return later.some((entry) => entry.type === "message" && reportedUsage(entry.message) !== undefined && transcript.messages.includes(entry.message));
  }

  #sizeAfter(answer: AssistantMessage, compactedAt: number): number {
    const { transcript } = this.#core;
    const { projection } = transcript;
    if (projection.entries.some((entry) => entry.sourceEntry.type === "context_edit")) return projectedTokens(transcript).tokens;
    const reported = answer.usage ? calculateContextTokens(answer.usage) : 0;
    if (answer.stopReason !== "error" && reported > 0) return reported;
    const { tokens, usageMessage } = contextTokens(projection.messages);
    return usageMessage && usageMessage.timestamp <= compactedAt ? 0 : tokens;
  }

  async #recover(answer: AssistantMessage, tooLong: boolean): Promise<boolean> {
    if (this.#overflowed) {
      const errorMessage = tooLong
        ? "Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model."
        : "Truncated response recovery failed after one compact-and-retry attempt.";
      this.#core.emit({ type: "compaction_end", reason: "overflow", result: undefined, aborted: false, willRetry: false, errorMessage });
      await this.#core.tell((runner) =>
        runner.emit({ type: "session_compact_failed", reason: "overflow", errorMessage, aborted: false, willRetry: false, fromExtension: false }),
      );
      return false;
    }
    this.#overflowed = true;
    this.#core.omit(answer);
    await this.#core.written;
    return this.#now("overflow", true);
  }

  /** Whether it was done and the last request is to be made again. */
  async #now(reason: "threshold" | "overflow", willRetry: boolean): Promise<boolean> {
    if (this.#running) {
      let isDone = false;
      while (this.#running) isDone = await this.#running.over.promise;
      return isDone && willRetry;
    }
    const { model, settings, transcript } = this.#core;
    if (this.#isStopped || !model || !prepareCompaction(transcript, settings.getCompactionSettings(model))) return false;
    const outcome = await this.#run(reason, willRetry);
    return !(outcome instanceof Error) && willRetry;
  }

  async #run(reason: Reason, willRetry: boolean, customInstructions?: string): Promise<CompactionResult | Error> {
    const earlier = this.#running;
    const running: Running = { stop: new AbortController(), over: Promise.withResolvers() };
    // From here on a Stop reaches this one, also while it waits for the other to end.
    this.#running = running;
    earlier?.stop.abort();
    let outcome: CompactionResult | Error = new Error("Compaction cancelled");
    try {
      if (earlier) await earlier.over.promise;
      if (!running.stop.signal.aborted) outcome = await this.#compact(running, reason, willRetry, customInstructions);
      return outcome;
    } finally {
      this.#leave(running);
      running.over.resolve(!(outcome instanceof Error));
      this.#ended();
    }
  }

  async #compact(running: Running, reason: Reason, willRetry: boolean, customInstructions?: string): Promise<CompactionResult | Error> {
    const { transcript, emit, model, settings } = this.#core;
    const { stop } = running;
    emit({ type: "compaction_start", reason });
    let fromExtension = false;
    let cancelled = false;
    try {
      if (!model) throw new Error("No model selected.");
      const preparation = prepareCompaction(transcript, settings.getCompactionSettings(model));
      if (!preparation) throw new Error(transcript.getLeafEntry()?.type === "compaction" ? "Already compacted" : "Nothing to compact (session too small)");
      const branchEntries = transcript.getBranch();
      const asked = await this.#core.tell((runner) =>
        runner.emit({ type: "session_before_compact", preparation, branchEntries, customInstructions, reason, willRetry, signal: stop.signal }),
      );
      cancelled = asked?.cancel === true;
      if (cancelled) throw new Error("Compaction cancelled");
      stop.signal.throwIfAborted();
      fromExtension = asked?.compaction !== undefined;
      const summary = asked?.compaction ?? (await this.#summarise(preparation, model, customInstructions, stop.signal));
      stop.signal.throwIfAborted();
      const compactionEntry = await this.#store(summary, fromExtension);
      const { firstKeptEntryId, tokensBefore, usage, details } = summary;
      const estimatedTokensAfter = sumTokens(transcript.messages);
      await this.#core.tell((runner) => runner.emit({ type: "session_compact", compactionEntry, fromExtension, reason, willRetry }));
      const result = { summary: summary.summary, firstKeptEntryId, tokensBefore, estimatedTokensAfter, ...(usage ? { usage } : {}), details };
      this.#leave(running);
      emit({ type: "compaction_end", reason, result, aborted: false, willRetry });
      return result;
    } catch (error) {
      const aborted = stop.signal.aborted || cancelled;
      const problem = aborted ? {} : { errorMessage: `${FAILED[reason]}: ${messageOf(error)}` };
      this.#leave(running);
      emit({ type: "compaction_end", reason, result: undefined, aborted, willRetry: false, ...problem });
      await this.#core.tell((runner) => runner.emit({ type: "session_compact_failed", reason, aborted, willRetry: false, fromExtension, ...problem }));
      return error instanceof Error ? error : new Error(messageOf(error));
    }
  }

  /** Nothing is compacted any more, unless another one waits for this one's end. */
  #leave(running: Running): void {
    if (this.#running === running) this.#running = undefined;
  }

  #summarise(preparation: CompactionPreparation, model: Model<string>, instructions: string | undefined, signal: AbortSignal): Promise<CompactionResult> {
    const { models, settings, thinkingLevel } = this.#core;
    const stream = (...[target, context, options = {}]: StreamCall) => models.streamSimple(target, context, requestOptions(settings, options));
    return compact(preparation, model, undefined, undefined, instructions, signal, thinkingLevel, stream, undefined, settings.getRetrySettings());
  }

  async #store({ summary, firstKeptEntryId, tokensBefore, details, usage }: CompactionResult, fromHook: boolean) {
    const { transcript } = this.#core;
    const systemMessage = getCurrentSystemMessage(transcript.messages);
    const entry = {
      type: "compaction" as const,
      summary,
      firstKeptEntryId,
      tokensBefore,
      ...(details === undefined ? {} : { details }),
      ...(usage ? { usage } : {}),
      fromHook,
      ...(systemMessage ? { systemMessage } : {}),
    };
    await this.#core.append(...compactionDrafts(entry, transcript));
    return transcript.getLatestCompaction()!;
  }
}
