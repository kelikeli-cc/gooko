// Pure tests for the Settings polish helpers (24h quiet-hours geometry, midnight boundaries, and server parity).
import assert from "node:assert/strict";
import { test } from "node:test";
import { isQuietHoursActive, parseClockMinutes, quietHoursNowPct, quietHoursSegments } from "../apps/desktop/src/views/settings/quietHoursModel.ts";
import { modelErrorSettingsSection, needsSettingsSnapshot } from "../apps/desktop/src/views/settings/settingsRules.ts";
import { isInQuietHours } from "../src/settings.ts";

test("parseClockMinutes parses valid HH:mm and rejects malformed input", () => {
  assert.equal(parseClockMinutes("00:00"), 0);
  assert.equal(parseClockMinutes("09:30"), 570);
  assert.equal(parseClockMinutes(" 09:30 "), 570);
  assert.equal(parseClockMinutes("23:59"), 1439);
  assert.equal(parseClockMinutes("24:00"), undefined);
  assert.equal(parseClockMinutes("12:60"), undefined);
  assert.equal(parseClockMinutes("9:00"), undefined);
  assert.equal(parseClockMinutes("nope"), undefined);
});

test("quietHoursSegments splits overnight ranges, omits 0-width midnight segments, and keeps daytime single", () => {
  // Overnight 22:00–09:00 wraps midnight into [00:00–09:00] and [22:00–24:00].
  const overnight = quietHoursSegments("22:00", "09:00");
  assert.equal(overnight.length, 2);
  assert.equal(overnight[0]?.leftPct, 0);
  assert.equal(overnight[0]?.widthPct, (9 / 24) * 100);
  assert.equal(overnight[1]?.leftPct, (22 / 24) * 100);
  assert.equal(overnight[1]?.widthPct, (2 / 24) * 100);

  // Overnight ending right at 00:00 must emit only the evening segment (no 0-width midnight stub).
  const endsAtMidnight = quietHoursSegments("22:00", "00:00");
  assert.equal(endsAtMidnight.length, 1);
  assert.equal(endsAtMidnight[0]?.leftPct, (22 / 24) * 100);
  assert.equal(endsAtMidnight[0]?.widthPct, (2 / 24) * 100);

  // Starting at 00:00 stays a single morning segment.
  const startsAtMidnight = quietHoursSegments("00:00", "08:00");
  assert.equal(startsAtMidnight.length, 1);
  assert.equal(startsAtMidnight[0]?.leftPct, 0);
  assert.equal(startsAtMidnight[0]?.widthPct, (8 / 24) * 100);

  // Daytime 12:00–14:00 stays a single centered segment.
  const daytime = quietHoursSegments("12:00", "14:00");
  assert.equal(daytime.length, 1);
  assert.equal(daytime[0]?.leftPct, 50);
  assert.equal(daytime[0]?.widthPct, (2 / 24) * 100);

  // Equal or invalid bounds render nothing.
  assert.deepEqual(quietHoursSegments("22:00", "22:00"), []);
  assert.deepEqual(quietHoursSegments("bad", "09:00"), []);
});

test("isQuietHoursActive matches boundary inclusivity and server isInQuietHours parity", () => {
  const cases = [
    { start: "22:00", end: "09:00", h: 22, m: 0, expected: true },
    { start: "22:00", end: "09:00", h: 23, m: 59, expected: true },
    { start: "22:00", end: "09:00", h: 0, m: 0, expected: true },
    { start: "22:00", end: "09:00", h: 8, m: 59, expected: true },
    { start: "22:00", end: "09:00", h: 9, m: 0, expected: false },
    { start: "22:00", end: "09:00", h: 12, m: 0, expected: false },
    { start: "22:00", end: "00:00", h: 22, m: 0, expected: true },
    { start: "22:00", end: "00:00", h: 23, m: 59, expected: true },
    { start: "22:00", end: "00:00", h: 0, m: 0, expected: false },
    { start: "12:00", end: "14:00", h: 12, m: 0, expected: true },
    { start: "12:00", end: "14:00", h: 14, m: 0, expected: false },
    { start: "22:00", end: "22:00", h: 22, m: 0, expected: false },
  ];

  for (const c of cases) {
    const dt = new Date(2026, 0, 1, c.h, c.m);
    assert.equal(isQuietHoursActive(c.start, c.end, dt), c.expected, `${c.start}-${c.end} @ ${c.h}:${c.m}`);
    assert.equal(isInQuietHours({ enabled: true, start: c.start, end: c.end }, dt.getTime()), c.expected, `server parity ${c.start}-${c.end} @ ${c.h}:${c.m}`);
  }

  assert.equal(quietHoursNowPct(new Date(2026, 0, 1, 0, 0)), 0);
  assert.equal(quietHoursNowPct(new Date(2026, 0, 1, 6, 0)), 25);
  assert.equal(quietHoursNowPct(new Date(2026, 0, 1, 12, 0)), 50);
});

test("modelErrorSettingsSection routes network/timeout errors to Computer & devices (proxy) and auth errors to Models", () => {
  assert.equal(modelErrorSettingsSection("network"), "devices");
  assert.equal(modelErrorSettingsSection("timeout"), "devices");
  assert.equal(modelErrorSettingsSection("auth"), "models");
  assert.equal(modelErrorSettingsSection("context_length"), undefined);
  assert.equal(modelErrorSettingsSection("rate_limit"), undefined);
  assert.equal(modelErrorSettingsSection("overloaded"), undefined);
  assert.equal(modelErrorSettingsSection("quota"), undefined);
  assert.equal(modelErrorSettingsSection("server"), undefined);
  assert.equal(modelErrorSettingsSection("rejected"), undefined);
});

test("needsSettingsSnapshot enables snapshot loading for notifications, non-owner members fallback, and all snapshot-backed sections", () => {
  for (const s of ["assistants", "general", "notifications", "models", "projects", "usage", "devices"] as const) {
    assert.equal(needsSettingsSnapshot(s, true), true, `expected snapshot enabled for ${s}`);
  }
  for (const s of ["routines", "skills", "mcp", "automation", "secrets", "members", "about", "project:abc"] as const) {
    assert.equal(needsSettingsSnapshot(s, true), false, `expected snapshot not required for ${s}`);
  }
  // Non-owners landing on "members" render GeneralSettingsSection, so snapshot must stay enabled.
  assert.equal(needsSettingsSnapshot("members", false), true);
  assert.equal(needsSettingsSnapshot("project:abc", false), false);
});
