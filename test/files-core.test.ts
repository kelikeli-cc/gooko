import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { blobPath, framesDir, materializeAttachmentForPi, storedBlobPath, thumbPath, writeBlobBufferSync } from "../src/files/blobs.ts";
import { inspectFilesStore, runFilesGc } from "../src/files/gc.ts";
import { archiveHostFileSync, externalizeEntryImages, ingestUploadedTempFile, loadPiImagesForFiles } from "../src/files/ingest.ts";
import { createSemaphore } from "../src/files/semaphore.ts";
import {
  bindCommandFileRefsToEntry,
  deleteTemporaryConversationRefs,
  getStoredFile,
  initFilesTables,
  insertFileRef,
  queryConversationFiles,
  queryEntryFileRefs,
  queryFileOwners,
  replaceAvatarRef,
  resolveOwnedFiles,
  setCommandFileRefs,
  setFirstAttachmentFileRefs,
  syncDraftFileRefs,
  upsertFile,
} from "../src/files/store.ts";
import { resolveDisposition, safeFileName, sniffMimeFromBytes } from "../src/files/types.ts";
import { verifyFilesStore } from "../src/files/verify.ts";
import { pickFrameTimes } from "../src/files/video.ts";
import { scratch } from "./helpers.ts";

// Minimal valid 1x1 red PNG
const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
// Minimal valid 2x2 PNG
const PNG_2X2 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8BQDwQMQAwGAA0AAgE2l2g4AAAAAElFTkSuQmCC", "base64");

function makeTestDb() {
  const dir = scratch("files-core-");
  const home = { root: dir, piDir: join(dir, "pi"), sessionsDir: join(dir, "sessions") };
  const db = new DatabaseSync(join(dir, "app.sqlite"));
  db.exec(`
    CREATE TABLE conversations (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, media_rev INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE commands (key TEXT PRIMARY KEY, file_ids TEXT);
    INSERT INTO conversations (id, user_id) VALUES ('main_alice', 'alice'), ('session_alice_1', 'alice'), ('main_bob', 'bob');
  `);
  initFilesTables(db);
  return { dir, home, db };
}

test("CAS blob storage writes extensionless 0400 read-only files and Pi clone gets writable 0600 isolation", () => {
  const { home } = makeTestDb();
  const payload = Buffer.from("hello world\n", "utf8");
  const written = writeBlobBufferSync(home, payload);
  const expectedId = createHash("sha256").update(payload).digest("hex");

  assert.equal(written.id, expectedId);
  assert.equal(written.created, true);
  assert.equal(written.path, blobPath(home, expectedId));
  assert.ok(!written.path.includes("."), "CAS blob path must be extensionless");
  assert.equal(statSync(written.path).mode & 0o777, 0o400, "CAS blob must be read-only 0400");

  // Dedup write returns created=false and preserves 0400 mode
  const again = writeBlobBufferSync(home, payload);
  assert.equal(again.created, false);
  assert.equal(again.id, expectedId);

  // Materializing for Pi creates an isolated 0600 writable clone; mutating it never alters the CAS blob
  const piCopy = materializeAttachmentForPi(home, "session_alice_1", expectedId, "notes.txt");
  assert.ok(piCopy);
  assert.ok(piCopy.startsWith(join(home.sessionsDir, "session_alice_1", "attachments")));
  assert.equal(statSync(piCopy).mode & 0o777, 0o600, "Pi attachment clone must be writable 0600");

  writeFileSync(piCopy, "mutated by agent sed -i\n", "utf8");
  assert.equal(readFileSync(piCopy, "utf8"), "mutated by agent sed -i\n");
  assert.equal(readFileSync(written.path, "utf8"), "hello world\n", "CAS blob must remain completely untouched");
});

