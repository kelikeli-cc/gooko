// Videos: keyframe selection, Pi prompt notes, and (with ffmpeg on this Mac) unified CAS ingestion, posters, and keyframes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { framesDir, storedBlobPath, storedThumbInfo } from "../src/files/blobs.ts";
import { archiveHostFileAsync, ingestUploadedTempFile, loadPiImagesForFiles } from "../src/files/ingest.ts";
import { resolveTarget } from "../src/files/target.ts";
import { videoMimeForPath } from "../src/files/types.ts";
import { formatFilesForPiPrompt } from "../src/files/user-entry.ts";
import { pickFrameTimes } from "../src/files/video.ts";
import { gookoHome } from "../src/home.ts";
import type { FileObject } from "../src/protocol.ts";
import { TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

test("keyframes: start, a moment after each cut, the end; at least a second apart and at most eight", () => {
  assert.deepEqual(pickFrameTimes(46_167, [3867, 11_833, 16_700, 27_833, 27_867, 33_067, 42_033]), [300, 4367, 12_333, 17_200, 28_333, 33_567, 42_533, 45_967]);
  assert.deepEqual(pickFrameTimes(10_000, []), [300, 4900, 9800]);
  assert.deepEqual(pickFrameTimes(5000, [4100]), [300, 4800]);
  const many = pickFrameTimes(
    60_000,
    Array.from({ length: 40 }, (_, i) => i * 1500),
  );
  assert.equal(many.length, 8);
  assert.equal(many[0], 300);
  assert.equal(many.at(-1), 59_800);
  assert.deepEqual(pickFrameTimes(400, []), [200]);
});

test("a video FileObject tells the model about its keyframes in the one-way Pi prompt without any trailer", () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-vid-prompt-"));
  try {
    const home = gookoHome({ GOOKO_HOME: join(dir, "home") });
    const id = "a".repeat(64);
    mkdirSync(join(home.root, "files", "blobs", "aa"), { recursive: true });
    writeFileSync(join(home.root, "files", "blobs", "aa", id), Buffer.from("fake-mp4"));
    const ref: FileObject = {
      id,
      name: "demo.mp4",
      mediaType: "video/mp4",
      size: 3000,
      durationMs: 46_167,
      frames: [300, 4367],
    };
    const text = formatFilesForPiPrompt(home, TEST_MAIN, "看看这个流程", [ref]);
    assert.match(text, /demo\.mp4 \(video\/mp4, 3000 bytes, 46\.2 s\):/);
    assert.match(text, /keyframes are attached as pictures, in time order, taken at 0\.3 s, 4\.4 s\./);
    assert.ok(!text.includes("<!--gooko:files"));
    assert.match(formatFilesForPiPrompt(home, TEST_MAIN, "", [ref]), /^See the attached video\./);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

test("a video is archived by content with poster and keyframes, and uploaded videos grant uploader ownership", {
  skip: !hasFfmpeg && "no ffmpeg",
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-video-"));
  try {
    const home = gookoHome({ GOOKO_HOME: join(dir, "home") });
    const store = testStore(join(dir, "app.sqlite"));
    store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
    mkdirSync(join(dir, "uploads"), { recursive: true });
    const file = join(dir, "uploads", "clip.mp4");
    execFileSync("ffmpeg", [
      ...["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=320x240:d=1.5:r=10", "-f", "lavfi", "-i", "color=c=blue:s=320x240:d=1.5:r=10"],
      ...["-filter_complex", "[0][1]concat=n=2:v=1", "-pix_fmt", "yuv420p", "-y", file],
    ]);

    const archived = await archiveHostFileAsync(home, store.files.db, file, "markdown_media");
    assert.ok(archived.file);
    assert.equal(archived.file.mediaType, "video/mp4");
    assert.equal(archived.file.width, 320);
    assert.equal(archived.file.height, 240);
    assert.ok(Math.abs((archived.file.durationMs ?? 0) - 3000) < 200);
    assert.ok(storedBlobPath(home, archived.file.id));
    assert.equal(storedThumbInfo(home, archived.file.id)?.mimeType, "image/jpeg");
    store.files.insertRef({
      fileId: archived.file.id,
      conversationId: TEST_MAIN,
      entryId: "e1",
      role: "markdown_media",
      name: archived.file.name,
      mediaType: archived.file.mediaType,
      target: file,
      sourcePath: file,
    });
    assert.deepEqual(store.files.owners(archived.file.id), [TEST_USER]);

    // A path outside allowed roots is rejected by resolveTarget.
    assert.equal(resolveTarget(file, dir, [join(dir, "elsewhere")], home), undefined);

    // Uploaded video extracts keyframes and loads them for Pi.
    const uploadTmp = join(dir, "upload-clip.mp4");
    execFileSync("cp", [file, uploadTmp]);
    const uploaded = await ingestUploadedTempFile(home, store.files.db, {
      tmpPath: uploadTmp,
      conversationId: TEST_MAIN,
      name: "clip.mp4",
      purpose: "attachment",
    });
    assert.equal(uploaded.id, archived.file.id);
    assert.ok((uploaded.frames?.length ?? 0) >= 2);
    assert.ok(existsSync(framesDir(home, uploaded.id)));
    const piFrames = loadPiImagesForFiles(home, [uploaded]);
    assert.equal(piFrames.length, uploaded.frames?.length);
    assert.equal(piFrames[0]?.mimeType, "image/jpeg");
    assert.deepEqual(store.files.owners(uploaded.id), [TEST_USER]);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("videoMimeForPath recognizes supported video extensions and ignores non-videos", () => {
  assert.equal(videoMimeForPath("/tmp/clip.mp4"), "video/mp4");
  assert.equal(videoMimeForPath("/tmp/clip.MOV"), "video/quicktime");
  assert.equal(videoMimeForPath("/tmp/clip.webm"), "video/webm");
  assert.equal(videoMimeForPath("/tmp/clip.m4v"), "video/x-m4v");
  assert.equal(videoMimeForPath("/tmp/clip.png"), undefined);
});

test("video file ownership in files store isolates users cleanly", () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-video-owner-"));
  try {
    const store = testStore(join(dir, "app.sqlite"));
    const bob = store.accounts.createMember("bob");
    store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
    const fileId = "d".repeat(64);
    store.files.upsertFile({ id: fileId, sniffedType: "video/mp4", size: 1234, durationMs: 3000, frames: [300, 1500] });
    store.files.insertRef({
      fileId,
      conversationId: TEST_MAIN,
      entryId: "__staged__",
      role: "upload",
      name: "clip.mp4",
      mediaType: "video/mp4",
      target: null,
      sourcePath: null,
    });
    assert.deepEqual(store.files.owners(fileId), [TEST_USER]);
    assert.ok(store.files.ownedMeta(TEST_USER, fileId));
    assert.equal(store.files.ownedMeta(bob.id, fileId), undefined);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
