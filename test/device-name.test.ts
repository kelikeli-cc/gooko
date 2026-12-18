import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { friendlyDeviceName } from "../apps/desktop/src/deviceName.ts";
import { testStore } from "./helpers.ts";

describe("friendlyDeviceName", () => {
  it("strips local DNS suffixes without altering user names", () => {
    assert.equal(friendlyDeviceName("my-server.lan"), "my-server"); // guard: example
    assert.equal(friendlyDeviceName("  studio-mac.local  "), "studio-mac"); // guard: example
    assert.equal(friendlyDeviceName("workstation.home.arpa"), "workstation");
    assert.equal(friendlyDeviceName("Studio (Local)"), "Studio (Local)");
    assert.equal(friendlyDeviceName("iPhone"), "iPhone");
    assert.equal(friendlyDeviceName("测试用的 Mac"), "测试用的 Mac");
    assert.equal(friendlyDeviceName("192.168.1.42"), "192.168.1.42");
  });
});

describe("Store.renameDevice", () => {
  it("renames an active device, trims and caps length, and rejects blank or revoked devices", () => {
    const dir = mkdtempSync(join(tmpdir(), "gooko-rename-device-"));
    try {
      const store = testStore(join(dir, "app.sqlite"));
      const { device } = store.registerDevice("old-name.lan"); // guard: example
      const updated = store.renameDevice(device.id, "  测试用的 Mac  ");
      assert.equal(updated?.name, "测试用的 Mac");
      assert.equal(store.listDevices().find((d) => d.id === device.id)?.name, "测试用的 Mac");

      assert.equal(store.renameDevice(device.id, "   "), undefined);
      assert.equal(store.renameDevice("nonexistent", "Valid"), undefined);

      const longName = "a".repeat(120);
      assert.equal(store.renameDevice(device.id, longName)?.name.length, 80);

      assert.equal(store.revokeDevice(device.id), true);
      assert.equal(store.renameDevice(device.id, "After Revoke"), undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