test("ingestUploadedTempFile sniffs magic bytes, enforces avatar constraints, handles HEIC, and backfills video frames", async () => {
  const { dir, home, db } = makeTestDb();

  // 1. PNG bytes disguised with .html filename are sniffed as image/png, no sourcePath
  const disguised = join(dir, "tmp-png.part");
  writeFileSync(disguised, TINY_PNG);
  const uploaded = await ingestUploadedTempFile(home, db, {
    tmpPath: disguised,
    conversationId: "main_alice",
    name: "evil.html",
    purpose: "attachment",
  });
  assert.equal(uploaded.mediaType, "image/png");
  assert.equal(uploaded.width, 1);
  assert.equal(uploaded.height, 1);
  assert.equal(uploaded.sourcePath, undefined);
  assert.equal(existsSync(disguised), false, "temp upload file must be consumed");

  // 2. Avatar rejects SVG by extension and by content
  const svgFile = join(dir, "tmp-avatar.svg");
  writeFileSync(svgFile, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  await assert.rejects(
    () => ingestUploadedTempFile(home, db, { tmpPath: svgFile, conversationId: "main_alice", name: "avatar.svg", purpose: "avatar" }),
    /PNG|JPEG|HEIC|WebP/,
  );
  assert.equal(existsSync(svgFile), false);

  // 3. Valid square PNG <= 512px succeeds for avatar without sips
  const avatarFile = join(dir, "tmp-avatar.png");
  writeFileSync(avatarFile, PNG_2X2);
  const avatar = await ingestUploadedTempFile(home, db, {
    tmpPath: avatarFile,
    conversationId: "main_alice",
    name: "photo.png",
    purpose: "avatar",
  });
  assert.equal(avatar.mediaType, "image/png");
  assert.equal(avatar.name, "avatar.png");
  assert.equal(avatar.width, 2);
  assert.equal(avatar.height, 2);
  assert.equal(avatar.sourcePath, undefined);

  // 4. HEIC conversion hook runs and rewrites filename to .jpg
  const heicFile = join(dir, "tmp-heic.heic");
  writeFileSync(heicFile, Buffer.from([0x00, 0x00, 0x00, 0x18, ...Buffer.from("ftypheic"), 0, 0, 0, 0]));
  const converted = await ingestUploadedTempFile(home, db, {
    tmpPath: heicFile,
    conversationId: "main_alice",
    name: "IMG_001.HEIC",
    purpose: "attachment",
    convertHeic: async (_from, to) => {
      writeFileSync(to, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, ...Buffer.from("JFIF\0")]));
    },
  });
  assert.equal(converted.name, "IMG_001.jpg");
  assert.equal(converted.mediaType, "image/jpeg");

  // 5. Video dedup backfill: upsertFile preserves existing fields and fills null frames_json
  const vidId = "a".repeat(64);
  upsertFile(db, { id: vidId, sniffedType: "video/mp4", size: 1000, width: 1280, height: 720, durationMs: 5000, frames: null });
  assert.equal(getStoredFile(db, vidId)?.frames, null);
  upsertFile(db, { id: vidId, sniffedType: "video/mp4", size: 1000, frames: [1000, 2500, 4000] });
  assert.deepEqual(getStoredFile(db, vidId)?.frames, [1000, 2500, 4000]);
  assert.equal(getStoredFile(db, vidId)?.durationMs, 5000);
});

test("resolveOwnedFiles enforces strict multi-user isolation and authoritative metadata", () => {
  const { home, db } = makeTestDb();
  const blob = writeBlobBufferSync(home, TINY_PNG);
  upsertFile(db, { id: blob.id, sniffedType: "image/png", size: blob.size, width: 1, height: 1 });
  insertFileRef(db, {
    fileId: blob.id,
    conversationId: "main_alice",
    entryId: "__staged__",
    role: "upload",
    name: "secret.png",
    mediaType: "image/png",
  });

  // Owner Alice resolves her own file with authoritative size and mediaType
  const aliceFiles = resolveOwnedFiles(db, "alice", [{ id: blob.id, name: "renamed.png" }]);
  assert.equal(aliceFiles.length, 1);
  assert.equal(aliceFiles[0]!.name, "renamed.png");
  assert.equal(aliceFiles[0]!.size, TINY_PNG.length);
  assert.equal(aliceFiles[0]!.mediaType, "image/png");
  assert.equal(aliceFiles[0]!.sourcePath, undefined);

  // Member Bob cannot steal Alice's fileId
  assert.throws(() => resolveOwnedFiles(db, "bob", [{ id: blob.id }]), /File not found/);
  assert.deepEqual(queryFileOwners(db, blob.id), ["alice"]);

  // Invalid fileId format is rejected
  assert.throws(() => resolveOwnedFiles(db, "alice", [{ id: "not-a-sha256" }]), /Invalid file ID/);
});

