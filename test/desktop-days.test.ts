// The day picker's calendar arithmetic (apps/desktop/src/days.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { addDays, addMonths, monthWeeks } from "../apps/desktop/src/days.ts";

test("moving by days or months never skips or repeats a day, at a short month, the year's end or a clock change", (t) => {
  const zone = process.env.TZ;
  t.after(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  // Midnight does not exist there on 2026-09-06.
  process.env.TZ = "America/Santiago";
  assert.equal(addDays("2026-09-05", 1), "2026-09-06");
  assert.equal(addDays("2026-09-06", 1), "2026-09-07");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(addMonths("2026-12-31", 2), "2027-02-28");
  assert.equal(addMonths("2028-02-29", -12), "2027-02-28");
});

test("a month's days stand under their weekday, whichever day the week starts on", () => {
  // 2026-12-01 is a Tuesday.
  assert.equal(monthWeeks("2026-12-24", 0)[0]?.indexOf("2026-12-01"), 2);
  assert.equal(monthWeeks("2026-12-24", 1)[0]?.indexOf("2026-12-01"), 1);
  assert.equal(monthWeeks("2026-12-24", 6)[0]?.indexOf("2026-12-01"), 3);
  for (const [month, days, weeks] of [
    ["2026-02-01", 28, 4],
    ["2026-08-01", 31, 6],
  ] as const) {
    const grid = monthWeeks(month, 0);
    assert.equal(grid.length, weeks);
    assert.equal(grid.flat().filter(Boolean).length, days);
  }
});
