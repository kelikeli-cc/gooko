// Where the engine in the tree may differ from the recordings, each with why. Everything else fails the scenario.
export interface Accepted {
  readonly scenario: RegExp;
  /** Matched against a line of `differences` (transcript.ts): `path: expected → actual`. */
  readonly difference: RegExp;
  readonly why: string;
}

export const accepted: readonly Accepted[] = [
  {
    scenario: /^(queue\/a-skill-command|files\/prompt-templates)$/,
    difference: /entries\[\d+\]\.text: .* → "\/(skill:lab-repo-skill|review) /s,
    why: "A plain message is bound to its command by its key, so the person reads what they typed and not the skill or template it became.",
  },
  {
    scenario: /^queue\/(a-skill-command|after-stop|waiting-for-a-free-slot)$/,
    difference: /^notes\.stopped.*\.dropped\[\d+\]\.id: "<id \d+>" → "<id \d+>"$/,
    why: "A queued message has its command's key as its id, so what Stop hands back has the id it had above the composer.",
  },
  {
    scenario: /^delegation\/result-comes-back$/,
    difference: /live\.events\[\+0\]: \(nothing\) → "state \{\\"running\\":true,\\"streaming\\":false\}"$/,
    why: "The app hears that a turn is opening, before the agent has begun it.",
  },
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
  {
    scenario: /^files\/pictures-that-are-(too-big|none)$/,
    difference: /content\[0\].*\[Image(: original| omitted).* → .*\[Image note: /s,
    why: "pi-durable makes pictures fit now, and says what it did in its own words; one only made lighter is no longer called resized by 1.00.",
  },
  {
    scenario: /^files\/pictures-a-tool-reads$/,
    difference: /poster\.png.*\[Image: original.* → .*poster\.png|\(nothing\) → .*\[Image note: |file\.size: /s,
    why: "A picture `read` gives is made to fit where every tool's is, by pi-durable, so what was done is said at the end of the result.",
  },
  {
    scenario: /^files\/pictures-that-are-too-big$/,
    difference: /as the model got them.*"image\/jpeg 44x2000" → "image\/png 44x2000"/,
    why: "pi-durable keeps a PNG a PNG while it fits, where Pi took the smaller of PNG and JPEG.",
  },
];