test("file_refs lifecycle (avatar, draft, command -> entry, first, temp cleanup) and pagination", () => {
  const { home, db } = makeTestDb();
  const b1 = writeBlobBufferSync(home, TINY_PNG);
  const b2 = writeBlobBufferSync(home, PNG_2X2);
  upsertFile(db, { id: b1.id, sniffedType: "image/png", size: b1.size, width: 1, height: 1 });
  upsertFile(db, { id: b2.id, sniffedType: "image/png", size: b2.size, width: 2, height: 2 });

  // Avatar replace cleans old row
  replaceAvatarRef(db, "main_alice", b1.id);
  replaceAvatarRef(db, "main_alice", b2.id);
  assert.deepEqual(
    queryEntryFileRefs(db, "main_alice", ["__avatar__"])
      .get("__avatar__")
      ?.map((r) => r.fileId),
    [b2.id],
  );

  // Draft sync
  syncDraftFileRefs(db, "main_alice", [{ id: b1.id, name: "d.png", mediaType: "image/png" }]);
  assert.equal(queryEntryFileRefs(db, "main_alice", ["__draft__"]).get("__draft__")?.length, 1);

  // Command -> bound entry
  setCommandFileRefs(db, "main_alice", "cmd-1", [{ id: b1.id, name: "a.png", mediaType: "image/png" }]);
  bindCommandFileRefsToEntry(db, "main_alice", "cmd-1", "entry-1", 1000);
  assert.equal(queryEntryFileRefs(db, "main_alice", ["__cmd:cmd-1"]).size, 0);
  assert.equal(queryEntryFileRefs(db, "main_alice", ["entry-1"]).get("entry-1")?.[0]?.fileId, b1.id);

  // Persisted conversation files excludes special entries and paginates with cursor
  insertFileRef(db, {
    fileId: b2.id,
    conversationId: "main_alice",
    entryId: "entry-2",
    role: "markdown_media",
    name: "chart.png",
    mediaType: "image/png",
    sourcePath: "/tmp/chart.png",
    createdAt: 2000,
  });
  setFirstAttachmentFileRefs(db, "main_alice", [{ id: b1.id, name: "first.png", mediaType: "image/png" }]);
  const page1 = queryConversationFiles(db, "main_alice", { limit: 1 });
  assert.equal(page1.items.length, 1);
  assert.equal(page1.items[0]!.entryId, "entry-2");
  assert.equal(page1.items[0]!.file.sourcePath, "/tmp/chart.png");
  assert.ok(page1.nextCursor);

  const page2 = queryConversationFiles(db, "main_alice", { limit: 1, cursor: page1.nextCursor });
  assert.equal(page2.items.length, 1);
  assert.equal(page2.items[0]!.entryId, "entry-1");
  assert.equal(page2.items[0]!.file.sourcePath, undefined);
  assert.equal(page2.nextCursor, undefined);

  deleteTemporaryConversationRefs(db, "main_alice");
  assert.equal(queryEntryFileRefs(db, "main_alice", ["__draft__", "__first__"]).size, 0);
  assert.equal(queryEntryFileRefs(db, "main_alice", ["__avatar__"]).get("__avatar__")?.length, 1, "avatar must survive temp cleanup");
});

test("createSemaphore never exceeds max under concurrent microtask bursts", async () => {
  const withSlot = createSemaphore(2);
  let active = 0;
  let maxSeen = 0;
  await Promise.all(
    Array.from({ length: 24 }, (_, idx) =>
      withSlot(async () => {
        active += 1;
        maxSeen = Math.max(maxSeen, active);
        await new Promise((r) => setTimeout(r, idx % 3));
        active -= 1;
      }),
    ),
  );
  assert.equal(maxSeen, 2);
});

