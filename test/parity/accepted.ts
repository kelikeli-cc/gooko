// Where the engine in the tree may differ from the recordings, each with why. Everything else fails the scenario.
export interface Accepted {
  readonly scenario: RegExp;
  /** Matched against a line of `differences` (transcript.ts): `path: expected → actual`. */
  readonly difference: RegExp;
  readonly why: string;
}

export const accepted: readonly Accepted[] = [];
