// Compactions of one session: when one is due, what is told of it, and the retry after a context overflow. What it cuts
// is chosen in compaction.ts. The rules are those of Pi's AgentSession (MIT).
import { type AssistantMessage, getCurrentSystemMessage, isContextOverflow, isRecoverableLength, type Model } from "@earendil-works/pi-ai";
import {
  type CompactionResult,
  type ContextUsage,
  calculateContextTokens,
  compact,
  estimateTokens,
  type JsonAgentSessionEvent,
  shouldCompact,
} from "@earendil-works/pi-coding-agent";
import { type CompactionPreparation, contextTokens, prepareCompaction, projectedTokens } from "./compaction.ts";
import { type Core, messageOf, type StreamCall } from "./core.ts";
import { requestOptions } from "./requests.ts";
import { compactionDrafts } from "./transcript.ts";

type Reason = Extract<JsonAgentSessionEvent, { type: "compaction_start" }>["reason"];

const FAILED: Record<Reason, string> = {
  manual: "Compaction failed",
  threshold: "Auto-compaction failed",
  overflow: "Context overflow recovery failed",
};

export class Compactor {
  readonly #core: Core;
  /** The model does not read its failed answer again. */
  readonly #omitAnswer: () => void;
  readonly #ended: () => void;
  #running: AbortController | undefined;
  #overflowed = false;

  constructor(core: Core, on: { readonly omitAnswer: () => void; readonly ended: () => void }) {
    this.#core = core;
    this.#omitAnswer = on.omitAnswer;
    this.#ended = on.ended;
  }

  get running(): boolean {
    return this.#running !== undefined;
  }

  abort(): void {
    this.#running?.abort();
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
    if (!settings.enabled || (afterRun && answer.stopReason === "aborted")) return false;
    const branch = transcript.getBranch();
    const compactedAt = Date.parse(transcript.getLatestCompaction()?.timestamp ?? "");
    if (answer.timestamp <= compactedAt) return false;
    const index = branch.findLastIndex(
      (entry) => entry.type === "message" && entry.message.role === "assistant" && entry.message.timestamp === answer.timestamp,
    );
    const later = branch.slice(index + 1);
    const isRead = transcript.projection.entries.some((entry) => entry.sourceEntry === branch[index] && entry.messages.length > 0);
    const isEdited = later.some((entry) => entry.type === "context_edit");
    const isOmitted = later.some((entry) => entry.type === "context_edit" && entry.targetId === branch[index]?.id && entry.replacement === null);
    const sameModel = model?.provider === answer.provider && model.id === answer.model ? model : undefined;
    const window = model?.contextWindow ?? 0;
    const overflowed =
      sameModel && ((answer.stopReason === "error" && isContextOverflow(answer) && !isOmitted) || (isRead && !isEdited && isContextOverflow(answer, window)));
    if (overflowed || (sameModel && isRead && isRecoverableLength(answer, sameModel.maxTokens))) {
      if (answer.stopReason === "stop") {
        await this.#now("overflow", false);
        return false;
      }
      return this.#recover(overflowed === true);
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
    return later.some(
      (entry) =>
        entry.type === "message" &&
        entry.message.role === "assistant" &&
        entry.message.stopReason !== "aborted" &&
        entry.message.stopReason !== "error" &&
        calculateContextTokens(entry.message.usage) > 0 &&
        transcript.messages.includes(entry.message),
    );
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

  async #recover(tooLong: boolean): Promise<boolean> {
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
    this.#omitAnswer();
    await this.#core.written;
    return this.#now("overflow", true);
  }

  /** Whether it was done and the last request is to be made again. */
  async #now(reason: "threshold" | "overflow", willRetry: boolean): Promise<boolean> {
    const { model, settings, transcript } = this.#core;
    if (!model || !prepareCompaction(transcript, settings.getCompactionSettings(model))) return false;
    const outcome = await this.#run(reason, willRetry);
    return !(outcome instanceof Error) && willRetry;
  }

  async #run(reason: Reason, willRetry: boolean, customInstructions?: string): Promise<CompactionResult | Error> {
    const { transcript, emit, model, settings } = this.#core;
    const stop = new AbortController();
    this.#running = stop;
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
      const estimatedTokensAfter = transcript.messages.reduce((sum, message) => sum + estimateTokens(message), 0);
      await this.#core.tell((runner) => runner.emit({ type: "session_compact", compactionEntry, fromExtension, reason, willRetry }));
      const result = { summary: summary.summary, firstKeptEntryId, tokensBefore, estimatedTokensAfter, ...(usage ? { usage } : {}), details };
      this.#running = undefined;
      emit({ type: "compaction_end", reason, result, aborted: false, willRetry });
      return result;
    } catch (error) {
      const aborted = stop.signal.aborted || cancelled;
      const problem = aborted ? {} : { errorMessage: `${FAILED[reason]}: ${messageOf(error)}` };
      this.#running = undefined;
      emit({ type: "compaction_end", reason, result: undefined, aborted, willRetry: false, ...problem });
      await this.#core.tell((runner) => runner.emit({ type: "session_compact_failed", reason, aborted, willRetry: false, fromExtension, ...problem }));
      return error instanceof Error ? error : new Error(messageOf(error));
    } finally {
      this.#ended();
    }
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
