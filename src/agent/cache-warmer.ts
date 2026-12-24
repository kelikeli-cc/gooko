// Keeps a provider's prompt cache alive while a conversation is likely to go on: the last request is sent again with
// nothing to answer, shortly before the cache would expire. When it pays is pi-ai's rule; Gooko decides on top of it
// (`cache_warming_decision`). After pi-coding-agent's core/cache-warmer (MIT), which is not exported.
import {
  type AssistantMessage,
  CACHE_WARMING_MAX_AGE_MS,
  CACHE_WARMING_MAX_IDLE_AGE_MS,
  evaluateCacheWarming,
  getCacheWarmingDelayMs,
  getCacheWarmingRequestOptions,
  getPromptCacheTtlMs,
  isCacheWarmingReplayable,
} from "@earendil-works/pi-ai";
import type { CacheWarmingDecisionEvent, CacheWarmingMode, ModelRuntime } from "@earendil-works/pi-coding-agent";

type StreamArgs = Parameters<ModelRuntime["streamSimple"]>;
export interface SentRequest {
  readonly model: StreamArgs[0];
  readonly context: StreamArgs[1];
  readonly options: NonNullable<StreamArgs[2]>;
  /** Whether the conversation still starts with what this request sent. */
  readonly isCurrent: () => boolean;
}

export interface CacheWarmerHost {
  mode(): CacheWarmingMode;
  stream(request: Pick<SentRequest, "model" | "context" | "options">): { result(): Promise<AssistantMessage> };
  /** The tokens of the last request, which a warming request reads again. */
  promptTokens(): number;
  decide(event: CacheWarmingDecisionEvent): Promise<CacheWarmingDecisionEvent["action"]>;
  warmed(message: AssistantMessage, note: string | undefined): void;
}

interface Warming extends SentRequest {
  readonly ttlMs: number;
  readonly delayMs: number;
  readonly startedAt: number;
  readonly stop: AbortController;
  phase: "streaming" | "idle";
  dueAt: number;
  timer?: NodeJS.Timeout | undefined;
}

export class CacheWarmer {
  readonly #host: CacheWarmerHost;
  #warming: Warming | undefined;

  constructor(host: CacheWarmerHost) {
    this.#host = host;
  }

  /** A request went out: it is the one to repeat from now on. */
  sent(request: SentRequest): void {
    this.stop();
    if (this.#host.mode() === "off" || !isCacheWarmingReplayable(request.model, request.options)) return;
    const ttlMs = getPromptCacheTtlMs(request.model, request.options);
    const delayMs = ttlMs === undefined ? undefined : getCacheWarmingDelayMs(ttlMs);
    if (ttlMs === undefined || delayMs === undefined) return;
    this.#warming = { ...request, ttlMs, delayMs, startedAt: Date.now(), stop: new AbortController(), phase: "streaming", dueAt: 0 };
    this.#schedule(this.#warming);
  }

  settled(): void {
    const warming = this.#warming;
    if (!warming) return;
    warming.phase = "idle";
    if (this.#host.mode() !== "idle" || this.#tooOld(warming)) this.stop();
  }

  stop(): void {
    clearTimeout(this.#warming?.timer);
    this.#warming?.stop.abort();
    this.#warming = undefined;
  }

  #tooOld({ phase, startedAt, dueAt }: Warming): boolean {
    const deadline = startedAt + (phase === "idle" ? CACHE_WARMING_MAX_IDLE_AGE_MS : CACHE_WARMING_MAX_AGE_MS);
    return dueAt > deadline || Date.now() >= deadline;
  }

  #schedule(warming: Warming): void {
    warming.dueAt = Date.now() + warming.delayMs;
    if (this.#tooOld(warming)) {
      this.stop();
      return;
    }
    warming.timer = setTimeout(() => void this.#warm(warming), warming.delayMs);
    warming.timer.unref();
  }

  /** Still the newest request, wanted, and in time: a cache that may be gone by now is not worth writing again. */
  #worthIt(warming: Warming): boolean {
    if (this.#warming !== warming) return false;
    const mode = this.#host.mode();
    const inTime = Date.now() <= warming.dueAt + Math.floor((warming.ttlMs - warming.delayMs) / 2);
    if (inTime && mode !== "off" && (mode === "idle" || warming.phase === "streaming") && warming.isCurrent()) return true;
    this.stop();
    return false;
  }

  async #warm(warming: Warming): Promise<void> {
    if (!this.#worthIt(warming)) return;
    const { action: usual, warmCost, missCost, continuationProbability } = evaluateCacheWarming(warming.model, this.#host.promptTokens(), warming.phase);
    const event = { type: "cache_warming_decision", warmCost, missCost, continuationProbability, action: usual } as const;
    const action = await this.#host.decide(event).catch(() => usual);
    if (!this.#worthIt(warming)) return;
    if (action === "stop") return this.stop();
    const options = getCacheWarmingRequestOptions(warming.options, warming.stop.signal);
    const message = await this.#host
      .stream({ model: warming.model, context: warming.context, options })
      .result()
      .catch(() => undefined);
    if (this.#warming !== warming) return;
    if (message && message.stopReason !== "error" && message.stopReason !== "aborted") {
      this.#host.warmed(message, action === usual ? undefined : "extension override");
    }
    this.#schedule(warming);
  }
}
