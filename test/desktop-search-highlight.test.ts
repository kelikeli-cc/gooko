// A search in the desktop app: which words are highlighted in the messages, and which folded tool steps a jump opens.
import assert from "node:assert/strict";
import { test } from "node:test";
import { revealKeys } from "../apps/desktop/src/views/conversation/useRevealSteps.ts";
import { searchTerms } from "../apps/desktop/src/views/conversation/useSearchHighlights.ts";
import { toolStepOf } from "../src/shared/tool-step.ts";

test("the query's words, CJK ones in pieces, and what the server marked, longest first", () => {
  const hit = (snippet: string, spans: [number, number][]) => ({ snippet, highlights: spans }) as never;
  assert.deepEqual(searchTerms("修复OAuth登录", []), ["oauth", "修复", "登录"]);
  assert.deepEqual(searchTerms("证书，续费 ＡＰＩ", []), ["api", "证书", "续费"]);
  assert.deepEqual(searchTerms("c++ ，", []), ["c++", "，"], "words without CJK as typed");
  assert.deepEqual(searchTerms("cafe", [hit("un café noir", [[3, 7]])]), ["cafe", "café"]);
});

test("a jump to a tool call opens the groups with that message's calls, not a jump to text", () => {
  const entries = [
    {
      seq: 10,
      parts: [
        { type: "text" as const, text: "先查一下" },
        { type: "tool_call" as const, callId: "call-1", name: "bash", args: {}, step: toolStepOf("bash", {}) },
      ],
    },
    { seq: 11, parts: [{ type: "text" as const, text: "找到了" }] },
  ];
  const segments = [
    { kind: "text", key: "txt-0" },
    { kind: "process", key: "proc-1", steps: [{ key: "call-1" }] },
    { kind: "process", key: "proc-3", steps: [{ key: "call-2" }] },
  ];
  assert.deepEqual(revealKeys(entries, segments, false, 10), ["proc-1"]);
  assert.deepEqual(revealKeys(entries, segments, true, 10), ["proc-1", "__turn"]);
  assert.deepEqual(revealKeys(entries, segments, false, 11), []);
});
