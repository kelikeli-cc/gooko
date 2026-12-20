// The region dates and numbers are written in comes from the Mac, through the main process
// (apps/desktop/electron/system-clock.ts), not from the window's `navigator.language`, which follows the app's language.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readSystemLocale, registerSystemClockIpc, systemRegionLocale } from "../apps/desktop/electron/system-clock.ts";
import { regionalLocale } from "../apps/desktop/src/i18nFormat.ts";

test("a macOS locale identifier becomes a BCP 47 tag with the region formats follow", () => {
  assert.equal(systemRegionLocale("en-DE"), "en-DE");
  assert.equal(systemRegionLocale("en_DE"), "en-DE");
  assert.equal(systemRegionLocale("en_US@rg=dezzzz"), "en-DE");
  assert.equal(systemRegionLocale("en-US@rg=gbzzzz;fw=mon"), "en-GB");
  assert.equal(systemRegionLocale("zh-Hans_CN"), "zh-Hans-CN");
  assert.equal(systemRegionLocale("de"), "de");
  assert.equal(systemRegionLocale(""), undefined);
  assert.equal(systemRegionLocale(undefined), undefined);
  assert.equal(systemRegionLocale("not a locale!"), undefined);
});

test("English on a Mac whose region is Germany writes German numbers and day-first dates, whatever the window says", () => {
  const app = { getSystemLocale: () => "en_US@rg=dezzzz" };
  const host = readSystemLocale(app);
  assert.equal(host, "en-DE");
  assert.equal(regionalLocale("en", host), "en-DE");
  assert.equal(new Intl.NumberFormat(regionalLocale("en", host)).format(12345.6), "12.345,6");
  assert.equal(new Intl.DateTimeFormat(regionalLocale("en", host), { dateStyle: "short" }).format(new Date(2026, 0, 12)), "12/01/2026");
  assert.equal(readSystemLocale({ getSystemLocale: () => "" }), undefined);
  assert.equal(
    readSystemLocale({
      getSystemLocale: () => {
        throw new Error("not ready");
      },
    }),
    undefined,
  );
});

test("the window asks for it through the bridge, from its own page only", () => {
  const handlers = new Map<string, (event: unknown) => unknown>();
  const channels = registerSystemClockIpc({
    ipcMain: { handle: (name: string, fn: (event: unknown) => unknown) => void handlers.set(name, fn) } as never,
    trusted: ((event: unknown) => event === "own") as never,
    app: { getSystemLocale: () => "en_GB" },
  });
  assert.ok((channels as readonly string[]).includes("gooko:systemLocale"));
  assert.equal(handlers.get("gooko:systemLocale")?.("own"), "en-GB");
  assert.equal(handlers.get("gooko:systemLocale")?.("stranger"), undefined);
});
