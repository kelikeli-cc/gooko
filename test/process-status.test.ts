import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { processStatus, statusSlot, TOOL_TAIL_DELAY_MS, toolTailLine } from "../apps/desktop/src/processStatus.ts";

const T0 = 1_700_000_000_000;
const tool = (over: { status?: "running" | "success" | "error"; startedAt?: number; tail?: string } = {}) => ({
  kind: "tool" as const,
  status: "running" as const,
  startedAt: T0,
  ...over,
});

describe("a running tool's output line under its own row", () => {
  it("stays hidden during the tool's first second, so a quick command never flashes", () => {
    assert.equal(toolTailLine(tool({ tail: "line 1" }), T0 + 300), undefined);
    assert.equal(toolTailLine(tool({ tail: "line 1" }), T0 + TOOL_TAIL_DELAY_MS - 1), undefined);
  });

  it("shows the latest line once the tool has run for a second", () => {
    assert.equal(toolTailLine(tool({ tail: "line 1" }), T0 + TOOL_TAIL_DELAY_MS), "line 1");
    assert.equal(toolTailLine(tool({ tail: "line 4" }), T0 + 4200), "line 4");
  });

  it("shows nothing without output, however long the tool runs", () => {
    assert.equal(toolTailLine(tool(), T0 + 5000), undefined);
    assert.equal(toolTailLine(tool({ tail: "  \n" }), T0 + 5000), undefined);
  });

  it("is one line: the last one of whatever arrived", () => {
    assert.equal(toolTailLine(tool({ tail: "first\nsecond\n" }), T0 + 2000), "second");
    assert.equal(toolTailLine(tool({ tail: "10%\r55%" }), T0 + 2000), "55%");
  });

  it("goes away when the tool finishes or fails", () => {
    assert.equal(toolTailLine(tool({ status: "success", tail: "done" }), T0 + 5000), undefined);
    assert.equal(toolTailLine(tool({ status: "error", tail: "boom" }), T0 + 5000), undefined);
  });

  it("needs to know when the tool started", () => {
    assert.equal(toolTailLine(tool({ startedAt: undefined, tail: "line" }), T0 + 5000), undefined);
  });

  it("is decided per tool when two run at once", () => {
    const slow = tool({ startedAt: T0, tail: "slow 2" });
    const late = tool({ startedAt: T0 + 1500, tail: "late 1" });
    assert.deepEqual([toolTailLine(slow, T0 + 2000), toolTailLine(late, T0 + 2000)], ["slow 2", undefined]);
    assert.deepEqual([toolTailLine(slow, T0 + 2600), toolTailLine(late, T0 + 2600)], ["slow 2", "late 1"]);
  });
});

