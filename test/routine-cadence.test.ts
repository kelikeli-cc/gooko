// A routine's schedule as the desktop picks and shows it (apps/desktop/src/routineCadence.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { cadenceFields, cadenceForm, describeCadence, neverRuns, parseClock, shiftClock, timezoneOptions } from "../apps/desktop/src/routineCadence.ts";

const labels = {
  daily: (time: string) => `每天 ${time}`,
  weekdays: (time: string) => `工作日 ${time}`,
  weekly: (days: string, time: string) => `每${days} ${time}`,
  monthly: (day: string, time: string) => `每月 ${day} 日 ${time}`,
  once: (time: string) => `一次 ${time}`,
  watch: (until: string) => `跟进到 ${until}`,
  manual: "手动",
  every: (minutes: number) => (minutes % 60 ? `每 ${minutes} 分钟` : `每 ${minutes / 60} 小时`),
  between: (from: string, to: string, every: string) => `${from}–${to}，${every}`,
  list: (items: readonly string[]) => items.join("、"),
};
const cron = (cronExpr: string) => ({ kind: "cron" as const, cronExpr });
/** A Mac that writes 24 hours and starts its week on Monday. */
const h23Monday = { hourCycle: "h23" as const, firstDay: 1 };

test("cron reads as words; what has no short words stays as written", () => {
  assert.equal(describeCadence(cron("45 9 * * *"), labels, "zh-CN", h23Monday), "每天 09:45");
  assert.equal(describeCadence(cron("0 10 * * 1-5"), labels, "zh-CN", h23Monday), "工作日 10:00");
  assert.equal(describeCadence(cron("0 20 * * 0,3"), labels, "zh-CN", h23Monday), "每周三、周日 20:00");
  assert.equal(describeCadence(cron("0 10 28 * *"), labels, "zh-CN", h23Monday), "每月 28 日 10:00");
  // The built-in daytime check runs at three hours of the day.
  assert.equal(describeCadence(cron("10 19,11,15 * * *"), labels, "zh-CN", h23Monday), "每天 11:10、15:10、19:10");
  assert.equal(describeCadence(cron("0 9,18 * * 0,3"), labels, "zh-CN", h23Monday), "每周三、周日 09:00、18:00");
  const reads = (expr: string) => describeCadence(cron(expr), labels, "zh-CN", h23Monday);
  assert.equal(reads("*/15 9-18 * * 1-5"), "工作日 09:00–18:45，每 15 分钟");
  assert.equal(reads("0 10 28-31 * *"), "每月 28–31 日 10:00");
  assert.equal(reads("0 9 1,15 * *"), "每月 1、15 日 09:00");
  assert.equal(reads("30 8-20/2 * * 0-6"), "每天 08:30–20:30，每 2 小时");
  assert.equal(reads("*/20 * * * *"), "每 20 分钟");
  assert.equal(reads("0 9 * * 1-3"), "每周一、周二、周三 09:00");
  // Uneven gaps, a day of the month or of the week, certain months, and no cron at all.
  for (const expr of ["*/25 * * * *", "0 9 1 * 1", "0 9 1 1 *", "0 9 L * *", "0 9 * * MON", "99 9 * * *"]) assert.equal(reads(expr), expr);
  assert.equal(describeCadence({ kind: "manual" }, labels, "zh-CN", h23Monday), "手动");
});

test("the picker round-trips what it can express and keeps other cron untouched", () => {
  for (const expr of ["45 9 * * *", "0 10 * * 1-5", "0 20 * * 0,3", "0 10 28 * *"]) {
    assert.deepEqual(cadenceFields(cadenceForm(cron(expr))), { kind: "cron", cronExpr: expr });
  }
  // The picker has one time of day: a routine with several keeps them all when it is edited.
  for (const expr of ["*/15 9-18 * * 1-5", "10 11,15,19 * * *"]) {
    const custom = cadenceForm(cron(expr));
    assert.equal(custom.frequency, "custom");
    assert.deepEqual(cadenceFields(custom), { kind: "cron", cronExpr: expr });
  }
  assert.deepEqual(cadenceFields(cadenceForm({ kind: "manual" })), { kind: "manual" });
  assert.deepEqual(cadenceFields({ ...cadenceForm(undefined), frequency: "once", runAt: "" }), { kind: "once", runAt: undefined });
});