test("safeFileName handles emoji surrogates, CJK byte budget, bidi overrides, and Pi materialization without ENAMETOOLONG/URIError", () => {
  const { home } = makeTestDb();
  const emojiName = `a${"😀".repeat(65)}.png`;
  const cleanEmoji = safeFileName(emojiName);
  assert.doesNotThrow(() => encodeURIComponent(cleanEmoji));
  assert.ok(Buffer.byteLength(cleanEmoji, "utf8") <= 180);

  const cjkName = `${"中文设计稿".repeat(40)}.png`;
  const cleanCjk = safeFileName(cjkName);
  assert.ok(Buffer.byteLength(cleanCjk, "utf8") <= 180);

  const blob = writeBlobBufferSync(home, TINY_PNG);
  const piPath = materializeAttachmentForPi(home, "session_alice_1", blob.id, cjkName);
  assert.ok(piPath, "CJK filename must fit within APFS 255-byte NAME_MAX after appending short hash");

  const bidi = safeFileName("report\u202Egpj.exe");
  assert.ok(!bidi.includes("\u202E"));
});

test("insertFileRef refreshes __staged__ TTL on dedup and reports inserted boolean accurately", () => {
  const { home, db } = makeTestDb();
  const blob = writeBlobBufferSync(home, TINY_PNG);
  upsertFile(db, { id: blob.id, sniffedType: "image/png", size: blob.size, createdAt: 100 });
  const first = insertFileRef(db, {
    fileId: blob.id,
    conversationId: "main_alice",
    entryId: "__staged__",
    role: "upload",
    name: "a.png",
    mediaType: "image/png",
    createdAt: 100,
  });
  const second = insertFileRef(db, {
    fileId: blob.id,
    conversationId: "main_alice",
    entryId: "__staged__",
    role: "upload",
    name: "a.png",
    mediaType: "image/png",
    createdAt: 9999,
  });
  assert.equal(first, true);
  assert.equal(second, false);
  assert.equal(queryEntryFileRefs(db, "main_alice", ["__staged__"]).get("__staged__")?.[0]?.createdAt, 9999);
});

test("archiveHostFileSync rejects role-mismatched files before CAS write, externalizeEntryImages dryRun hashes, and pickFrameTimes edge cases", () => {
  const { dir, home, db } = makeTestDb();
  const pdfPath = join(dir, "doc.pdf");
  writeFileSync(pdfPath, Buffer.from("%PDF-1.7\nhello"));
  const res = archiveHostFileSync(home, db, pdfPath, "markdown_media");
  assert.equal(res.file, undefined);
  assert.equal(res.rejected, true);
  const pdfHash = createHash("sha256").update(Buffer.from("%PDF-1.7\nhello")).digest("hex");
  assert.equal(storedBlobPath(home, pdfHash), undefined, "rejected file must not leave an orphan CAS blob");

  // dryRun computes real SHA-256 without writing blob to disk
  const dry = externalizeEntryImages(
    home,
    { type: "message", message: { role: "toolResult", content: [{ type: "image", mimeType: "image/png", data: PNG_2X2.toString("base64") }] } },
    { dryRun: true },
  );
  assert.equal(dry.images.length, 1);
  assert.equal(dry.images[0]!.file.id.length, 64);
  assert.equal(dry.images[0]!.created, true);
  assert.equal(storedBlobPath(home, dry.images[0]!.file.id), undefined);

  // pickFrameTimes handles max=1 and negative scene timestamps cleanly
  assert.equal(pickFrameTimes(60_000, [-500, 1000, 5000, 15000], 1).length, 1);
  assert.ok(pickFrameTimes(60_000, [-500, 1000], 4).every((t) => t >= 0));
});

