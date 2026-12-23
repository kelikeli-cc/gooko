// A wake-up's line in the reader's language. The iOS app words the same cases (TriggerLineTests.swift), so one label
// never reads differently on the two.
import assert from "node:assert/strict";
import { test } from "node:test";
import en from "../apps/desktop/src/locales/en.json" with { type: "json" };
import zh from "../apps/desktop/src/locales/zh-CN.json" with { type: "json" };
import { triggerWords } from "../apps/desktop/src/views/conversation/triggerWords.ts";
import type { TriggerLine } from "../src/shared/system-trigger.ts";
import cases from "./fixtures/trigger-words.json" with { type: "json" };

type T = Parameters<typeof triggerWords>[1];
const say = (words: Record<string, string>): T =>
  ((key: string, vars?: Record<string, string | number>) => (words[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(vars?.[name] ?? ""))) as T;

test("every label is worded, the same as the iOS app words it", () => {
  for (const { line, ...words } of cases) {
    const lines = [line as TriggerLine];
    assert.deepEqual({ zh: triggerWords(lines, say(zh)), en: triggerWords(lines, say(en)) }, words);
  }
});

test("what several wake-ups say stands on one line", () => {
  const lines: TriggerLine[] = [
    { label: "jobs", count: 2 },
    { label: "pr", number: 42 },
  ];
  assert.equal(triggerWords(lines, say(en)), "2 background commands ended · PR #42 follow-up");
});