describe("the status line under the process timeline", () => {
  const thinking = (text: string, over: { streaming?: boolean; startedAt?: number } = {}) => ({ kind: "thinking" as const, text, ...over });

  it("never says a running tool's label or output", () => {
    assert.equal(processStatus([tool({ tail: "line 3" })], true, T0 + 3000), undefined);
    assert.equal(processStatus([tool({ tail: "a" }), tool({ tail: "b" })], true, T0 + 3000), undefined);
  });

  it("says what a running tool is for: the thought folded into its row", () => {
    const want = { kind: "thought", text: "Plan the run" };
    // As the steps arrive, and as `foldThoughts` hands the thought to the tool's row.
    assert.deepEqual(processStatus([thinking("**Plan the run**\nStart with the build."), tool({ tail: "line 3" })], true, T0 + 3000), want);
    assert.deepEqual(processStatus([{ ...tool(), thought: { text: "**Plan the run**\nStart with the build." } }], true, T0 + 200), want);
  });

  it("says nothing while a tool runs with no thought before it", () => {
    assert.equal(processStatus([tool()], true, T0 + 200), undefined);
    assert.equal(processStatus([tool({ status: "success" }), tool({ tail: "x" })], true, T0 + 3000), undefined);
    // A thought before narration is a row of its own, not what the tool after it is for.
    assert.equal(processStatus([thinking("Look around."), { kind: "narration" }, tool()], true, T0 + 3000), undefined);
  });

  it("says the one thought two running tools came from", () => {
    const steps = [thinking("Build both targets. Then compare."), tool({ tail: "a 2" }), tool({ tail: "b 1" })];
    assert.deepEqual(processStatus(steps, true, T0 + 3000), { kind: "thought", text: "Build both targets." });
    // The first has finished, the second still runs: still the same thought.
    const later = [thinking("Build both targets. Then compare."), tool({ status: "success" }), tool({ tail: "b 4" })];
    assert.deepEqual(processStatus(later, true, T0 + 5000), { kind: "thought", text: "Build both targets." });
  });

  it("says what a live thought is about once its first sentence is whole", () => {
    assert.deepEqual(processStatus([thinking("**Checking the layout**\nThe rows", { streaming: true, startedAt: T0 })], true, T0 + 500), {
      kind: "thought",
      text: "Checking the layout",
    });
  });

  it("says thinking, then for how long, while a live thought has nothing to quote", () => {
    const steps = [thinking("The rows", { streaming: true, startedAt: T0 })];
    assert.deepEqual(processStatus(steps, true, T0 + 400), { kind: "thinking" });
    assert.deepEqual(processStatus(steps, true, T0 + 3000), { kind: "thinking", forMs: 3000 });
    assert.deepEqual(processStatus([thinking("The rows", { streaming: true })], true, T0 + 3000), { kind: "thinking" });
  });

  it("keeps a thought-through thought while the next step is written", () => {
    assert.deepEqual(processStatus([tool({ status: "success" }), thinking("Run the tests next. Then lint.")], true, T0), {
      kind: "thought",
      text: "Run the tests next.",
    });
    assert.deepEqual(processStatus([thinking("  ")], true, T0), { kind: "thinking" });
  });

  it("does not repeat narration: it is already a row", () => {
    assert.equal(processStatus([tool({ status: "success" }), { kind: "narration" }], true, T0), undefined);
  });

  it("keeps the latest thought between steps: a tool finished, the next message not started", () => {
    const want = { kind: "thought", text: "Plan the run" };
    assert.deepEqual(processStatus([thinking("**Plan the run**\nStart."), tool({ status: "success" })], true, T0 + 9000), want);
    assert.deepEqual(processStatus([thinking("Old."), tool({ status: "success" }), thinking("**Plan the run**"), tool({ status: "error" })], true, T0), want);
    // No thought at all: no line.
    assert.equal(processStatus([tool({ status: "success" }), tool({ status: "success" })], true, T0 + 9000), undefined);
  });

  it("stays out while a retry, compaction or stopped indicator is shown", () => {
    assert.equal(processStatus([thinking("**Plan the run**"), tool({ tail: "x" })], true, T0 + 3000, true), undefined);
    assert.equal(processStatus([thinking("**Plan the run**"), tool({ status: "success" })], true, T0 + 3000, true), undefined);
    assert.equal(processStatus([thinking("**Plan the run**\nThe rows", { streaming: true, startedAt: T0 })], true, T0 + 500, true), undefined);
    assert.equal(processStatus([], true, T0, true), undefined);
  });

  it("says nothing once the turn has finished", () => {
    assert.equal(processStatus([thinking("Run the tests next."), tool({ status: "success" })], false, T0), undefined);
    assert.equal(processStatus([thinking("Run the tests next.")], false, T0), undefined);
    assert.equal(processStatus([], false, T0), undefined);
  });
});

describe("the status line's slot", () => {
  const thought = { kind: "thinking" as const, text: "**Plan the run**" };

  it("is there for a live turn with its timeline open, and only then", () => {
    assert.equal(statusSlot(true, true, [thought]), true);
    assert.equal(statusSlot(true, false, [thought]), false);
    assert.equal(statusSlot(false, true, [thought]), false);
  });

  it("leaves no empty line under tools that no thought led to", () => {
    assert.equal(statusSlot(true, true, [tool({ status: "success" }), tool({ tail: "line 3" })]), false);
    assert.equal(statusSlot(true, true, []), false);
  });

  it("stays from the first thought on, whatever comes after it, so the conversation does not move back", () => {
    const steps = [tool({ status: "success" }), thought, tool(), tool({ status: "success" }), { kind: "narration" as const }];
    const slots = steps.map((_, index) => statusSlot(true, true, steps.slice(0, index + 1)));
    assert.deepEqual(slots, [false, true, true, true, true]);
    assert.equal(statusSlot(true, true, [{ ...tool(), thought }]), true);
  });
});
