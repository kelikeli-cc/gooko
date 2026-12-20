// How the desktop writes clock times and orders a week: the interface language's words, the Mac's 12 or 24 hours and
// first weekday (apps/desktop/src/systemClock.ts, apps/desktop/electron/system-clock.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readSystemClock } from "../apps/desktop/electron/system-clock.ts";
import { formatClock, formatClockValue, localeClock, macClock, weekDays, workWeekStart } from "../apps/desktop/src/systemClock.ts";

const afternoon = new Date(2026, 11, 18, 15, 5);
const morning = new Date(2026, 11, 18, 9, 5);
const midnight = new Date(2026, 11, 18, 0, 30);

test("a clock time follows the hour cycle, in the interface language's words", () => {
  assert.equal(formatClock(afternoon, "en", "h23"), "15:05");
  assert.equal(formatClock(morning, "en", "h23"), "09:05");
  assert.equal(formatClock(midnight, "en", "h23"), "00:30");
  assert.equal(formatClock(afternoon, "en", "h12").replace(/\s/g, " "), "3:05 PM");
  assert.equal(formatClock(midnight, "en", "h12").replace(/\s/g, " "), "12:30 AM");
  assert.equal(formatClock(afternoon, "zh-CN", "h12"), "下午3:05");
  assert.equal(formatClock(morning, "zh-CN", "h12"), "上午9:05");
  assert.equal(formatClock(morning, "zh-CN", "h23"), "09:05");
});

test("a stored HH:MM reads the same way; anything else stays as it is", () => {
  assert.equal(formatClockValue("21:30", "en", "h12").replace(/\s/g, " "), "9:30 PM");
  assert.equal(formatClockValue("21:30", "zh-CN", "h12"), "下午9:30");
  assert.equal(formatClockValue("03:00", "en", "h23"), "03:00");
  assert.equal(formatClockValue("9:30", "en", "h12"), "9:30");
  assert.equal(formatClockValue("", "en", "h12"), "");
});

test("a week runs from its first day", () => {
  assert.deepEqual(weekDays(0), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(weekDays(1), [1, 2, 3, 4, 5, 6, 0]);
  assert.deepEqual(weekDays(6), [6, 0, 1, 2, 3, 4, 5]);
});

test("a region alone decides the hour cycle and the first weekday", () => {
  assert.deepEqual(localeClock("en-US"), { hourCycle: "h12", firstDay: 0 });
  assert.deepEqual(localeClock("en-GB"), { hourCycle: "h23", firstDay: 1 });
  assert.deepEqual(localeClock("en-DE"), { hourCycle: "h23", firstDay: 1 });
  assert.deepEqual(localeClock("zh-Hans-CN"), { hourCycle: "h23", firstDay: 1 });
  // macOS identifiers: underscores, and a region or first weekday set apart from the language.
  assert.deepEqual(localeClock("en_US"), { hourCycle: "h12", firstDay: 0 });
  assert.deepEqual(localeClock("en-US@rg=gbzzzz"), { hourCycle: "h23", firstDay: 1 });
  assert.deepEqual(localeClock("en-US@fw=mon"), { hourCycle: "h12", firstDay: 1 });
  assert.deepEqual(localeClock("not a locale"), localeClock("en"));
});

test("the Mac's 24-hour switch and first weekday win over its region", () => {
  assert.deepEqual(macClock({ locale: "en-US" }), { hourCycle: "h12", firstDay: 0 });
  assert.deepEqual(macClock({ locale: "en-US", force24: true }), { hourCycle: "h23", firstDay: 0 });
  assert.deepEqual(macClock({ locale: "de-DE", force12: true }), { hourCycle: "h12", firstDay: 1 });
  assert.deepEqual(macClock({ locale: "en-US", firstWeekday: 2 }), { hourCycle: "h12", firstDay: 1 });
  assert.deepEqual(macClock({ locale: "de-DE", firstWeekday: 1 }), { hourCycle: "h23", firstDay: 0 });
  assert.deepEqual(macClock({ locale: "de-DE", firstWeekday: 9 }), { hourCycle: "h23", firstDay: 1 });
});

test("the main process reads the region and the defaults macOS writes", () => {
  const app = { getSystemLocale: () => "en-US" };
  const defaults = (values: Record<string, unknown>) => ({ getUserDefault: ((key: string) => values[key]) as never });
  assert.deepEqual(readSystemClock(app, defaults({ AppleICUForce24HourTime: true, AppleFirstWeekday: { gregorian: 2 } }), "darwin"), {
    hourCycle: "h23",
    firstDay: 1,
  });
  assert.deepEqual(readSystemClock(app, defaults({ AppleICUForce24HourTime: false, AppleFirstWeekday: {} }), "darwin"), { hourCycle: "h12", firstDay: 0 });
  const throwing = {
    getUserDefault: (() => {
      throw new Error("no such default");
    }) as never,
  };
  assert.deepEqual(readSystemClock(app, throwing, "darwin"), { hourCycle: "h12", firstDay: 0 });
  assert.deepEqual(readSystemClock({ getSystemLocale: () => "" }, undefined, "linux"), localeClock("en"));
});

test("a working week starts the day after the region's weekend; Monday when the region does not say", () => {
  // The United States starts its calendar weeks on Sunday, but its weekend ends on Sunday: work starts Monday.
  assert.equal(workWeekStart("en-US"), 1);
  assert.equal(workWeekStart("en-GB"), 1);
  assert.equal(workWeekStart("zh-Hans-CN"), 1);
  // A Friday and Saturday weekend: Sunday.
  assert.equal(workWeekStart("he-IL"), 0);
  assert.equal(workWeekStart("en-IL"), 0);
  assert.equal(workWeekStart("not a locale"), 1);
});
