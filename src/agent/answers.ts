// One request to the model: the conversation as it is sent, and its answer, told piece by piece as it comes. Durable gets
// the answer whole. What is sent is the transcript as Pi reads it, not Durable's own reading, which words a few things (a
// call without a result) in another way.
import { type AssistantMessage, createAssistantMessageEventStream, type Model, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { convertToLlm } from "@earendil-works/pi-coding-agent";
import type { SubmissionRecord } from "@earendil-works/pi-durable";
import { CacheWarmer } from "./cache-warmer.ts";
import type { AgentEvent } from "./channel.ts";
import { type Core, messageOf, type StreamCall } from "./core.ts";
import { readRetryAfter, requestOptions, sentMessages, withSystemPrompt } from "./requests.ts";
import { plain } from "./transcript.ts";

export interface AnswersHost {
  /** Stops the run that asks; undefined when none does (a start-up finds a request its last agent left open). */
  signal(): AbortSignal | undefined;
  readonly turn: () => number;
  /** The whole system prompt, when an extension replaced it for this run. */
  readonly systemPrompt: () => string | undefined;
  /** The whole answer, before it is stored. */
  finished(answer: AssistantMessage): Promise<void>;
}

export class Answers {
  readonly #core: Core;
  readonly #host: AnswersHost;
  readonly #warmer: CacheWarmer;
  /** The wait the provider asked for when it refused the last request. */
  waitAsked: number | undefined;

  constructor(core: Core, host: AnswersHost) {
    this.#core = core;
    this.#host = host;
    this.#warmer = new CacheWarmer({
      mode: () => core.settings.getCacheWarmingMode(),
      stream: ({ model, context, options }) => core.models.streamSimple(model, context, options),
      promptTokens: () => {
        const usage = core.lastMessage("assistant")?.usage;
        return usage ? usage.input + usage.cacheRead + usage.cacheWrite : 0;
      },
      decide: (event) => core.runner.emitCacheWarmingDecision(event),
      warmed: ({ provider, model, responseModel, usage }, note) =>
        core.write({ type: "usage", kind: "cache_warm", provider, model: responseModel ?? model, usage, ...(note ? { note } : {}) }),
    });
  }

  settled(): void {
    this.#warmer.settled();
  }

  close(): void {
    this.#warmer.stop();
  }

  /** What Durable calls for an answer. */
  stream(...[model, _context, request = {}]: StreamCall) {
    const whole = createAssistantMessageEventStream();
    void this.#answer(model, request).then((message) => {
      if (message.stopReason === "error" || message.stopReason === "aborted") whole.push({ type: "error", reason: message.stopReason, error: message });
      else whole.push({ type: "done", reason: message.stopReason as "stop", message });
    });
    return whole;
  }

  async announce(message: AssistantMessage): Promise<void> {
    await this.#core.tell((runner) => runner.emit({ type: "message_start", message }));
    this.#core.emit({ type: "message_start", message: { ...message } });
  }

  async #answer(model: StreamCall[0], request: NonNullable<StreamCall[2]>): Promise<AssistantMessage> {
    const { emit, models, settings, transcript } = this.#core;
    const signal = this.#host.signal();
    if (!signal) return failedAnswer(model, "The agent is starting", true);
    this.waitAsked = undefined;
    let message: AssistantMessage | undefined;
    try {
      await this.#core.tell((runner) => runner.emit({ type: "turn_start", turnIndex: this.#host.turn(), timestamp: Date.now() }));
      const { onPayload: _payload, telemetry: _telemetry, ...rest } = request;
      const options = requestOptions(settings, { ...rest, signal, sessionId: transcript.getSessionId() });
      const messages = sentMessages(convertToLlm(transcript.messages), settings);
      const systemPrompt = this.#host.systemPrompt();
      const context = { messages: systemPrompt === undefined ? messages : withSystemPrompt(messages, systemPrompt) };
      this.#warmer.sent({ model, context, options, isCurrent: this.#stillCurrent(model) });
      const onResponse: SimpleStreamOptions["onResponse"] = async (response, responding) => {
        this.waitAsked = response.status >= 400 ? readRetryAfter(response.headers) : undefined;
        await options.onResponse?.(response, responding);
      };
      const events = models.streamSimple(model, context, { ...options, onResponse });
      let started = false;
      for await (const event of events) {
        if (event.type === "done" || event.type === "error") break;
        const partial = { ...event.partial };
        if (event.type === "start") {
          started = true;
          await this.announce(partial);
        } else if (started) {
          await this.#core.tell((runner) => runner.emit({ type: "message_update", message: partial, assistantMessageEvent: event }));
          emit(updateEvent(event));
        }
      }
      message = await events.result();
      message.thinkingLevel = this.#core.thinkingLevel;
      if (!started) await this.announce(message);
    } catch (error) {
      message = failedAnswer(model, messageOf(error), signal.aborted);
      await this.announce(message);
    }
    return this.#finish(message);
  }

  async #finish(given: AssistantMessage): Promise<AssistantMessage> {
    const changed = await this.#core.tell((runner) => runner.emitMessageEnd({ type: "message_end", message: given }));
    const message = plain(
      changed?.role === "assistant" ? { ...changed, content: changed.content ?? [], timestamp: changed.timestamp || given.timestamp } : given,
    );
    await this.#host.finished(message);
    return message;
  }

  #stillCurrent(model: Model<string>): () => boolean {
    const before = this.#core.transcript.messages;
    return () => {
      const { model: chosen, transcript } = this.#core;
      const now = transcript.messages;
      return chosen?.id === model.id && chosen.provider === model.provider && before.every((message, index) => now[index] === message);
    };
  }
}

export function failedAnswer(model: Model<string>, errorMessage: string, aborted: boolean): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: aborted ? "aborted" : "error",
    errorMessage,
    timestamp: Date.now(),
  };
}

export const callsOf = (answer: AssistantMessage | undefined) => (answer?.content ?? []).filter((part) => part.type === "toolCall");

/** How a turn ended, as extensions are told. */
export const outcomeOf = (answer: AssistantMessage | undefined) =>
  answer?.stopReason === "error" || answer?.stopReason === "aborted" ? answer.stopReason : "completed";

/** What Durable says of a run it did not ask the model in (no such model, nothing to answer). */
export const unansweredBecause = ({ reason, detail }: SubmissionRecord & { readonly status: "unanswered" }) =>
  typeof detail === "string" ? detail : `The model was not asked: ${reason}`;

type StreamEvent = Extract<Parameters<ReturnType<typeof createAssistantMessageEventStream>["push"]>[0], { partial: unknown }>;

/** A piece of an answer without the answer so far, which would be sent again with every piece. */
function updateEvent({ partial, ...event }: StreamEvent): AgentEvent {
  const call = event.type === "toolcall_start" ? partial.content[event.contentIndex] : undefined;
  const started = call?.type === "toolCall" ? { id: call.id, toolName: call.name } : {};
  return { type: "message_update", usage: partial.usage, assistantMessageEvent: { ...event, ...started } } as AgentEvent;
}