test("runFilesGc sweeps expired __staged__ and orphan blobs/thumbs/frames without touching referenced or recent blobs", async () => {
  const { home, db } = makeTestDb();
  const now = 1_800_000_000_000;
  const oldTs = now - 10 * 86_400_000;
  const recentTs = now - 1 * 86_400_000;

  // 1. Old expired staged blob (should be deleted along with thumb & frames)
  const bExpired = writeBlobBufferSync(home, Buffer.from("expired-staged"));
  upsertFile(db, { id: bExpired.id, size: bExpired.size, createdAt: oldTs });
  insertFileRef(db, {
    fileId: bExpired.id,
    conversationId: "main_alice",
    entryId: "__staged__",
    role: "upload",
    name: "abandoned.bin",
    mediaType: "application/octet-stream",
    createdAt: oldTs,
  });
  utimesSync(bExpired.path, new Date(oldTs), new Date(oldTs));
  const expThumb = thumbPath(home, bExpired.id, ".jpg");
  mkdirSync(join(expThumb, ".."), { recursive: true });
  writeFileSync(expThumb, Buffer.from("thumb"));
  const expFrames = framesDir(home, bExpired.id);
  mkdirSync(expFrames, { recursive: true });
  writeFileSync(join(expFrames, "1000.jpg"), Buffer.from("frame"));

  // 2. Recent staged blob (must survive grace window)
  const bRecentStaged = writeBlobBufferSync(home, Buffer.from("recent-staged"));
  upsertFile(db, { id: bRecentStaged.id, size: bRecentStaged.size, createdAt: recentTs });
  insertFileRef(db, {
    fileId: bRecentStaged.id,
    conversationId: "main_alice",
    entryId: "__staged__",
    role: "upload",
    name: "recent.bin",
    mediaType: "application/octet-stream",
    createdAt: recentTs,
  });

  // 3. Old persisted / draft / cmd / avatar blobs (must NEVER be deleted)
  const bPersisted = writeBlobBufferSync(home, Buffer.from("persisted-ref"));
  upsertFile(db, { id: bPersisted.id, size: bPersisted.size, createdAt: oldTs });
  insertFileRef(db, {
    fileId: bPersisted.id,
    conversationId: "main_alice",
    entryId: "e-1",
    role: "upload",
    name: "keep.txt",
    mediaType: "text/plain",
    createdAt: oldTs,
  });
  utimesSync(bPersisted.path, new Date(oldTs), new Date(oldTs));

  const bDraft = writeBlobBufferSync(home, Buffer.from("draft-ref"));
  upsertFile(db, { id: bDraft.id, size: bDraft.size, createdAt: oldTs });
  syncDraftFileRefs(db, "main_alice", [{ id: bDraft.id, name: "draft.txt", mediaType: "text/plain" }], oldTs);
  utimesSync(bDraft.path, new Date(oldTs), new Date(oldTs));

  // Dry run reports without deleting
  const dry = await runFilesGc(home, db, { apply: false, now });
  assert.equal(dry.expiredStagedRefs, 1);
  assert.equal(dry.orphanDbRows, 1);
  assert.equal(dry.orphanBlobs, 1);
  assert.equal(dry.removedThumbs, 1);
  assert.equal(dry.removedFrameDirs, 1);
  assert.ok(storedBlobPath(home, bExpired.id), "dry-run must not delete blobs");

  // Apply sweeps expired staged & orphan derived assets only
  const applied = await runFilesGc(home, db, { apply: true, now });
  assert.equal(applied.expiredStagedRefs, 1);
  assert.equal(applied.orphanBlobs, 1);
  assert.equal(storedBlobPath(home, bExpired.id), undefined);
  assert.equal(existsSync(expThumb), false);
  assert.equal(existsSync(expFrames), false);
  assert.ok(storedBlobPath(home, bRecentStaged.id));
  assert.ok(storedBlobPath(home, bPersisted.id));
  assert.ok(storedBlobPath(home, bDraft.id));

  const stats = await inspectFilesStore(home, db);
  assert.equal(stats.diskBlobs, 3);
  assert.equal(stats.orphanBlobs, 0);
});