test("a follow-up is picked as a first check and a last day, and reads as how long it keeps looking", () => {
  const first = new Date(2026, 11, 12, 9, 30).getTime();
  const fresh = cadenceForm(undefined, first - 3_600_000);
  assert.equal(fresh.until, "2026-12-26", "two weeks unless told");
  const form = cadenceForm({ kind: "watch", runAt: first, untilAt: new Date(2026, 11, 20, 23, 59).getTime() });
  assert.equal(form.frequency, "watch");
  assert.equal(form.runAt, "2026-12-12T09:30");
  assert.equal(form.until, "2026-12-20");
  assert.deepEqual(cadenceFields(form), { kind: "watch", runAt: first, untilAt: new Date(2026, 11, 20, 23, 59).getTime() });
  assert.deepEqual(cadenceFields({ ...form, until: "" }), { kind: "watch", runAt: first, untilAt: undefined });
  assert.equal(describeCadence({ kind: "watch", runAt: first, untilAt: new Date(2026, 11, 20, 23, 59).getTime() }, labels, "zh-CN", h23Monday), "跟进到 12/20");
});

test("a one-time routine is not saved for a time that is over, but one that has run can still be edited", () => {
  const now = new Date(2026, 11, 24, 15, 0).getTime();
  const form = { ...cadenceForm(undefined, now), frequency: "once" as const };
  assert.equal(neverRuns(form, undefined, now), false, "an hour from now, as offered");
  assert.equal(neverRuns({ ...form, runAt: "2026-12-24T09:00" }, undefined, now), true, "today, earlier");
  const ran = { kind: "once" as const, runAt: new Date(2026, 11, 20, 9, 0, 30).getTime() };
  assert.equal(neverRuns(cadenceForm(ran), ran, now), false);
  assert.equal(neverRuns({ ...cadenceForm(ran), runAt: "2026-12-21T09:00" }, ran, now), true, "moved to another time that is over");
  assert.equal(neverRuns({ ...form, frequency: "daily", runAt: "2026-12-20T09:00" }, undefined, now), false);
});

test("a timed routine cannot be saved using an invalid clock value", () => {
  for (const original of [undefined, cron("15 8 * * 1-5")]) {
    const form = cadenceForm(original);
    assert.equal(cadenceFields({ ...form, time: "25:99" }), undefined);
    assert.deepEqual(cadenceFields({ ...form, time: "930" }), { kind: "cron", cronExpr: "30 9 * * 1-5" });
    assert.deepEqual(cadenceFields({ ...form, frequency: "manual", time: "25:99" }), { kind: "manual" });
  }
  // Saved with ⌘Enter while its time is still being typed.
  const once = { ...cadenceForm(undefined), frequency: "once" as const };
  assert.equal(cadenceFields({ ...once, runAt: "2026-12-24T930" })?.runAt, new Date(2026, 11, 24, 9, 30).getTime());
  assert.equal(cadenceFields({ ...once, runAt: "2026-12-24T25:99" })?.runAt, undefined);
});

test("a time of day can be typed loosely and nudged around the clock", () => {
  assert.equal(parseClock("9"), "09:00");
  assert.equal(parseClock("930"), "09:30");
  assert.equal(parseClock("0945"), "09:45");
  assert.equal(parseClock(" 21.15 "), "21:15");
  assert.equal(parseClock("10：42"), "10:42");
  for (const bad of ["24:00", "9:60", "abc", "", "1:2"]) assert.equal(parseClock(bad), undefined, bad);
  assert.equal(shiftClock("23:55", 10), "00:05");
  assert.equal(shiftClock("00:00", -5), "23:55");
});

