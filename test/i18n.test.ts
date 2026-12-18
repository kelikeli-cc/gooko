import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { formatMessage, matchLanguage } from "../apps/desktop/src/i18nFormat.ts";

const table = (lang: string) =>
  JSON.parse(readFileSync(new URL(`../apps/desktop/src/locales/${lang}.json`, import.meta.url), "utf8")) as Record<string, string>;
const en = table("en");
const zh = table("zh-CN");

test("every locale has en.json's keys, placeholders and order (pnpm i18n:check)", () => {
  execFileSync(process.execPath, [fileURLToPath(new URL("../scripts/i18n.mjs", import.meta.url)), "check"], { stdio: "pipe" });
});

test("formatMessage selects *One keys for singular counts and keeps base keys for 0 or plural", () => {
  assert.equal(formatMessage(en, en, "chat.processTools", { count: 1 }), "1 tool");
  assert.equal(formatMessage(en, en, "chat.processTools", { count: 0 }), "0 tools");
  assert.equal(formatMessage(en, en, "chat.processTools", { count: 3 }), "3 tools");
  assert.equal(formatMessage(en, en, "chat.step.calls", { count: 1 }), "Called 1 tool");
  assert.equal(formatMessage(en, en, "chat.step.calls", { count: 2 }), "Called 2 tools");
  assert.equal(formatMessage(en, en, "members.meta", { count: 1, seen: "5m ago" }), "1 device, last active 5m ago");
  assert.equal(formatMessage(en, en, "members.meta", { count: 2, seen: "5m ago" }), "2 devices, last active 5m ago");
  assert.equal(formatMessage(en, en, "mcp.toolsCountFiltered", { shown: 1, total: 1 }), "1/1 tool");
  assert.equal(formatMessage(en, en, "mcp.toolsCountFiltered", { shown: 1, total: 4 }), "1/4 tools");
  assert.equal(formatMessage(zh, en, "chat.step.calls", { count: 1 }), "调用了 1 个工具");
  assert.equal(formatMessage(en, en, "decision.of", { index: 1, total: 1 }), "1 / 1");
});

test("a translation without a key shows English; without a *One key, its own plural form", () => {
  const partial = { "chat.processTools": "{count} outils" };
  assert.equal(formatMessage(partial, en, "chat.processTools", { count: 1 }), "1 outils");
  assert.equal(formatMessage(partial, en, "chat.step.calls", { count: 1 }), "Called 1 tool");
  assert.equal(formatMessage({}, en, "no.such.key"), "no.such.key");
});

test("the system language picks the first one there is a translation for, else English", () => {
  const available = ["en", "zh-CN"] as const;
  assert.equal(matchLanguage(["zh-Hant-TW"], available), "zh-CN");
  assert.equal(matchLanguage(["fr", "zh-CN"], available), "zh-CN");
  assert.equal(matchLanguage(["en-GB", "zh-CN"], available), "en");
  assert.equal(matchLanguage(["en-US", "zh-CN"], available), "en");
  assert.equal(matchLanguage(["ZH-cn"], available), "zh-CN");
  assert.equal(matchLanguage(["fr"], available), "en");
  assert.equal(matchLanguage([], available), "en");
});
