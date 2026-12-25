// What the turn of a conversation is doing, as one value. A compaction is not a phase of it: one may go on beside any
// of these (`Compactor`), within a run that is due it or by itself when its person asked for it.
import type { LeftRun } from "./cut-off.ts";
import type { Run } from "./run.ts";

/** What would begin a turn, sent while one that is over has yet to end. */
type Later = () => Promise<void>;

type Phase =
  | { readonly is: "idle" }
  | { readonly is: "running"; readonly run: Run }
  /** All that is left is a question: over for everyone, until its person answers or something else comes first. */
  | { readonly is: "resting"; readonly callId: string }
  /** Something else came first: the question's call ends unanswered, and the turn with it. */
  | { readonly is: "unasking"; readonly run: Run; readonly after: Later[] }
  /** The run is over for everyone but the extensions, who hear of it now. */
  | { readonly is: "settling"; readonly after: Later[] };

/** What may follow what. */
const NEXT: { readonly [From in Phase["is"]]: readonly Phase["is"][] } = {
  idle: ["running", "resting"],
  // Idle: it could not begin.
  running: ["resting", "settling", "idle"],
  resting: ["running", "unasking"],
  unasking: ["running", "idle"],
  settling: ["idle"],
};

export class Turn {
  #now: Phase = { is: "idle" };
  /** The run the last agent died in, until one of this agent goes on with it or ends it. */
  left: LeftRun | undefined;

  /** Throws where it would put one run in the place of another: a fault of ours, which must not go on unseen. */
  to(next: Phase): void {
    if (!NEXT[this.#now.is].includes(next.is)) throw new Error(`The agent is ${this.#now.is} and cannot be ${next.is} next.`);
    this.#now = next;
  }

  /** The one at work. */
  get run(): Run | undefined {
    return "run" in this.#now ? this.#now.run : undefined;
  }

  /** The call a turn that rests waits for. */
  get restsOn(): string | undefined {
    return this.#now.is === "resting" ? this.#now.callId : undefined;
  }

  /** It is over in a moment, and no other may begin before: what would goes `later`. */
  get isEnding(): boolean {
    return "after" in this.#now;
  }

  /** Nothing goes on, rests on a question or is left to go on with. */
  get isFree(): boolean {
    return this.#now.is === "idle" && !this.left;
  }

  /** Done once what ends now has ended. */
  later(send: Later): Promise<void> {
    const done = Promise.withResolvers<void>();
    this.#after.push(() => send().then(done.resolve, done.reject));
    return done.promise;
  }

  /** What ended has ended, and `next` is at work, if anything: what came meanwhile. */
  ended(next?: Run): readonly Later[] {
    const after = this.#after;
    this.to(next ? { is: "running", run: next } : { is: "idle" });
    return after;
  }

  get #after(): Later[] {
    if (!("after" in this.#now)) throw new Error(`The agent is ${this.#now.is}: nothing ends.`);
    return this.#now.after;
  }
}