test("a schedule reads with this Mac's clock and in the order its week runs", () => {
  const sundayH12 = { hourCycle: "h12" as const, firstDay: 0 };
  assert.equal(describeCadence(cron("5 15 * * *"), labels, "zh-CN", sundayH12), "每天 下午3:05");
  assert.equal(describeCadence(cron("0 20 * * 0,3"), labels, "zh-CN", sundayH12), "每周日、周三 下午8:00");
  const en = {
    ...labels,
    daily: (time: string) => `Daily ${time}`,
    weekly: (days: string, time: string) => `${days} ${time}`,
    list: (items: readonly string[]) => items.join(", "),
  };
  assert.equal(describeCadence(cron("45 9 * * *"), en, "en", sundayH12), "Daily 9:45 AM");
  assert.equal(describeCadence(cron("45 9 * * *"), en, "en", h23Monday), "Daily 09:45");
  assert.equal(describeCadence(cron("0 8 * * 6,0,1"), en, "en", h23Monday), "Mon, Sat, Sun 08:00");
  assert.equal(describeCadence(cron("0 8 * * 6,0,1"), en, "en", { hourCycle: "h23", firstDay: 6 }), "Sat, Sun, Mon 08:00");
});

test("a time of day typed on a 12-hour clock reads as the 24-hour value", () => {
  assert.equal(parseClock("9:30 PM"), "21:30");
  assert.equal(parseClock("9:30\u202fpm"), "21:30");
  assert.equal(parseClock("930am"), "09:30");
  assert.equal(parseClock("12:15 AM"), "00:15");
  assert.equal(parseClock("12:15 p.m."), "12:15");
  assert.equal(parseClock("下午3:05"), "15:05");
  assert.equal(parseClock("上午12:00"), "00:00");
  for (const bad of ["13:00 PM", "0:30 am", "下午"]) assert.equal(parseClock(bad), undefined, bad);
});

test("timezones to pick are named, carry today's offset, and keep an unusual current one", () => {
  const options = timezoneOptions("en", "Asia/Tokyo", "Europe/Paris", Date.UTC(2026, 10, 30));
  assert.deepEqual(options.slice(0, 2), [
    { value: "Asia/Tokyo", label: "Japan Standard Time (UTC+9)", description: "Asia/Tokyo" },
    { value: "Europe/Paris", label: "Central European Time (UTC+1)", description: "Europe/Paris" },
  ]);
  assert.equal(options.find((o) => o.value === "UTC")?.label, "UTC");
  assert.equal(new Set(options.map((o) => o.value)).size, options.length);
});

test("a one-off and a follow-up write their day as the region does, the day first in Britain", () => {
  const runAt = new Date(2026, 0, 5, 9, 30).getTime();
  const untilAt = new Date(2026, 11, 20, 23, 59).getTime();
  assert.equal(describeCadence({ kind: "once", runAt }, labels, "zh-CN", h23Monday), "一次 01/05 09:30");
  assert.equal(describeCadence({ kind: "once", runAt }, labels, "en-US", h23Monday), "一次 01/05 09:30");
  assert.equal(describeCadence({ kind: "once", runAt }, labels, "en-GB", h23Monday), "一次 05/01 09:30");
  assert.equal(describeCadence({ kind: "watch", runAt, untilAt }, labels, "en-GB", h23Monday), "跟进到 20/12");
});

test("every time zone the system knows is offered after this Mac's and the routine's own, each zone once", () => {
  const options = timezoneOptions("en", "Asia/Kolkata", "Europe/Paris", Date.UTC(2026, 10, 30));
  assert.deepEqual(
    options.slice(0, 2).map((o) => o.value),
    ["Asia/Kolkata", "Europe/Paris"],
  );
  // The whole list, not a hand-picked few: a zone no short list would carry is there.
  for (const zone of ["America/Sao_Paulo", "Africa/Nairobi", "Australia/Sydney", "Pacific/Auckland", "Europe/London", "UTC"]) {
    assert.ok(
      options.some((o) => o.value === zone),
      zone,
    );
  }
  assert.ok(options.length >= Intl.supportedValuesOf("timeZone").length);
  // One zone under two names (Asia/Calcutta is Asia/Kolkata's old one) is listed once, under the name given first.
  assert.equal(options.filter((o) => o.value === "Asia/Kolkata" || o.value === "Asia/Calcutta").length, 1);
  assert.equal(new Set(options.map((o) => o.value)).size, options.length);
});
