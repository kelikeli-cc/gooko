// A checkpoint brought up to date by its changes (extensions/checkpoint-changes.ts): what the model does not mention
// is still there afterwards, word for word.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CLOSING_LINES, longTermSummary } from "../extensions/long-term-summary.ts";

const BEFORE = [
  "## Open\n- 2026-11-20 passport to renew before 2027-03-01\n- 2026-11-28 offered to sort the photos\n- 2026-12-01 train to book\n  - window seat\n- 2027-01-15 decide on the course",
  "## Unanswered\n- 2026-12-08 try the new CI cache",
  "## Settled\n- 2026-11-30 dentist paid",
  "## Standing\n- replies in English\n- short answers\n- keep the answers short",
  "## Reference\n(none)",
  "## Current turn\n- asked for the weather",
].join("\n\n");

const input = {
  messagesToSummarize: [{ role: "user" as const, content: "the train is booked", timestamp: 1 }],
  turnPrefixMessages: [],
  isSplitTurn: false,
  previousSummary: `${BEFORE}\n\n${CLOSING_LINES}`,
};

test("what changed is changed, and every other line stays as it was", async () => {
  const asked: string[] = [];
  const { summary, remember } = await longTermSummary(input, { today: "2026-12-10" }, async (prompt) => {
    asked.push(prompt);
    return [
      "SET [3] [3] - 2026-12-01 train booked, seat 12A",
      "MOVE 3 Settled",
      "MOVE 2 Unanswered",
      "SET 2 2026-11-28 offered to sort the photos by year",
      "MOVE 4 Unanswered",
      "DEL 9",
      "ADD Open 2026-12-10 hotel to book",
      "  - near the station",
      "",
      "  ADD Settled - 2026-12-10 chose the early train",
      "ADD To remember 2026-12-10 Alice prefers early trains",
    ].join("\n");
  });
  assert.equal(asked.length, 1);
  assert.match(asked[0]!, /\[3\] - 2026-12-01 train to book\n {2}- window seat/);
  assert.equal(
    summary,
    [
      "## Open\n- 2026-11-20 passport to renew before 2027-03-01\n- 2026-12-10 hotel to book\n  - near the station",
      // An offer's five days begin now, whatever date it had under Open; a date ahead is not lost.
      "## Unanswered\n- 2026-12-10 offered to sort the photos by year\n- 2027-01-15 decide on the course\n- 2026-12-08 try the new CI cache",
      "## Settled\n- 2026-12-10 chose the early train\n- 2026-12-01 train booked, seat 12A\n- 2026-11-30 dentist paid",
      "## Standing\n- replies in English\n- short answers",
      "## Reference\n(none)",
      CLOSING_LINES,
    ].join("\n\n"),
  );
  assert.deepEqual(remember, ["- 2026-12-10 Alice prefers early trains"]);
});

test("a checkpoint from before its closing lines said which messages are newer goes on without its old ending", async () => {
  const previousSummary = `${BEFORE}\n\n${CLOSING_LINES.split("\n").at(-1)}`;
  const { summary } = await longTermSummary({ ...input, previousSummary }, { today: "2026-12-10" }, async () => "DEL 2");
  assert.ok(summary.endsWith(`## Reference\n(none)\n\n${CLOSING_LINES}`), summary.slice(-200));
});

test("a reply that is not clear about what changes is not guessed at: the checkpoint is asked for in full", async () => {
  const whole = "## Open\n- written anew\n\n## Settled\n(none)";
  const unclear = [
    ...["DEL 2\nI also tidied up a little.", "DEL 2\n\n  All else is as it was.", "DEL 99", "MOVE 2 Done", "Nothing to change.", ""],
    // The line would be gone: what was under Current turn is taken out, and To remember leaves the checkpoint.
    ...["MOVE 1 Current turn", "MOVE 7 To remember", "SET 10 asked for the weather and the tides"],
    // One of the two is a slip in the number.
    ...["SET 3 train booked\nSET 3 hotel booked", "SET 3 train booked\nDEL 3"],
  ];
  for (const reply of unclear) {
    const replies = [reply, whole];
    const { summary } = await longTermSummary(input, { today: "2026-12-10" }, async () => replies.shift()!);
    assert.equal(summary, `${whole}\n\n${CLOSING_LINES}`, reply);
  }
});

test("a list of changes that could not be had does not cost the conversation its checkpoint", async () => {
  let asked = 0;
  const { summary } = await longTermSummary(input, { today: "2026-12-10" }, async () => {
    asked += 1;
    if (asked === 1) throw new Error("the summary request ended with length");
    return "## Open\n- written anew";
  });
  assert.match(summary, /written anew/);
});
