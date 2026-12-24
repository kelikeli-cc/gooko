// The work of a turn, from its first message until nothing is left to do, or until all that is left is a question.
import type { Submission } from "@earendil-works/pi-durable";
import type { Input } from "./notes.ts";

/** From a run's first message until nothing is left to do. */
export interface Run {
  readonly stop: AbortController;
  /** Durable is at work on it. */
  busy: boolean;
  /** All it has left is a question to its person (`Rests`): what goes on after that is another run. */
  readonly rested: PromiseWithResolvers<void>;
  /** Steers handed over between two requests. */
  readonly asked: { readonly submission: Submission; readonly input: Input }[];
}

export const newRun = (busy: boolean): Run => ({ stop: new AbortController(), busy, rested: Promise.withResolvers(), asked: [] });
