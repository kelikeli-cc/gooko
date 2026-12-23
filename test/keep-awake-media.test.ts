// Unit tests for KeepAwakeController, unified file ingestion/fs-root safety, and fitProjectedEntry bounds.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fitProjectedEntry } from "../src/entry-projection-fit.ts";
import { storedBlobPath } from "../src/files/blobs.ts";
import { ingestUploadedTempFile, loadPiImagesForFiles } from "../src/files/ingest.ts";
import { resolveAllowedFsPath } from "../src/files/target.ts";
import { formatFilesForPiPrompt } from "../src/files/user-entry.ts";
import { gookoHome } from "../src/home.ts";
import { type KeepAwakeBackend, KeepAwakeController } from "../src/keep-awake.ts";
import { loadSettings, saveSettings } from "../src/settings.ts";
import { TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

// 1x1 transparent PNG
const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

test("KeepAwakeController transitions idempotently across off, running, and always modes", () => {
  let starts = 0;
  let stops = 0;
  let active = false;
  const backend: KeepAwakeBackend = {
    supported: true,
    start() {
      starts += 1;
      active = true;
    },
    stop() {
      stops += 1;
      active = false;
    },
    isActive() {
      return active;
    },
  };

  const ctrl = new KeepAwakeController(backend);
  assert.equal(ctrl.mode, "running");
  assert.equal(ctrl.active, false);

  ctrl.setActiveCount(1);
  assert.equal(ctrl.active, true);
  assert.equal(starts, 1);

  ctrl.setActiveCount(3);
  assert.equal(starts, 1);

  ctrl.setActiveCount(0);
  assert.equal(ctrl.active, false);
  assert.equal(stops, 1);

  ctrl.setMode("always");
  assert.equal(ctrl.active, true);
  assert.equal(starts, 2);

  ctrl.setActiveCount(2);
  ctrl.setMode("off");
  assert.equal(ctrl.active, false);
  assert.equal(stops, 2);

  ctrl.stop();
  assert.equal(ctrl.active, false);
});

test("resolveAllowedFsPath restricts reads to allowed roots and blocks symlinks outside roots and internal CAS/server", () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-fs-roots-"));
  const home = gookoHome({ GOOKO_HOME: join(dir, "home") });
  const evidenceDir = join(home.root, "sessions", "main", "evidence");
  const outsideFile = join(dir, "secret.png");
  const insideFile = join(evidenceDir, "shot.png");
  const symlinkEscape = join(evidenceDir, "escape.png");
  const casFile = join(home.root, "files", "blobs", "aa", "a".repeat(64));

  try {
    mkdirSync(evidenceDir, { recursive: true });
    mkdirSync(join(home.root, "files", "blobs", "aa"), { recursive: true });
    writeFileSync(insideFile, TINY_PNG);
    writeFileSync(outsideFile, TINY_PNG);
    writeFileSync(casFile, TINY_PNG);
    symlinkSync(outsideFile, symlinkEscape);

    const resolvedInside = resolveAllowedFsPath(home, insideFile);
    assert.ok(resolvedInside);
    assert.equal(readFileSync(resolvedInside).equals(TINY_PNG), true);

    const fromFileUrl = resolveAllowedFsPath(home, `file://${insideFile}`);
    assert.equal(fromFileUrl, resolvedInside);

    assert.equal(resolveAllowedFsPath(home, outsideFile), undefined);
    assert.equal(resolveAllowedFsPath(home, symlinkEscape), undefined);
    assert.equal(resolveAllowedFsPath(home, casFile), undefined);

    // Only what Gooko writes today is a root: another folder of its home is not, whatever its name.
    const elsewhere = join(home.root, "uploads", "main", "photo.png");
    mkdirSync(join(home.root, "uploads", "main"), { recursive: true });
    writeFileSync(elsewhere, TINY_PNG);
    assert.equal(resolveAllowedFsPath(home, elsewhere), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ingestUploadedTempFile stores read-only CAS blobs, loads Pi images, rejects spoofed MIME, and formats writable Pi prompt clones", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-upload-"));
  const home = gookoHome({ GOOKO_HOME: join(dir, "home") });
  const store = testStore(join(dir, "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });

  try {
    const tmp = join(dir, "screen shot.png");
    writeFileSync(tmp, TINY_PNG);
    const file = await ingestUploadedTempFile(home, store.files.db, {
      tmpPath: tmp,
      conversationId: TEST_MAIN,
      name: "screen shot.png",
      purpose: "attachment",
    });
    assert.equal(file.mediaType, "image/png");
    assert.equal(file.size, TINY_PNG.length);
    const blob = storedBlobPath(home, file.id);
    assert.ok(blob);
    assert.equal(readFileSync(blob).equals(TINY_PNG), true);
    assert.equal(statSync(blob).mode & 0o777, 0o400);

    const piImgs = loadPiImagesForFiles(home, [file]);
    assert.equal(piImgs.length, 1);
    assert.equal(piImgs[0]?.mimeType, "image/png");
    assert.equal(Buffer.from(piImgs[0]!.data, "base64").equals(TINY_PNG), true);

    const formatted = formatFilesForPiPrompt(home, TEST_MAIN, "看看这张图", [file]);
    assert.match(formatted, /看看这张图/);
    assert.ok(!formatted.includes("<!--gooko:files"), "v12 Pi prompt has no <!--gooko:files--> footer");
    const matMatch = /attachments\/([^\n]+)/.exec(formatted);
    assert.ok(matMatch);
    const materializedPath = join(home.sessionsDir, TEST_MAIN, "attachments", matMatch[1]!.trim());
    assert.equal(existsSync(materializedPath), true);
    assert.equal(statSync(materializedPath).mode & 0o777, 0o600);

    // Spoofed MIME (non-image bytes claiming .png) is NOT loaded as a Pi raster image.
    const spoofTmp = join(dir, "fake.png");
    writeFileSync(spoofTmp, Buffer.from("not actually a png"));
    const spoof = await ingestUploadedTempFile(home, store.files.db, {
      tmpPath: spoofTmp,
      conversationId: TEST_MAIN,
      name: "fake.png",
      purpose: "attachment",
    });
    assert.equal(loadPiImagesForFiles(home, [spoof]).length, 0);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fitProjectedEntry caps oversized tool_result output while keeping FileObject references intact", () => {
  const fileId = "a".repeat(64);
  const entry = {
    seq: 1,
    id: "e1",
    kind: "tool_result" as const,
    callId: "c1",
    isError: false,
    output: "X".repeat(600_000),
    files: [{ file: { id: fileId, name: "shot.png", mediaType: "image/png", size: 250_000, width: 800, height: 600 }, source: "inline" as const }],
  };
  const fitted = fitProjectedEntry(entry);
  assert.equal(fitted.kind, "tool_result");
  assert.equal(fitted.files?.[0]?.file.id, fileId);
  assert.ok((fitted.output?.length ?? 0) < entry.output.length);

  const userEntry = {
    seq: 2,
    id: "e2",
    kind: "user" as const,
    text: "B".repeat(700_000),
    files: [{ id: fileId, name: "shot.png", mediaType: "image/png", size: 1024 }],
  };
  const fittedUser = fitProjectedEntry(userEntry);
  assert.equal(fittedUser.kind, "user");
  assert.equal(fittedUser.files?.[0]?.id, fileId);
  assert.ok(fittedUser.text.length < userEntry.text.length);
});

test("settings persist keepAwake mode and default to running", () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-awake-set-"));
  const home = gookoHome({ GOOKO_HOME: dir });
  try {
    mkdirSync(home.root, { recursive: true });
    assert.equal(loadSettings(home).keepAwake, "running");
    assert.equal(saveSettings(home, { keepAwake: "always" }).keepAwake, "always");
    assert.equal(loadSettings(home).keepAwake, "always");
    assert.equal(saveSettings(home, { keepAwake: "off" }).keepAwake, "off");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
