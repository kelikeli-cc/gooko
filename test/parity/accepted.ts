// Where the engine in the tree may differ from the recordings, each with why. Everything else fails the scenario.
export interface Accepted {
  readonly scenario: RegExp;
  /** Matched against a line of `differences` (transcript.ts): `path: expected → actual`. */
  readonly difference: RegExp;
  readonly why: string;
}

export const accepted: readonly Accepted[] = [
  {
    scenario: /^(compaction\/|old-session\/goes-on-to-compact|retry\/context-still-too-long)/,
    difference: /They are all in <root>.*\/history\.jsonl/s,
    why: "A session is a database now, so its messages are written out for bash to search and the note names that file.",
  },
  {
    scenario: /^settle\/stopped-during-the-check$/,
    difference: /"state \{\\"running\\":false.*→ "live \{\\"type\\":\\"agent_settled/,
    why: "Stop ends the check at once. The Pi child went on waiting for its answer, until the server killed it.",
  },
];
