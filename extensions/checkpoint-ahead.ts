// Writes a long-term conversation's checkpoint while its person goes on talking: it takes a model minutes, and a
// message sent during a compaction waits for its end. Once it is written, the compaction itself takes a moment: the
// checkpoint takes the place of what it was written from, and what was said meanwhile stays as it is. When that can be
// done is the agent's to say (`betweenTurns`, src/agent/compactor.ts).
import {
  type CompactionResult,
  DEFAULT_COMPACTION_SETTINGS,
  type ExtensionAPI,
  type ExtensionContext,
  type SessionBeforeCompactEvent,
} from "@earendil-works/pi-coding-agent";
import { prepareCompaction } from "../src/agent/compaction.ts";
import type { CompactOptionsGiven } from "../src/agent/compactor.ts";
import { logToHost } from "./host.ts";

type Preparation = SessionBeforeCompactEvent["preparation"];
type Entries = SessionBeforeCompactEvent["branchEntries"];

export interface Checkpoint {
  readonly compaction: CompactionResult;
  /** No compaction takes it: what it cost is counted by itself. */
  readonly drop: () => void;
}

type Write = (ctx: ExtensionContext, preparation: Preparation, signal: AbortSignal) => Promise<Checkpoint>;

interface Ahead {
  /** The compaction it follows: once there is a newer one, this is of no use. */
  readonly after: string | undefined;
  readonly firstKeptEntryId: string;
  readonly stop: AbortController;
  readonly written: Promise<Checkpoint>;
  isWritten: boolean;
}

/** One takes a minute or two, up to four when written twice. Past this its provider hangs, and no other can begin meanwhile. */
export const CHECKPOINT_LIMIT_MS = 5 * 60_000;

const lastCompaction = (entries: Entries) => entries.findLast((entry) => entry.type === "compaction")?.id;

export class CheckpointAhead {
  readonly #pi: ExtensionAPI;
  readonly #write: Write;
  #ahead: Ahead | undefined;
  /** Handed to a compaction that is not stored yet. */
  #taken: Checkpoint | undefined;

  constructor(pi: ExtensionAPI, write: Write) {
    this.#pi = pi;
    this.#write = write;
    pi.on("session_compact", () => {
      this.#taken = undefined;
    });
    pi.on("session_compact_failed", () => {
      this.#taken?.drop();
      this.#taken = undefined;
    });
    pi.on("session_shutdown", () => {
      this.#ahead = undefined;
    });
  }

  /**
   * Begins to write one from the conversation as it is now, unless one is under way or there is nothing to sum up. With
   * one that is written and still here (the compaction that wanted it was stopped), the conversation is compacted.
   */
  begin(ctx: ExtensionContext): void {
    if (!ctx.isIdle()) return;
    if (this.#ahead) {
      if (this.#ahead.isWritten) this.#compact(ctx, this.#ahead);
      return;
    }
    const session = ctx.sessionManager;
    const keepRecentTokens = this.#pi.getSettings().compaction?.keepRecentTokens ?? DEFAULT_COMPACTION_SETTINGS.keepRecentTokens;
    const read = { projection: session.buildSessionProjection(), getBranch: () => session.getBranch(), getLeafEntry: () => session.getLeafEntry() };
    const preparation = prepareCompaction(read, { ...DEFAULT_COMPACTION_SETTINGS, keepRecentTokens });
    if (!preparation) return;
    const stop = new AbortController();
    const ahead: Ahead = {
      after: lastCompaction(session.getBranch()),
      firstKeptEntryId: preparation.firstKeptEntryId,
      stop,
      written: this.#write(ctx, preparation, stop.signal),
      isWritten: false,
    };
    this.#ahead = ahead;
    const limit = setTimeout(() => {
      logToHost("checkpoint-late given up, the next turn begins another");
      stop.abort();
    }, CHECKPOINT_LIMIT_MS);
    limit.unref();
    void ahead.written
      .finally(() => clearTimeout(limit))
      .then(
        () => {
          ahead.isWritten = true;
          this.#compact(ctx, ahead);
        },
        () => {
          // Too late, or dropped: Pi's own summary would ask the same provider, and be waited for.
          if (stop.signal.aborted) {
            if (this.#ahead === ahead) this.#ahead = undefined;
            return;
          }
          // Pi's own summary comes instead, which is waited for: only when that can begin at once, not after a turn that
          // its person may be about to redirect. Else the next turn begins another checkpoint.
          let isNow = true;
          let hasBegun = false;
          this.#compact(ctx, ahead, () => {
            hasBegun = isNow;
            return isNow;
          });
          isNow = false;
          if (!hasBegun && this.#ahead === ahead) this.#ahead = undefined;
        },
      );
  }

  /**
   * What a compaction asked for now can use: undefined when there is nothing, or it is of a conversation that has been
   * compacted since. One still being written is waited for, which is sooner than another. Throws when it failed. With
   * `isOwn` the compaction needs one of its own.
   */
  async take({ branchEntries, signal }: Pick<SessionBeforeCompactEvent, "branchEntries" | "signal">, isOwn: boolean): Promise<CompactionResult | undefined> {
    const ahead = this.#ahead;
    if (!ahead || signal.aborted) return undefined;
    if (isOwn || !this.#fits(ahead, branchEntries)) {
      this.#drop(ahead);
      return undefined;
    }
    const stopped = Promise.withResolvers<undefined>();
    const onStop = () => stopped.resolve(undefined);
    signal.addEventListener("abort", onStop, { once: true });
    try {
      const checkpoint = await Promise.race([ahead.written, stopped.promise]);
      // Stopped by its person: that ends the compaction, and the checkpoint is there for the next.
      if (!checkpoint || signal.aborted) return undefined;
      this.#ahead = undefined;
      this.#taken = checkpoint;
      return checkpoint.compaction;
    } catch (error) {
      this.#ahead = undefined;
      throw error;
    } finally {
      signal.removeEventListener("abort", onStop);
    }
  }

  #fits({ after, firstKeptEntryId }: Ahead, entries: Entries): boolean {
    return after === lastCompaction(entries) && entries.some((entry) => entry.id === firstKeptEntryId);
  }

  #drop(ahead: Ahead): void {
    if (this.#ahead === ahead) this.#ahead = undefined;
    ahead.stop.abort();
    void ahead.written.then(
      (checkpoint) => checkpoint.drop(),
      () => undefined,
    );
  }

  /** Has the conversation compacted once nothing is at work in it, which asks for the checkpoint (`take`). */
  #compact(ctx: ExtensionContext, ahead: Ahead, isWanted = () => true): void {
    if (this.#ahead !== ahead) return;
    if (!this.#fits(ahead, ctx.sessionManager.getBranch())) {
      this.#drop(ahead);
      return;
    }
    const options: CompactOptionsGiven = {
      betweenTurns: () => this.#ahead === ahead && this.#fits(ahead, ctx.sessionManager.getBranch()) && isWanted(),
      onError: (error) => logToHost(`compaction-failed ${error.message}`),
    };
    ctx.compact(options);
  }
}
