import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { formatMessage, matchLanguage, regionalLocale } from "../apps/desktop/src/i18nFormat.ts";

const table = (lang: string) =>
  JSON.parse(readFileSync(new URL(`../apps/desktop/src/locales/${lang}.json`, import.meta.url), "utf8")) as Record<string, string>;
const en = table("en");
const zh = table("zh-CN");

test("pnpm i18n check holds the iOS copy rules the iOS tests hold (no middle dot, a singular with its plural's specifiers) and finds a term given twice", () => {
  const repo = fileURLToPath(new URL("..", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "gooko-i18n-"));
  try {
    for (const path of [
      "scripts/i18n.mjs",
      "src",
      "apps/desktop/src",
      "apps/desktop/electron/main-text.ts",
      "apps/ios/Gooko",
      "apps/ios/GookoShareExtension",
    ]) {
      cpSync(join(repo, path), join(dir, path), { recursive: true });
    }
    const strings = (lang: string) => join(dir, `apps/ios/Gooko/Resources/${lang}.lproj/Localizable.strings`);
    const desktopZhPath = join(dir, "apps/desktop/src/locales/zh-CN.json");
    const mainTextPath = join(dir, "apps/desktop/electron/main-text.ts");
    const original = {
      en: readFileSync(strings("en"), "utf8"),
      zh: readFileSync(strings("zh-Hans"), "utf8"),
      desktopZh: readFileSync(desktopZhPath, "utf8"),
      mainText: readFileSync(mainTextPath, "utf8"),
    };
    const check = (edit: { en?: [string, string]; zh?: [string, string]; desktopZh?: [string, string]; mainText?: [string, string] }) => {
      writeFileSync(strings("en"), edit.en ? original.en.replace(...edit.en) : original.en);
      writeFileSync(strings("zh-Hans"), edit.zh ? original.zh.replace(...edit.zh) : original.zh);
      writeFileSync(desktopZhPath, edit.desktopZh ? original.desktopZh.replace(...edit.desktopZh) : original.desktopZh);
      writeFileSync(mainTextPath, edit.mainText ? original.mainText.replace(...edit.mainText) : original.mainText);
      try {
        execFileSync(process.execPath, [join(dir, "scripts/i18n.mjs"), "check"], { stdio: "pipe" });
        return "";
      } catch (error) {
        return String((error as { stderr?: Buffer }).stderr ?? error);
      }
    };
    assert.equal(check({}), "");
    assert.match(
      check({ zh: ['"devices.onlineCount.one" = "%lld 台在线";', '"devices.onlineCount.one" = "%lld 台·在线";'] }),
      /zh-Hans\.lproj\/Localizable\.strings: devices\.onlineCount\.one has a middle dot/,
    );
    assert.match(
      check({ en: ['"devices.onlineCount.one" = "%lld online";', '"devices.onlineCount.one" = "%lld · online";'] }),
      /en\.lproj\/Localizable\.strings: devices\.onlineCount\.one has a middle dot/,
    );
    // L10n.plural passes the singular as many arguments as the plural: one without them still has to agree.
    assert.match(
      check({
        en: ['"devices.onlineCount.one" = "%lld online";', '"devices.onlineCount.one" = "One online";'],
        zh: ['"devices.onlineCount.one" = "%lld 台在线";', '"devices.onlineCount.one" = "一台在线";'],
      }),
      /devices\.onlineCount\.one has other format specifiers than devices\.onlineCount\.other/,
    );
    // Ellipsis hygiene: single Unicode … only (no six-dot ……) and EN/ZH symmetry across Desktop, iOS, and Electron.
    assert.match(
      check({ zh: ['"tasks.park" = "稍后";', '"tasks.park" = "稍后……";'] }),
      /zh-Hans\.lproj\/Localizable\.strings: tasks\.park has six-dot ellipsis/,
    );
    assert.match(check({ zh: ['"tasks.park" = "稍后";', '"tasks.park" = "稍后…";'] }), /iOS Localizable\.strings: tasks\.park has mismatched ellipsis/);
    assert.match(
      check({ desktopZh: ['"tasks.park.action": "稍后"', '"tasks.park.action": "稍后……"'] }),
      /zh-CN\.json: tasks\.park\.action has six-dot ellipsis/,
    );
    assert.match(
      check({ desktopZh: ['"tasks.park.action": "稍后"', '"tasks.park.action": "稍后…"'] }),
      /zh-CN\.json: tasks\.park\.action has mismatched ellipsis/,
    );
    assert.match(
      check({ mainText: ['menuSettings: { en: "Settings…", "zh-CN": "设置…" }', 'menuSettings: { en: "Settings…", "zh-CN": "设置" }'] }),
      /apps\/desktop\/electron\/main-text\.ts:\d+: mismatched ellipsis/,
    );
    // Banned-word and semicolon rules apply across Desktop and iOS locales too, not only server/main-process copy.
    assert.match(
      check({ desktopZh: ['"tasks.park.action": "稍后"', '"tasks.park.action": "主机"'] }),
      /zh-CN\.json: tasks\.park\.action uses banned Chinese term/,
    );
    assert.match(
      check({ zh: ['"tasks.park" = "稍后";', '"tasks.park" = "主机";'] }),
      /zh-Hans\.lproj\/Localizable\.strings: tasks\.park uses banned Chinese term/,
    );
    assert.match(
      check({ en: ['"tasks.park" = "Later";', '"tasks.park" = "Later; soon";'] }),
      /en\.lproj\/Localizable\.strings: tasks\.park joins two sentences with a semicolon/,
    );
    assert.match(
      check({ en: ['"tasks.park" = "Later";', '"tasks.park" = "Seamlessly later";'] }),
      /en\.lproj\/Localizable\.strings: tasks\.park uses banned English wording/,
    );
    // `missing --json` forwards every string rule from glossary.json so batch translations get the full spec.
    const batch = JSON.parse(
      execFileSync(process.execPath, [join(dir, "scripts/i18n.mjs"), "missing", "ja", "--json"], { encoding: "utf8", maxBuffer: 16 << 20 }),
    ) as { rules?: Record<string, unknown> };
    assert.equal(typeof batch.rules?.placeholders, "string");
    assert.equal(typeof batch.rules?.punctuation, "string");
    assert.equal(typeof batch.rules?.ellipsis, "string");
    assert.equal(typeof batch.rules?.tone, "string");
    // Two entries for one term: JSON.parse would drop the first without a word.
    const glossary = join(dir, "apps/desktop/src/locales/glossary.json");
    writeFileSync(glossary, readFileSync(glossary, "utf8").replace('"terms": {', '"terms": { "task": {},'));
    assert.match(check({}), /glossary\.json: "task" is there twice/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("formatMessage selects *One keys for singular counts and keeps base keys for 0 or plural", () => {
  assert.equal(formatMessage(en, en, "chat.processTools", { count: 1 }), "Used 1 tool");
  assert.equal(formatMessage(en, en, "chat.processTools", { count: 0 }), "Used 0 tools");
  assert.equal(formatMessage(en, en, "chat.processTools", { count: 3 }), "Used 3 tools");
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

test("dates and numbers take the system's region, the words the interface language's", () => {
  assert.equal(regionalLocale("en", "en-GB"), "en-GB");
  assert.equal(regionalLocale("en", "en-US"), "en-US");
  assert.equal(regionalLocale("en", "de-DE"), "en-DE");
  assert.equal(regionalLocale("zh-CN", "en-GB"), "zh-Hans-GB");
  assert.equal(regionalLocale("zh-CN", "zh-Hans-SG"), "zh-Hans-SG");
  // Simplified words on a Traditional Chinese system stay Simplified.
  assert.equal(regionalLocale("zh-CN", "zh-TW"), "zh-Hans-TW");
  // No region, or not a locale: the interface language alone.
  assert.equal(regionalLocale("en", "fr"), "en");
  assert.equal(regionalLocale("en", ""), "en");
  assert.equal(regionalLocale("en", undefined), "en");
  assert.equal(regionalLocale("en", "not a locale"), "en");
  // What it is for: a British Mac in English writes the day first, a German one German numbers.
  const day = new Date(2026, 0, 5);
  assert.equal(new Intl.DateTimeFormat(regionalLocale("en", "en-GB"), { month: "short", day: "numeric" }).format(day), "5 Jan");
  assert.equal(new Intl.DateTimeFormat(regionalLocale("en", "en-US"), { month: "short", day: "numeric" }).format(day), "Jan 5");
  assert.equal(new Intl.NumberFormat(regionalLocale("en", "de-DE")).format(12345.6), "12.345,6");
  assert.equal(new Intl.DateTimeFormat(regionalLocale("zh-CN", "en-GB"), { month: "short", day: "numeric" }).format(day), "1月5日");
});
