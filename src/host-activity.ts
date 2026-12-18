// Who is at the host Mac's keyboard and mouse: a person, or Gooko's own computer control. macOS's HID idle time counts
// both alike, so computer control notes each input it sends here and the rest is a person's. Computer control waits
// while a person is typing; presence (src/server.ts) does not take the host's Gooko app as someone at it when only the
// agent has been.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** The desktop app's own idle-away time (apps/desktop/electron/presence.ts): input this old no longer keeps it `present`. */
export const HOST_IDLE_AWAY_MS = 120_000;
/** How long the agent's input may still keep the app `present`: its idle-away time plus how often it looks (15 s). */
const AGENT_PRESENT_MS = HOST_IDLE_AWAY_MS + 15_000;
/** Input this soon after the agent's is still taken as the agent's. */
const AGENT_SLACK_MS = 600;
const IDLE_CACHE_MS = 250;
const SAMPLE_MS = 5_000;

/** macOS HID idle time in milliseconds (`ioreg`), undefined elsewhere or when it can't be read. */
async function readHidIdleMs(): Promise<number | undefined> {
  if (process.platform !== "darwin") return undefined;
  try {
    const { stdout } = await execFileAsync("ioreg", ["-c", "IOHIDSystem", "-d", "4"], { timeout: 1_500 });
    const match = stdout.match(/"HIDIdleTime"\s*=\s*(\d+)/);
    return match ? Math.floor(Number(match[1]) / 1_000_000) : undefined;
  } catch {
    return undefined;
  }
}

export class HostActivity {
  readonly #readIdleMs: () => Promise<number | undefined>;
  readonly #now: () => number;
  readonly #sampleMs: number;
  readonly #listeners = new Set<() => void>();
  #agentCalls = 0;
  #lastAgentInputAt = 0;
  #lastPersonInputAt = 0;
  #idleCache: { at: number; ms: number | undefined } = { at: 0, ms: undefined };
  #sampler: ReturnType<typeof setInterval> | undefined;
  #agentAlone = false;
  #stopped = false;

  constructor(options: { readonly readIdleMs?: () => Promise<number | undefined>; readonly now?: () => number; readonly sampleMs?: number } = {}) {
    this.#readIdleMs = options.readIdleMs ?? readHidIdleMs;
    this.#now = options.now ?? Date.now;
    this.#sampleMs = options.sampleMs ?? SAMPLE_MS;
  }

  /**
   * Computer control is about to send input; call what it returns once that call is over. The idle time is read first:
   * input until now that is not the agent's was a person's, and after this it would be hidden under the agent's.
   */
  async agentInput(): Promise<() => void> {
    await this.#sample();
    this.#agentCalls += 1;
    this.#lastAgentInputAt = this.#now();
    this.#update();
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      this.#agentCalls -= 1;
      this.#lastAgentInputAt = this.#now();
      this.#update();
    };
  }

  /** Whether a person (not the agent) has used the keyboard or mouse within `withinMs`. */
  async personActive(withinMs: number): Promise<boolean> {
    await this.#sample();
    return this.#lastPersonInputAt > 0 && this.#now() - this.#lastPersonInputAt < withinMs;
  }

  /**
   * Whether the host's recent input is the agent's alone: computer control is driving it, or did recently enough to keep
   * the app `present`, and no person's input has been seen within the idle-away time. The host's Gooko app then reports
   * `present` for nobody. A person's input in the middle of a call can't be told from the agent's and is missed.
   */
  agentAlone(): boolean {
    if (!this.#agentRecent()) return false;
    const now = this.#now();
    return this.#lastPersonInputAt === 0 || now - this.#lastPersonInputAt >= HOST_IDLE_AWAY_MS;
  }

  /** Called whenever `agentAlone` changes (within a few seconds of it). */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  stop(): void {
    this.#stopped = true;
    this.#stopSampler();
  }

  #agentRecent(): boolean {
    return this.#agentCalls > 0 || (this.#lastAgentInputAt > 0 && this.#now() - this.#lastAgentInputAt < AGENT_PRESENT_MS);
  }

  #stopSampler(): void {
    if (this.#sampler) clearInterval(this.#sampler);
    this.#sampler = undefined;
  }

  /** Reads the idle time; input newer than the agent's last (none of its calls under way) was a person's. */
  async #sample(): Promise<void> {
    const now = this.#now();
    if (now - this.#idleCache.at >= IDLE_CACHE_MS) this.#idleCache = { at: now, ms: await this.#readIdleMs() };
    const idleMs = this.#idleCache.ms;
    if (this.#stopped || idleMs === undefined || this.#agentCalls > 0) return;
    const lastInputAt = this.#idleCache.at - idleMs;
    if (lastInputAt > this.#lastAgentInputAt + AGENT_SLACK_MS && lastInputAt > this.#lastPersonInputAt) {
      this.#lastPersonInputAt = lastInputAt;
      this.#update();
    }
  }

  #update(): void {
    if (this.#stopped) return;
    const alone = this.agentAlone();
    const watching = this.#agentRecent();
    // Watched only while the agent's input could account for the idle time: to see a person come back, and its end.
    if (watching && !this.#sampler) {
      this.#sampler = setInterval(() => void this.#sample().then(() => this.#update()), this.#sampleMs);
      this.#sampler.unref?.();
    } else if (!watching) {
      this.#stopSampler();
    }
    if (alone === this.#agentAlone) return;
    this.#agentAlone = alone;
    for (const listener of [...this.#listeners]) listener();
  }
}
