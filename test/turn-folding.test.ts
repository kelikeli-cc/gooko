import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  attachThoughtsToNarration,
  computeTurnDurationMs,
  foldThoughts,
  foldTurnSegments,
  formatSeconds,
  formatTurnDuration,
  mightNeedUserMessageCollapse,
  previewText,
  type RawTurnSegment,
  resolveTurnStop,
  shouldCollapseUserMessageHeight,
  thoughtLine,
  USER_MESSAGE_COLLAPSE_THRESHOLD,
  USER_MESSAGE_COLLAPSED_HEIGHT,
} from "../apps/desktop/src/turnFolding.ts";
import { ownerTodo, stripOwnerTodo } from "../src/shared/owner-todo.ts";

describe("Codex-style turn folding and duration helpers", () => {
  it("never folds while streaming or when a turn has no process steps", () => {
    const segs: RawTurnSegment<string, string, undefined>[] = [
      { kind: "process", key: "p0", steps: ["t1"] },
      { kind: "text", key: "x0", text: "checking..." },
      { kind: "process", key: "p1", steps: ["t2"] },
    ];
    assert.equal(foldTurnSegments(segs, true).folded, false);

    const pureText: RawTurnSegment<string, string, undefined>[] = [{ kind: "text", key: "x0", text: "Hello!" }];
    assert.equal(foldTurnSegments(pureText, false).folded, false);
  });

  it("folds multi-round narration, tools, and intermediate images into one timeline above the final answer", () => {
    const segs: RawTurnSegment<string, string, undefined>[] = [
      { kind: "process", key: "p0", steps: ["th0", "tool0"], images: ["img-a"] },
      { kind: "text", key: "x0", text: "Now updating the PR description:" },
      { kind: "process", key: "p1", steps: ["tool1"] },
      { kind: "text", key: "x1", text: "All checks pass and the PR is ready." },
    ];
    const res = foldTurnSegments(segs, false);
    assert.equal(res.folded, true);
    assert.equal(res.finalText?.text, "All checks pass and the PR is ready.");
    assert.deepEqual(res.processTimeline, [
      { kind: "step", step: "th0" },
      { kind: "step", step: "tool0" },
      { kind: "images", key: "p0-imgs", images: ["img-a"] },
      { kind: "narration", key: "x0", text: "Now updating the PR description:", files: undefined },
      { kind: "step", step: "tool1" },
    ]);
  });

  it("keeps a single round's tool images in the timeline, not beneath the answer that may show them itself", () => {
    const segs: RawTurnSegment<string, string, undefined>[] = [
      { kind: "process", key: "p0", steps: ["th0", "tool0"], images: ["shot-1", "shot-2"] },
      { kind: "text", key: "x0", text: "Verified on simulator." },
    ];
    const res = foldTurnSegments(segs, false);
    assert.equal(res.folded, true);
    assert.equal(res.finalText?.text, "Verified on simulator.");
    assert.deepEqual(res.processTimeline, [
      { kind: "step", step: "th0" },
      { kind: "step", step: "tool0" },
      { kind: "images", key: "p0-imgs", images: ["shot-1", "shot-2"] },
    ]);
  });

  it("folds aborted multi-round turns that end on a process segment cleanly without trailing prose", () => {
    const segs: RawTurnSegment<string, string, undefined>[] = [
      { kind: "process", key: "p0", steps: ["tool0"] },
      { kind: "text", key: "x0", text: "Waiting for CI..." },
      { kind: "process", key: "p1", steps: ["tool1-fail"], images: ["shot-1", "shot-2"] },
    ];
    const res = foldTurnSegments(segs, false);
    assert.equal(res.folded, true);
    assert.equal(res.finalText, undefined);
    assert.equal(res.processTimeline.length, 4);
  });

  it("ignores trailing whitespace-only text segments when determining finalText", () => {
    const segs: RawTurnSegment<string, string, undefined>[] = [
      { kind: "process", key: "p0", steps: ["tool0"] },
      { kind: "text", key: "x0", text: "Real answer" },
      { kind: "text", key: "x1", text: "   \n  " },
    ];
    const res = foldTurnSegments(segs, false);
    assert.equal(res.folded, true);
    assert.equal(res.finalText?.text, "Real answer");
  });

  it("computes and formats turn duration cleanly across Chinese and English", () => {
    const t0 = Date.parse("2026-11-27T10:00:00Z");
    const t1 = Date.parse("2026-11-27T10:00:25Z");
    const t2 = Date.parse("2026-11-27T10:05:48Z");
    const ms = computeTurnDurationMs({ triggerTimestamp: t0, entryTimestamps: [t1, t2], toolResultTimestamps: [] });
    assert.equal(ms, 348_000);
    assert.equal(formatTurnDuration(ms!, "zh-CN"), "5分钟48秒");
    assert.equal(formatTurnDuration(ms!, "en"), "5m 48s");
    // Any other language in its own words (Intl.DurationFormat), not English's.
    assert.equal(formatTurnDuration(ms!, "ja"), "5m48s");

    // Ignores stale trigger timestamps older than 15 minutes before the first assistant entry.
    const staleTrigger = Date.parse("2026-11-27T09:00:00Z");
    const ms2 = computeTurnDurationMs({ triggerTimestamp: staleTrigger, entryTimestamps: [t1, t2], toolResultTimestamps: [] });
    assert.equal(ms2, 323_000);
    assert.equal(formatTurnDuration(42_000, "zh-CN"), "42秒");
    assert.equal(formatTurnDuration(42_000, "en"), "42s");
    assert.equal(formatTurnDuration(3_720_000, "zh-CN"), "1小时2分钟");
    assert.equal(formatTurnDuration(3_720_000, "en"), "1h 2m");
  });

  it("writes whole seconds in the language's words: units that are 0 left out, 0 seconds alone kept", () => {
    assert.equal(formatSeconds(0, "en"), "0s");
    assert.equal(formatSeconds(0, "zh-CN"), "0秒");
    assert.equal(formatSeconds(300, "en"), "5m");
    assert.equal(formatSeconds(3600, "zh-CN"), "1小时");
    // Hours drop the seconds.
    assert.equal(formatSeconds(7322, "en"), "2h 2m");
    assert.equal(formatTurnDuration(200, "en"), "1s");
  });

  it("pre-filters short user messages and applies hysteresis to long rendered heights", () => {
    assert.equal(mightNeedUserMessageCollapse("好的，帮我看下"), false);
    assert.equal(mightNeedUserMessageCollapse("a\nb\nc\nd\ne\nf\ng"), false);
    assert.equal(mightNeedUserMessageCollapse("1\n2\n3\n4\n5\n6\n7\n8\n9"), true);
    assert.equal(mightNeedUserMessageCollapse("x".repeat(140)), true);

    assert.equal(shouldCollapseUserMessageHeight(USER_MESSAGE_COLLAPSED_HEIGHT), false);
    assert.equal(shouldCollapseUserMessageHeight(USER_MESSAGE_COLLAPSE_THRESHOLD), false);
    assert.equal(shouldCollapseUserMessageHeight(USER_MESSAGE_COLLAPSE_THRESHOLD + 1), true);
    assert.equal(shouldCollapseUserMessageHeight(Number.NaN), false);
  });

  it("hands thoughts to the step they led to, joins back-to-back ones, and leaves ones before narration, the end or still live", () => {
    type Step =
      | { kind: "thinking"; key: string; text: string; duration?: number; streaming?: boolean }
      | { kind: "tool"; key: string }
      | { kind: "narration"; key: string };
    const steps: Step[] = [
      { kind: "thinking", key: "a", text: "look first", duration: 2_000 },
      { kind: "thinking", key: "b", text: "then grep", duration: 3_000 },
      { kind: "tool", key: "t1" },
      { kind: "thinking", key: "c", text: "hard part", duration: 60_000 },
      { kind: "tool", key: "t2" },
      { kind: "thinking", key: "d", text: "summing up", duration: 1_000 },
      { kind: "narration", key: "n" },
      { kind: "thinking", key: "e", text: "now", streaming: true },
      { kind: "tool", key: "t3" },
    ];
    const out = foldThoughts(steps);
    assert.deepEqual(
      out.map((s) => [s.kind, s.key, "thought" in s ? s.thought : undefined]),
      [
        ["tool", "t1", { text: "look first\n\nthen grep", duration: 5_000 }],
        ["tool", "t2", { text: "hard part", duration: 60_000 }],
        ["thinking", "d", undefined],
        ["narration", "n", undefined],
        ["thinking", "e", undefined],
        ["tool", "t3", undefined],
      ],
    );
  });

  it("folds a finished thought onto the narration right after it, and only that one", () => {
    type Step =
      | { kind: "thinking"; key: string; text: string; duration?: number; streaming?: boolean }
      | { kind: "tool"; key: string }
      | { kind: "narration"; key: string; text: string };
    const steps: Step[] = [
      { kind: "thinking", key: "a", text: " pulled the merge \n", duration: 4_000 },
      { kind: "narration", key: "n1", text: "Pulled the merge." },
      { kind: "tool", key: "t1" },
      { kind: "narration", key: "n2", text: "No thought before this one." },
      { kind: "thinking", key: "b", text: "   " },
      { kind: "narration", key: "n3", text: "An empty thought is not a link." },
      { kind: "thinking", key: "c", text: "live", streaming: true },
      { kind: "narration", key: "n4", text: "A live thought stays one." },
      { kind: "thinking", key: "d", text: "the end" },
    ];
    assert.deepEqual(
      attachThoughtsToNarration(steps).map((s) => [s.kind, s.key, "thought" in s ? s.thought : undefined]),
      [
        ["narration", "n1", { key: "a", text: "pulled the merge", duration: 4_000 }],
        ["tool", "t1", undefined],
        ["narration", "n2", undefined],
        ["thinking", "b", undefined],
        ["narration", "n3", undefined],
        ["thinking", "c", undefined],
        ["narration", "n4", undefined],
        ["thinking", "d", undefined],
      ],
    );
  });

  it("previews a long tool text by its first or last lines and a character cap", () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
    assert.deepEqual(previewText(`${lines}\n\n`, 4, 1000, "head"), { text: "line 1\nline 2\nline 3\nline 4", hiddenLines: 26, cut: true });
    assert.deepEqual(previewText(lines, 3, 1000, "tail"), { text: "line 28\nline 29\nline 30", hiddenLines: 27, cut: true });
    // Short enough: the whole text, trailing blank lines dropped.
    assert.deepEqual(previewText("ok\n", 4, 1000, "tail"), { text: "ok", hiddenLines: 0, cut: false });
    // One line over is shown whole rather than hidden behind a control as tall as itself.
    assert.deepEqual(previewText("a\nb\nc\nd\ne", 4, 1000, "head"), { text: "a\nb\nc\nd\ne", hiddenLines: 0, cut: false });
    // One long line is cut by characters, from the side that is kept.
    const long = `${"x".repeat(50)}END`;
    assert.deepEqual(previewText(long, 4, 10, "tail"), { text: "…xxxxxxxEND", hiddenLines: 0, cut: true });
    assert.deepEqual(previewText(long, 4, 10, "head"), { text: "xxxxxxxxxx…", hiddenLines: 0, cut: true });
    // Lines the character cap drops count as hidden too; an emoji is never cut in half.
    const wide = Array.from({ length: 12 }, (_, i) => `${i}${"y".repeat(9)}`).join("\n");
    assert.equal(previewText(wide, 10, 25, "tail").hiddenLines, 9);
    assert.equal(previewText("ab😀cd", 4, 3, "head").text, "ab…");
    assert.equal(previewText("ab😀cd", 4, 3, "tail").text, "…cd");
  });

  it("reads the owner's to-do a message ends with and hides it from the text", () => {
    const text = "改好了，截图在上面。\n<!--gooko:todo 看看截图对不对-->";
    assert.equal(ownerTodo(text), "看看截图对不对");
    assert.equal(stripOwnerTodo(text), "改好了，截图在上面。");
    assert.equal(ownerTodo("<!--gooko:todo None-->"), undefined);
    assert.equal(ownerTodo("plain answer"), undefined);
    // An example in the middle of a message is text, not a to-do.
    const example = "写成 `<!--gooko:todo 看看-->` 这样。\n然后继续。";
    assert.equal(ownerTodo(example), undefined);
    assert.equal(stripOwnerTodo(example), example);
  });

  it("tells how a turn ended: stopped, failed, or cut off with tools that never answered", () => {
    assert.deepEqual(resolveTurnStop({ kind: "aborted" }, undefined, false), { kind: "aborted" });
    assert.deepEqual(resolveTurnStop({ kind: "length" }, undefined, false), { kind: "length" });
    assert.deepEqual(resolveTurnStop({ kind: "error", message: "rate limited", raw: "429 rate limited" }, undefined, false), {
      kind: "error",
      message: "rate limited",
      raw: "429 rate limited",
    });
    assert.deepEqual(resolveTurnStop(undefined, true, true), { kind: "cut" });
    assert.equal(resolveTurnStop(undefined, true, false), undefined);
    assert.equal(resolveTurnStop(undefined, undefined, true), undefined);
  });

  it("says a thought in one line: its heading, else its first sentence; a streaming one only once that is complete", () => {
    assert.equal(thoughtLine("**Checking the cabinet hint**\n\nThe hint sits below…"), "Checking the cabinet hint");
    assert.equal(thoughtLine("先确认柜子坐标。然后重新出图"), "先确认柜子坐标。");
    assert.equal(thoughtLine("Let me look at `layout.ts` first. Then build."), "Let me look at layout.ts first.");
    assert.equal(thoughtLine("Let me look at", 80, true), "");
    assert.equal(thoughtLine("**Measuring draw", 80, true), "");
    assert.equal(thoughtLine("**Measuring draw calls**\n", 80, true), "Measuring draw calls");
  });
});