test("externalizeEntryImages, archiveHostFileSync, loadPiImagesForFiles, and resolveDisposition XSS policy", () => {
  const { dir, home, db } = makeTestDb();

  // Externalize inline Base64 image to fileId
  const entry = {
    type: "message",
    message: {
      role: "toolResult",
      content: [
        { type: "text", text: "ok" },
        { type: "image", mimeType: "image/png", data: TINY_PNG.toString("base64") },
        { type: "image", mimeType: "image/png", data: Buffer.from("not-an-image").toString("base64") },
      ],
    },
  };
  const ext = externalizeEntryImages(home, entry);
  assert.equal(ext.changed, true);
  assert.equal(ext.images.length, 1);
  assert.equal(ext.omitted, 1);
  const blocks = (ext.entry as { message: { content: Record<string, unknown>[] } }).message.content;
  assert.equal(blocks[1]!.fileId, ext.images[0]!.file.id);
  assert.equal(blocks[2]!.omitted, true);

  // loadPiImagesForFiles reads valid raster images back for Pi
  const piImages = loadPiImagesForFiles(home, [ext.images[0]!.file]);
  assert.equal(piImages.length, 1);
  assert.equal(piImages[0]!.mimeType, "image/png");

  // archiveHostFileSync archives host file with sourcePath
  const localImg = join(dir, "shot.png");
  writeFileSync(localImg, PNG_2X2);
  const archived = archiveHostFileSync(home, db, localImg, "markdown_media");
  assert.ok(archived.file);
  assert.equal(archived.file.sourcePath, localImg);
  assert.equal(archived.file.width, 2);
  assert.equal(archived.file.height, 2);

  // resolveDisposition XSS enforcement
  assert.match(resolveDisposition("text/html", "evil.html", "inline").contentDisposition, /^attachment;/);
  assert.match(resolveDisposition("application/xml", "evil.xml", "inline").contentDisposition, /^attachment;/);
  assert.match(resolveDisposition("text/javascript", "evil.js", "inline").contentDisposition, /^attachment;/);
  assert.match(resolveDisposition("image/png", "ok.png", "inline").contentDisposition, /^inline;/);
  assert.match(resolveDisposition("application/pdf", "doc.pdf", "inline").contentDisposition, /^inline;/);
  const svgInline = resolveDisposition("image/svg+xml", "icon.svg", "inline");
  assert.match(svgInline.contentDisposition, /^inline;/);
  assert.ok(svgInline.csp?.includes("sandbox"));
  const svgAttach = resolveDisposition("image/svg+xml", "icon.svg", null);
  assert.match(svgAttach.contentDisposition, /^attachment;/);
  assert.ok(svgAttach.csp?.includes("sandbox"));

  // Magic byte sniffer basics
  assert.equal(sniffMimeFromBytes(TINY_PNG), "image/png");
  assert.equal(sniffMimeFromBytes(Buffer.from("%PDF-1.7\n")), "application/pdf");
});

test("files verify reports dangling refs, missing blobs and, with --deep, a blob whose bytes are not its id", () => {
  const { home, db } = makeTestDb();
  const blob = writeBlobBufferSync(home, TINY_PNG);
  upsertFile(db, { id: blob.id, sniffedType: "image/png", size: blob.size, width: 1, height: 1 });
  insertFileRef(db, { fileId: blob.id, conversationId: "main_alice", entryId: "e1", role: "upload", name: "a.png", mediaType: "image/png" });
  insertFileRef(db, { fileId: null, conversationId: "main_alice", entryId: "e1", role: "markdown_dir", name: "dir", mediaType: "inode/directory" });
  const clean = verifyFilesStore(home, db, { deep: true });
  assert.deepEqual(clean, { ok: true, totalFiles: 1, totalRefs: 2, verifiedBlobs: 1, errors: [] });

  // Same size, other bytes: only the deep check sees it.
  chmodSync(blob.path, 0o600);
  const tampered = Buffer.from(TINY_PNG);
  tampered.writeUInt8(tampered.readUInt8(tampered.length - 1) ^ 0xff, tampered.length - 1);
  writeFileSync(blob.path, tampered);
  chmodSync(blob.path, 0o400);
  assert.equal(verifyFilesStore(home, db).ok, true);
  assert.match(verifyFilesStore(home, db, { deep: true }).errors.join("\n"), /SHA-256 mismatch/);

  const ghost = "f".repeat(64);
  insertFileRef(db, { fileId: ghost, conversationId: "main_alice", entryId: "e2", role: "upload", name: "b.png", mediaType: "image/png" });
  const other = "e".repeat(64);
  upsertFile(db, { id: other, sniffedType: "image/png", size: 3 });
  insertFileRef(db, { fileId: other, conversationId: "main_alice", entryId: "e3", role: "upload", name: "c.png", mediaType: "image/png" });
  const broken = verifyFilesStore(home, db);
  assert.equal(broken.ok, false);
  assert.match(broken.errors.join("\n"), /Dangling file_refs#\d+ .*missing files row f{64}/);
  assert.match(broken.errors.join("\n"), /Missing blob on disk for referenced file e{64}/);
});
