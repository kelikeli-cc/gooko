// Fenced code blocks as CommonMark reads them (src/shared/markdown-fences.ts), shared by the server and the desktop.
import assert from "node:assert/strict";
import test from "node:test";
import { fenceReader, withoutFencedBlocks } from "../src/shared/markdown-fences.ts";

const fenced = (lines: string[]) => {
  const inFence = fenceReader();
  return lines.map((line) => inFence(line));
};

test("a fence closes only on a bare line of the same character, at least as long", () => {
  assert.deepEqual(fenced(["````", "```", "~~~~", "```` js", "````", "after"]), [true, true, true, true, true, false]);
  assert.deepEqual(fenced(["~~~", "```", "~~~~~", "after"]), [true, true, true, false]);
  assert.deepEqual(fenced(["  1. step", "     ```bash", "     ls", "     ```", "  2. next"]), [false, true, true, true, false]);
  assert.deepEqual(fenced(["```js\r", "code\r", "```\r", "after\r"]), [true, true, true, false], "CRLF lines");
});

test("inline backticks do not open a fence, and an open one runs to the end", () => {
  assert.deepEqual(fenced(["```a``` b", "c"]), [false, false]);
  assert.deepEqual(fenced(["~~~ a`b", "c"]), [true, true]);
  assert.equal(withoutFencedBlocks("a\n```\ncode\n```\nb\n```\nstreaming"), "a\n\n\n\nb\n\n");
});
