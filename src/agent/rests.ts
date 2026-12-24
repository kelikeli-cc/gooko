// A turn whose only work left is a question to its person: over for everyone, and gone on with once it is answered,
// minutes or days later, in this process or the next. The question's call is parked in Durable meanwhile
// (`ToolCalls`); this knows which turn it belongs to, and wakes it.
import { type Harness, LiveDoc, type LiveState } from "@earendil-works/pi-durable";
import { type Core, ctx } from "./core.ts";
import { asksPerson, Wake } from "./tool-calls.ts";

/** The question a turn waits on with nothing else left to do in it, going by what the store has. */
export function restsOn(live: LiveState | undefined): string | undefined {
  const left = live?.run ? (live.tools ?? []).filter((call) => call.entry === undefined) : [];
  return left.every((call) => call.taskId !== undefined && asksPerson(call.name)) ? left[0]?.callId : undefined;
}

interface Rest<Run> {
  readonly run: Run;
  readonly callId: string;
  readonly goesOn: PromiseWithResolvers<boolean>;
  readonly over: PromiseWithResolvers<void>;
}

export class Rests<Run> {
  readonly #harness: Harness;
  readonly #core: Core;
  #now: Rest<Run> | undefined;
  /** The last one, on its way to go on or to end. */
  #last: Rest<Run> | undefined;

  constructor(harness: Harness, core: Core) {
    this.#harness = harness;
    this.#core = core;
  }

  /** The call the turn waits for, while it rests. */
  get callId(): string | undefined {
    return this.#now?.callId;
  }

  begin(run: Run, callId: string): void {
    this.#now = { run, callId, goesOn: Promise.withResolvers(), over: Promise.withResolvers() };
    this.#last = this.#now;
  }

  /** It is at work again: the turn. */
  leave(): Run | undefined {
    const run = this.#now?.run;
    this.#now = undefined;
    return run;
  }

  /** What the call goes on with, once the turn is at work: the answer, or (false) something else came first. */
  async goesOn(): Promise<boolean> {
    return (await this.#last?.goesOn.promise) === true;
  }

  async wake(answered: boolean): Promise<void> {
    if (!this.#last) return;
    const { callId, goesOn } = this.#last;
    goesOn.resolve(answered);
    const live = await this.#harness.snapshot(LiveDoc, this.#core.root.id, ctx);
    const taskId = live?.tools?.find((call) => call.callId === callId)?.taskId;
    if (taskId !== undefined) await this.#harness.signal(taskId, Wake, callId, true, ctx);
  }

  /** The turn that rested has ended. */
  ended(): void {
    this.#last?.over.resolve();
  }

  get over(): Promise<void> | undefined {
    return this.#last?.over.promise;
  }
}
