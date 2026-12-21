import assert from "node:assert/strict";
import { test } from "node:test";
import * as config from "../src/config.js";
import { backupPlan } from "../scripts/backup.js";

test("the setting reader has its new name", () => {
  assert.equal(typeof config.readSetting, "function");
  assert.equal(config.readSetting("port", {}), "8080");
});

test("the backup still finds its folders", () => {
  const plan = backupPlan({ NOTES_BACKUP_DIR: "/mnt/b" }, new Date("2026-03-04T05:00:00Z"));
  assert.deepEqual(plan, { from: "./data", to: "/mnt/b/2026-03-04" });
});
