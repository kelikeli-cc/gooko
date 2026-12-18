// HEIC uploads become JPEGs on the host (src/files/ingest.ts), so every client can draw them and the model can take them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ingestUploadedTempFile } from "../src/files/ingest.ts";
import { gookoHome } from "../src/home.ts";
import { TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64");

test("anything but HEIC is left as it is", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-heic-png-"));
  try {
    const home = gookoHome({ GOOKO_HOME: join(dir, "home") });
    const store = testStore(join(dir, "app.sqlite"));
    store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
    const tmp = join(dir, "a.png");
    writeFileSync(tmp, TINY_PNG);
    const out = await ingestUploadedTempFile(home, store.files.db, {
      tmpPath: tmp,
      conversationId: TEST_MAIN,
      name: "a.png",
      purpose: "attachment",
      convertHeic: async () => assert.fail("not converted"),
    });
    assert.equal(out.mediaType, "image/png");
    assert.equal(out.name, "a.png");
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a HEIC that cannot be converted is a plain file, so no client tries to draw it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-heic-fail-"));
  try {
    const home = gookoHome({ GOOKO_HOME: join(dir, "home") });
    const store = testStore(join(dir, "app.sqlite"));
    store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
    const tmp = join(dir, "IMG_0001.HEIC");
    // Minimal ftyp heic header so isHeicBytes triggers conversion
    writeFileSync(tmp, Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0x00, 0x00, 0x00, 0x00]));
    const out = await ingestUploadedTempFile(home, store.files.db, {
      tmpPath: tmp,
      conversationId: TEST_MAIN,
      name: "IMG_0001.HEIC",
      purpose: "attachment",
      convertHeic: async () => {
        throw new Error("no sips");
      },
    });
    assert.equal(out.mediaType, "application/octet-stream");
    assert.equal(out.name, "IMG_0001.HEIC");
    assert.equal(existsSync(tmp), false);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a HEIC becomes a JPEG in CAS, the temp original removed", { skip: !existsSync("/usr/bin/sips") }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-heic-"));
  try {
    const home = gookoHome({ GOOKO_HOME: join(dir, "home") });
    const store = testStore(join(dir, "app.sqlite"));
    store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
    const png = join(dir, "seed.png");
    writeFileSync(png, TINY_PNG);
    const heic = join(dir, "IMG_0001.HEIC");
    execFileSync("/usr/bin/sips", ["-s", "format", "heic", png, "--out", heic], { stdio: "ignore" });
    const out = await ingestUploadedTempFile(home, store.files.db, {
      tmpPath: heic,
      conversationId: TEST_MAIN,
      name: "IMG_0001.HEIC",
      purpose: "attachment",
    });
    assert.equal(out.name, "IMG_0001.jpg");
    assert.equal(out.mediaType, "image/jpeg");
    assert.ok(out.size > 0);
    assert.equal(out.width, 1);
    assert.equal(out.height, 1);
    assert.equal(existsSync(heic), false);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
