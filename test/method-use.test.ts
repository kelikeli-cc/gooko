// Counts of client requests and bridge calls (src/method-use.ts): by day and person, names only.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { scratch, testStore } from "./helpers.ts";

test("uses are counted by day, person and kind; a total covers the days since", () => {
  const store = testStore(join(scratch("method-use"), "app.sqlite"));
  const day = (iso: string) => new Date(`${iso}T12:00:00`).getTime();
  store.methodUse.count("rpc", "list", "u1", day("2026-12-01"));
  store.methodUse.count("rpc", "list", "u1", day("2026-12-01"));
  store.methodUse.count("rpc", "list", "u2", day("2026-12-03"));
  store.methodUse.count("rpc", "search", "u1", day("2026-12-03"));
  store.methodUse.count("tool", "create_session", "u1", day("2026-12-03"));

  assert.deepEqual(store.methodUse.totals("rpc", "2026-12-01"), [
    { name: "list", count: 3, lastDay: "2026-12-03" },
    { name: "search", count: 1, lastDay: "2026-12-03" },
  ]);
  assert.deepEqual(store.methodUse.totals("rpc", "2026-12-02"), [
    { name: "list", count: 1, lastDay: "2026-12-03" },
    { name: "search", count: 1, lastDay: "2026-12-03" },
  ]);
  assert.deepEqual(store.methodUse.totals("rpc", "2026-12-01", "u2"), [{ name: "list", count: 1, lastDay: "2026-12-03" }]);
  assert.deepEqual(store.methodUse.totals("tool", "2026-12-01"), [{ name: "create_session", count: 1, lastDay: "2026-12-03" }]);
});
