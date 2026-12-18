// Unified background upkeep coordinator combining memory tidy-up (Dream), background memory capture
// and idle compaction (`/gooko-tidy`) behind one lifecycle handle so `src/gooko.ts` stays lean.
import type { ConversationHost, Launch, SettledRun } from "../conversations.ts";
import type { GookoHome } from "../home.ts";
import { CaptureRunner } from "../memory/capture.ts";
import { DreamRunner } from "../memory/dream.ts";
import { createTidyRunner } from "../memory/recall.ts";
import type { ConversationRow, Store } from "../store.ts";
import { deliveredBy } from "./helpers.ts";

export interface UpkeepDeps {
  readonly home: GookoHome;
  readonly store: Store;
  readonly host: Pick<ConversationHost, "command" | "retire" | "isBusy" | "isRunning" | "internal" | "listChanged">;
  readonly noteTo: (conversationId: string, subject: string, text: string) => void;
  readonly sweepPushOrphans?: () => void;
}

export class UpkeepCoordinator {
  readonly dreams: DreamRunner;
  readonly capture: CaptureRunner;
  readonly #store: Store;
  readonly #host: UpkeepDeps["host"];
  readonly #sweepPushOrphans?: () => void;

  constructor(deps: UpkeepDeps) {
    this.#store = deps.store;
    this.#host = deps.host;
    this.#sweepPushOrphans = deps.sweepPushOrphans;
    this.dreams = new DreamRunner({
      home: deps.home,
      store: deps.store,
      host: deps.host,
      noteTo: (id, text) => deps.noteTo(id, "dream", text),
      report: (id) => void deps.host.internal(id, "/gooko-dream-report").catch(() => undefined),
    });
    this.capture = new CaptureRunner({
      home: deps.home,
      store: deps.store,
      host: deps.host,
      noteTo: (id, text) => deps.noteTo(id, "capture", text),
    });
  }

  start(draining: () => boolean, signal: AbortSignal): void {
    const runTidies = createTidyRunner(
      this.#store,
      (id) => this.#host.isRunning(id),
      (id) => this.#host.internal(id, "/gooko-tidy", 300_000),
    );
    const timer = setInterval(() => {
      if (draining()) return;
      void runTidies();
      this.dreams.tick();
      this.capture.tick();
      this.#sweepPushOrphans?.();
    }, 10 * 60_000);
    timer.unref();
    signal.addEventListener("abort", () => clearInterval(timer));
  }

  launch(row: ConversationRow): Launch | undefined {
    return this.dreams.launch(row) ?? this.capture.launch(row);
  }

  settled(runId: string, run: SettledRun): void {
    this.dreams.settled(runId, run);
    this.capture.settled(runId, run);
  }

  setHold(on: boolean): void {
    this.dreams.setHold(on);
    this.capture.setHold(on);
  }

  inFlight(): string[] {
    return [...this.dreams.inFlight(), ...this.capture.inFlight()];
  }

  async stop(timeoutMs = 10_000): Promise<void> {
    await Promise.allSettled([this.dreams.stop(timeoutMs), this.capture.stop(timeoutMs)]);
  }

  /** Marks delivered routine results once stored in a conversation; notes are confirmed via `BackgroundPump`. */
  stored(row: ConversationRow, entries: readonly unknown[]): readonly number[] {
    if (row.kind !== "main" && row.kind !== "assistant") return [];
    const { runs } = deliveredBy(entries);
    for (const run of runs) this.#store.markScheduleRunDelivered(run);
    if (runs.length > 0) {
      if (this.#store.setUnread(row.id, true)) this.#host.listChanged();
    }
    return runs;
  }
}
