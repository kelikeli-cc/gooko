// Whether a failed answer is asked for again and after how long, and what is told of it. The rules are those of Pi's
// AgentSession (MIT), but for the wait a provider asks for.
import { type AssistantMessage, isContextOverflow, isRetryableAssistantError, retryDelayMs } from "@earendil-works/pi-ai";
import type { Core } from "./core.ts";

export class Retries {
  readonly #core: Core;
  /** The wait the provider asked for when it refused the last request. */
  readonly #waitAsked: () => number | undefined;
  /** Those since the last answer that came through. */
  #made = 0;

  constructor(core: Core, waitAsked: () => number | undefined) {
    this.#core = core;
    this.#waitAsked = waitAsked;
  }

  reset(): void {
    this.#made = 0;
  }

  may(answer: AssistantMessage): boolean {
    const policy = this.#core.settings.getRetrySettings();
    if (answer.stopReason !== "error" || !policy.enabled || this.#made >= policy.maxRetries) return false;
    // A limit that lasts for longer than anyone would watch: trying sooner only fails again. 0 is no longest wait.
    const longest = this.#core.settings.getProviderRetrySettings().maxRetryDelayMs;
    if (longest > 0 && (this.#waitAsked() ?? 0) > longest) return false;
    return !isContextOverflow(answer) && isRetryableAssistantError(answer);
  }

  /** Counts one more; how long to wait before it. */
  next({ errorMessage }: AssistantMessage): number {
    const policy = this.#core.settings.getRetrySettings();
    this.#made += 1;
    const attempt = this.#made;
    const delayMs = Math.max(retryDelayMs(policy, attempt), this.#waitAsked() ?? 0);
    this.#core.emit({ type: "auto_retry_start", attempt, maxAttempts: policy.maxRetries, delayMs, errorMessage: errorMessage || "Unknown error" });
    return delayMs;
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
