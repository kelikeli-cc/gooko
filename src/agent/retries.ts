// Durable asks again after a failed answer, by Pi's settings. What it has no word for is here: the wait a provider asks
// for, and what the extensions and the server hear between two tries.
import { retryDelayMs } from "@earendil-works/pi-ai";
import { type CommitChange, type HarnessSettings, LiveDoc, type LiveState } from "@earendil-works/pi-durable";
import type { Core } from "./core.ts";

export interface RetriesHost {
  /** How long the provider asked to wait when it refused the last request. */
  waitAsked(): number | undefined;
  /** Tells and writes what there is of a failed answer, which Durable waits to ask for again. */
  failed(): Promise<void>;
  /** That wait is over, and the request is about to be made. */
  again(): Promise<void>;
}

export class Retries {
  readonly #core: Core;
  readonly #host: RetriesHost;
  /** Those since the last answer that came through. */
  #made = 0;
  /** `failed` of the last failure, until the next try: that comes after it, however short the wait. */
  #telling: Promise<void> | undefined;

  constructor(core: Core, host: RetriesHost) {
    this.#core = core;
    this.#host = host;
  }

  /** Read by Durable when an answer has failed. */
  get policy(): NonNullable<HarnessSettings["retry"]> {
    const policy = this.#core.settings.getRetrySettings();
    const waitAsked = this.#host.waitAsked();
    if (waitAsked === undefined) return policy;
    // A limit that lasts for longer than anyone would watch: trying sooner only fails again. 0 is no longest wait.
    const longest = this.#core.settings.getProviderRetrySettings().maxRetryDelayMs;
    if (longest > 0 && waitAsked > longest) return { ...policy, enabled: false };
    const delayMs = Math.max(retryDelayMs(policy, this.#made + 1), waitAsked);
    return { ...policy, baseDelayMs: delayMs, maxAgentDelayMs: delayMs };
  }

  /** What Durable just stored during a run: whether it waits to ask again. */
  saw(changes: readonly CommitChange[]): void {
    for (const change of changes) {
      if (change.type !== "document" || change.kind !== "change" || change.record.kind !== LiveDoc.definition.kind) continue;
      const { generation } = change.value as LiveState;
      if (generation?.retry && this.#telling === undefined) this.#telling = this.#tell(generation.attempt, generation.retry).catch(this.#core.onProblem);
    }
  }

  async #tell(attempt: number, { from, at, error }: { readonly from: number; readonly at: number; readonly error: string }): Promise<void> {
    await this.#host.failed();
    this.#made = attempt;
    const { maxRetries } = this.#core.settings.getRetrySettings();
    this.#core.emit({ type: "auto_retry_start", attempt, maxAttempts: maxRetries, delayMs: at - from, errorMessage: error || "Unknown error" });
  }

  /** Resolves once all is told of the last failure. */
  async told(): Promise<void> {
    await this.#telling;
    this.#telling = undefined;
  }

  async beforeRequest(): Promise<undefined> {
    if (this.#telling === undefined) return;
    await this.told();
    await this.#host.again();
  }

  reset(): void {
    this.#made = 0;
  }

  /** An answer came through. */
  succeeded(): void {
    if (this.#made > 0) this.#core.emit({ type: "auto_retry_end", success: true, attempt: this.#made });
    this.#made = 0;
  }

  /** No further one: they failed, or were stopped. */
  gaveUp(finalError: string | undefined): void {
    if (this.#made > 0) this.#core.emit({ type: "auto_retry_end", success: false, attempt: this.#made, ...(finalError === undefined ? {} : { finalError }) });
    this.#made = 0;
  }
}
