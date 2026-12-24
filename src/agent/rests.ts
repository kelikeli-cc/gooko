// A turn whose only work left is a question to its person: over for everyone, and gone on with once it is answered,
// minutes or days later, in this process or the next. The question's call is parked in Durable meanwhile
// (`ToolCalls`); this knows which turn it belongs to, and wakes it.
import { type Harness, LiveDoc, type LiveState, type SubmissionId } from "@earendil-works/pi-durable";
import { type Core, ctx } from "./core.ts";
import { asksPerson, Wake } from "./tool-calls.ts";

/** The question a turn waits on with nothing else left to do in it, going by what the store has. */
export function restsOn(live: LiveState | undefined): string | undefined {
  const left = live?.run ? (live.tools ?? []).filter((call) => call.entry === undefined) : [];
  const [call] = left;
  return left.length === 1 && call?.taskId !== undefined && asksPerson(call.name) ? call.callId : undefined;
}

interface Rest {
  readonly callId: string;
  readonly goesOn: PromiseWithResolvers<boolean>;
}

export class Rests {
  readonly #harness: Harness;
  readonly #core: Core;
  #now: Rest | undefined;
  /** The last one, on its way to go on or to end. */
  #last: Rest | undefined;

  constructor(harness: Harness, core: Core) {
    this.#harness = harness;
    this.#core = core;
  }

  /** The call the turn waits for, while it rests. */
  get callId(): string | undefined {
    return this.#now?.callId;
  }

  begin(callId: string): void {
    this.#now = { callId, goesOn: Promise.withResolvers() };
    this.#last = this.#now;
  }

  /** The turn is at work again. */
  leave(): void {
    this.#now = undefined;
  }

  /** What the call goes on with, once the turn is at work: the answer, or (false) something else came first. */
  async goesOn(signal: AbortSignal | undefined): Promise<boolean> {
    if (!this.#last) return false;
    const over = Promise.withResolvers<never>();
    const abort = () => over.reject(signal?.reason);
    if (signal?.aborted) abort();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      return await Promise.race([this.#last.goesOn.promise, over.promise]);
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  }

  /** Returns what the turn was given to answer. */
  async wake(answered: boolean): Promise<readonly SubmissionId[]> {
    if (!this.#last) return [];
    const { callId, goesOn } = this.#last;
    goesOn.resolve(answered);
    const live = await this.#harness.snapshot(LiveDoc, this.#core.root.id, ctx);
    const taskId = live?.tools?.find((call) => call.callId === callId)?.taskId;
    if (taskId !== undefined) await this.#harness.signal(taskId, Wake, callId, true, ctx);
    return live?.run?.inputs ?? [];
  }
}
