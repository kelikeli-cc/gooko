// Unified files & markdown-target ingestion/projection tests (migrated from legacy media-refs to src/files/*).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { ConversationHost } from "../src/conversations.ts";
import { storedBlobPath } from "../src/files/blobs.ts";
import { inspectFilesStore } from "../src/files/gc.ts";
import { handleFilesHttpRequest } from "../src/files/http.ts";
import { archiveHostFileSync, externalizeEntryImages } from "../src/files/ingest.ts";
import { extractEntryFileTargets, scanEntryFilesSync } from "../src/files/scan-queue.ts";
import { resolveTarget, targetCandidates } from "../src/files/target.ts";
import { FILE_SCANNER_VERSION, imageSize } from "../src/files/types.ts";
import { isLocalTarget } from "../src/shared/local-target.ts";
import { scratch, TEST_USER, testHome, testStore } from "./helpers.ts";

const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
const GIF_3x2 = Buffer.concat([Buffer.from("GIF89a", "ascii"), Buffer.from([3, 0, 2, 0, 0, 0, 0])]);
const JPEG_640x480 = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00,
]);

const assistant = (id: string, text: string) => ({ id, type: "message", message: { role: "assistant", content: [{ type: "text", text }] } });

test("finds local image targets in assistant markdown and tool results, not remote ones", () => {
  const md = [
    "![house](/tmp/house.png)",
    '![t](~/shots/a.png "title")',
    "![rel](out/render.png)",
    "![spaced](</tmp/my shot.png>)",
    "![web](https://example.com/x.png)",
    "![data](data:image/png;base64,AAAA)",
    "![file](file:///tmp/f.png)",
  ].join("\n");
  const targets = (entry: unknown) => extractEntryFileTargets(entry).map((t) => `${t.role}:${t.target}`);
  assert.deepEqual(targets(assistant("a", md)), [
    "markdown_media:/tmp/house.png",
    "markdown_media:~/shots/a.png",
    "markdown_media:out/render.png",
    "markdown_media:/tmp/my shot.png",
    "markdown_media:file:///tmp/f.png",
  ]);
  assert.deepEqual(targets(assistant("f", "```md\n![x](/Users/me/secret.png)\n```\n![y](/tmp/y.png)")), ["markdown_media:/tmp/y.png"]);
  assert.deepEqual(targets(assistant("i", "write `![x](/Users/me/a.png)` to embed")), []);
  assert.deepEqual(targets(assistant("q", "> ```\n> ![x](/Users/me/b.png)\n> ```\n")), []);
  const tool = { id: "t", type: "message", message: { role: "toolResult", content: [{ type: "text", text: '{"imagePath": "/tmp/s.png"}' }] } };
  assert.deepEqual(targets(tool), ["tool_path:/tmp/s.png"]);
  const user = { id: "u", type: "message", message: { role: "user", content: "![x](/tmp/u.png)" } };
  assert.deepEqual(extractEntryFileTargets(user), []);
});

test("reads displayed pixel size from PNG, GIF and JPEG headers, EXIF rotation applied", () => {
  assert.deepEqual(imageSize(TINY_PNG), { width: 1, height: 1 });
  assert.deepEqual(imageSize(GIF_3x2), { width: 3, height: 2 });
  assert.deepEqual(imageSize(JPEG_640x480), { width: 640, height: 480 });
  const exif = Buffer.from([
    0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x12, 0x01, 0x03, 0x00, 0x01, 0x00,
    0x00, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);
  const rotated = Buffer.concat([Buffer.from([0xff, 0xd8]), exif, Buffer.from([0xff]), JPEG_640x480.subarray(8)]);
  assert.deepEqual(imageSize(rotated), { width: 480, height: 640 });
  const bogus = Buffer.from(rotated);
  bogus[2 + 4 + 6 + 8 + 2 + 8] = 9;
  assert.deepEqual(imageSize(bogus), { width: 640, height: 480 });
  const notIhdr = Buffer.from(TINY_PNG);
  notIhdr.write("tEXt", 12, "ascii");
  assert.equal(imageSize(notIhdr), undefined);
  assert.equal(imageSize(Buffer.from("not an image")), undefined);
  const bmp = Buffer.alloc(54);
  bmp.write("BM", 0, "ascii");
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(5, 18);
  bmp.writeInt32LE(-3, 22);
  assert.deepEqual(imageSize(bmp), { width: 5, height: 3 }, "a top-down BMP");
});

test("archives by content: same bytes same id, survives the original, refuses non-images for tool_path", () => {
  const dir = scratch("files-archive");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  store.upsertConversation({ id: "c1", kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: "c1" });
  const file = join(dir, "x.png");
  writeFileSync(file, TINY_PNG);
  const res = archiveHostFileSync(home, store.files.db, file, "markdown_media");
  assert.ok(res.file);
  assert.equal(res.file.mediaType, "image/png");
  assert.equal(res.file.width, 1);
  assert.equal(res.file.height, 1);
  const res2 = archiveHostFileSync(home, store.files.db, file, "markdown_media");
  assert.ok(res2.file);
  assert.equal(res2.file.id, res.file.id);
  rmSync(file);
  const blob = storedBlobPath(home, res.file.id);
  assert.ok(blob);
  assert.deepEqual(readFileSync(blob), TINY_PNG);

  mkdirSync(join(dir, "cwd", "out"), { recursive: true });
  writeFileSync(join(dir, "cwd", "out", "r.png"), TINY_PNG);
  const resolvedRel = resolveTarget("out/r.png", join(dir, "cwd"), [join(dir, "cwd")], home);
  assert.ok(resolvedRel);
  const relRes = archiveHostFileSync(home, store.files.db, resolvedRel.real, "markdown_media");
  assert.equal(relRes.file?.id, res.file.id);

  writeFileSync(join(dir, "notes.bmp"), "just text with an image extension");
  const rejected = archiveHostFileSync(home, store.files.db, join(dir, "notes.bmp"), "tool_path");
  assert.equal(rejected.file, undefined);
  assert.equal(rejected.rejected, true);

  mkdirSync(join(dir, "elsewhere"), { recursive: true });
  writeFileSync(join(dir, "elsewhere", "a.png"), TINY_PNG);
  assert.equal(resolveTarget(join(dir, "elsewhere", "a.png"), undefined, [join(dir, "cwd")], home), undefined);
  assert.equal(storedBlobPath(home, "../../etc/passwd"), undefined);
  store.close();
});

test("projected entries carry gooko://files URIs and FileObjects, and copies outlive overwritten paths", () => {
  const dir = scratch("files-project");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  const host = new ConversationHost(home, store, { model: "test/model" });
  host.create("c", "main", dir, "Gooko", TEST_USER);
  const shot = join(dir, "shot.png");
  writeFileSync(shot, TINY_PNG);
  const e1 = assistant("e1", `done\n\n![render](${shot})\n`);
  store.appendEntries("c", [e1]);
  scanEntryFilesSync(home, store, store.files.db, "c", "e1", extractEntryFileTargets(e1));

  const first = host.history("c", Number.MAX_SAFE_INTEGER);
  assert.equal(first[0]?.kind, "assistant");
  const id1 = first[0].embeddedFileIds?.[0];
  assert.ok(id1);
  const f1 = first[0].files?.[id1];
  assert.ok(f1);
  assert.deepEqual({ width: f1.width, height: f1.height }, { width: 1, height: 1 });
  assert.ok(first[0].parts[0]?.type === "text" && first[0].parts[0].text.includes(`gooko://files/${id1}`));

  writeFileSync(shot, GIF_3x2);
  const e2 = assistant("e2", `again\n\n![render](${shot})\n`);
  store.appendEntries("c", [e2]);
  scanEntryFilesSync(home, store, store.files.db, "c", "e2", extractEntryFileTargets(e2));
  const page = host.history("c", Number.MAX_SAFE_INTEGER);
  assert.equal(page[0]?.kind, "assistant");
  assert.equal(page[1]?.kind, "assistant");
  const id2 = page[1].embeddedFileIds?.[0];
  assert.ok(id2);
  assert.equal(page[0].embeddedFileIds?.[0], id1);
  assert.notEqual(id2, id1);
  assert.equal(page[1].files?.[id2]?.mediaType, "image/gif");
  rmSync(shot);
  assert.ok(storedBlobPath(home, id1));
  assert.ok(storedBlobPath(home, id2));
  store.close();
});

test("files a reply links on this Mac are targets too, including relative paths, parens, and reference defs, not web/anchors/code", () => {
  const targets = (text: string) => extractEntryFileTargets(assistant("l", text)).map((t) => `${t.role}:${t.target}`);
  assert.deepEqual(
    targets(
      [
        "[报告.pdf](/Users/me/out/报告.pdf) and [notes](~/n.md) [spaced](</tmp/a b.zip>) [f](file:///tmp/f.txt)",
        "[web](https://example.com/a.pdf) [rel](pkg/a.ts) [proto](//cdn.example.com/x) [anchor](#top) [parens](/tmp/a(1).png)",
        "![shot](/tmp/s.png) [same shot](/tmp/s.png) `[code](/tmp/c.pdf)`",
        "[ref-doc][r1] ![ref-pic][r2]",
        "",
        "[r1]: ./docs/ref.md",
        "[r2]: /tmp/ref(2).png",
      ].join("\n"),
    ),
    [
      "markdown_media:/tmp/s.png",
      "markdown_media:/tmp/ref(2).png",
      "markdown_file:/Users/me/out/报告.pdf",
      "markdown_file:~/n.md",
      "markdown_file:/tmp/a b.zip",
      "markdown_file:file:///tmp/f.txt",
      "markdown_file:pkg/a.ts",
      "markdown_file:/tmp/a(1).png",
      "markdown_file:/tmp/s.png",
      "markdown_file:./docs/ref.md",
    ],
  );
});

test("a linked file is archived under its name and outlives the original; an SVG is archived safely; a linked folder resolves as dir", () => {
  const dir = scratch("files-links");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  store.upsertConversation({ id: "c1", kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: "c1" });
  const pdf = join(dir, "报告.pdf");
  writeFileSync(pdf, "%PDF-1.4 fake");
  const pdfRes = archiveHostFileSync(home, store.files.db, pdf, "markdown_file");
  assert.ok(pdfRes.file);
  assert.equal(pdfRes.file.mediaType, "application/pdf");
  assert.equal(pdfRes.file.name, "报告.pdf");
  assert.equal(pdfRes.file.size, 13);
  rmSync(pdf);
  assert.equal(readFileSync(storedBlobPath(home, pdfRes.file.id)!, "utf8"), "%PDF-1.4 fake");

  writeFileSync(join(dir, "d.svg"), "<svg/>");
  const svgRes = archiveHostFileSync(home, store.files.db, join(dir, "d.svg"), "markdown_file");
  assert.ok(svgRes.file);
  assert.equal(svgRes.file.mediaType, "image/svg+xml");

  const dirResolved = resolveTarget(dir, dir, [dir], home);
  assert.equal(dirResolved?.kind, "dir");
  assert.equal(archiveHostFileSync(home, store.files.db, dir, "markdown_media").file, undefined);
  assert.equal(archiveHostFileSync(home, store.files.db, join(dir, "gone.pdf"), "markdown_file").file, undefined);
  store.close();
});

test("a reply never keeps a copy of a file its person may not read: someone else's part of Gooko's home", () => {
  const dir = scratch("files-isolation");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  const bob = store.accounts.createMember("bob");
  const host = new ConversationHost(home, store, { model: "test/model" });
  host.create("c-bob", "main", join(home.root, "users", bob.id), "Bob", bob.id);
  const ownerSecret = join(home.root, "users", TEST_USER, "secret.png");
  mkdirSync(join(home.root, "users", TEST_USER), { recursive: true });
  writeFileSync(ownerSecret, TINY_PNG);
  const entry = assistant("e1", `![leak](${ownerSecret})`);
  store.appendEntries("c-bob", [entry]);
  scanEntryFilesSync(home, store, store.files.db, "c-bob", "e1", extractEntryFileTargets(entry));
  const hist = host.history("c-bob", Number.MAX_SAFE_INTEGER);
  assert.equal(hist[0]?.kind, "assistant");
  assert.equal(hist[0].files, undefined);
  assert.equal(store.files.entryRefs("c-bob", ["e1"]).size, 0);
  store.close();
});

test("supports >8 targets per entry, retries pending files without overwriting existing refs, and self-heals old scanner rows", () => {
  const dir = scratch("files-retry");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  const host = new ConversationHost(home, store, { model: "test/model" });
  host.create("c1", "main", dir, "Gooko", TEST_USER);
  const paths = Array.from({ length: 12 }, (_, i) => join(dir, `img-${i}.png`));
  for (let i = 0; i < 10; i += 1) writeFileSync(paths[i]!, TINY_PNG);
  const entry = assistant("e1", paths.map((p, i) => `![p${i}](${p})`).join("\n"));
  store.appendEntries("c1", [entry]);

  const targets = extractEntryFileTargets(entry);
  scanEntryFilesSync(home, store, store.files.db, "c1", "e1", targets);
  assert.equal(store.files.scanStates("c1", ["e1"]).get("e1")?.state, "pending");
  const firstRefs = store.files.entryRefs("c1", ["e1"]).get("e1") ?? [];
  assert.equal(firstRefs.length, 10);
  const firstRefId = firstRefs.find((r) => r.target === paths[0])?.fileId;
  assert.ok(firstRefId);

  // Overwrite an already-archived file before rescanning: existing ref must keep its original fileId.
  writeFileSync(paths[0]!, GIF_3x2);
  writeFileSync(paths[10]!, GIF_3x2);
  writeFileSync(paths[11]!, GIF_3x2);
  scanEntryFilesSync(home, store, store.files.db, "c1", "e1", targets, { rescan: true, existing: firstRefs });
  assert.equal(store.files.scanStates("c1", ["e1"]).get("e1")?.state, "done");
  assert.equal(store.files.scanStates("c1", ["e1"]).get("e1")?.scanner, FILE_SCANNER_VERSION);
  const afterRefs = store.files.entryRefs("c1", ["e1"]).get("e1") ?? [];
  assert.equal(afterRefs.length, 12);
  assert.equal(afterRefs.find((r) => r.target === paths[0])?.fileId, firstRefId);

  // Seed an older scanner row (scanner = 0) and confirm rescan upgrades it to FILE_SCANNER_VERSION.
  store.files.writeScan("c1", "e1", { state: "done", scanner: 0, now: 1000 });
  scanEntryFilesSync(home, store, store.files.db, "c1", "e1", targets, { rescan: true, existing: afterRefs });
  assert.equal(store.files.scanStates("c1", ["e1"]).get("e1")?.scanner, FILE_SCANNER_VERSION);
  store.close();
});

test("externalizeEntryImages moves base64 to CAS, omits invalid bytes, and atomic appendEntries registers ownership", () => {
  const dir = scratch("files-externalize");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  store.upsertConversation({ id: "c1", kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: "c1" });
  const entry = {
    id: "e1",
    type: "message",
    message: {
      role: "toolResult",
      toolCallId: "tc1",
      content: [
        { type: "image", mimeType: "image/png", data: TINY_PNG.toString("base64") },
        { type: "image", mimeType: "image/png", data: Buffer.from("not-an-image").toString("base64") },
      ],
    },
  };
  const ext = externalizeEntryImages(home, entry);
  assert.equal(ext.changed, true);
  assert.equal(ext.images.length, 1);
  const fileId = ext.images[0]!.file.id;
  assert.ok(storedBlobPath(home, fileId));
  store.appendEntries("c1", [ext.entry], new Map([["e1", ext.images]]));
  assert.deepEqual(store.files.owners(fileId), [TEST_USER]);
  const second = externalizeEntryImages(home, ext.entry);
  assert.equal(second.changed, false);
  store.close();
});

test("target resolution handles file://, ~/, $GOOKO_EVIDENCE_DIR, relative paths, %20, #L10, :42, parens, and literal # filenames", () => {
  const dir = scratch("files-targets");
  mkdirSync(join(dir, "sub"), { recursive: true });
  writeFileSync(join(dir, "my file(1).ts"), "export const x = 1;\n");
  writeFileSync(join(dir, "issue#42.md"), "# hello\n");
  writeFileSync(join(dir, "sub", "shot.png"), TINY_PNG);

  const ctx = { bases: [dir], evidenceDir: join(dir, "sub") };
  assert.equal(resolveTarget("my%20file(1).ts#L10", ctx)?.real.endsWith("my file(1).ts"), true);
  assert.equal(resolveTarget("my file(1).ts:42", ctx)?.line, 42);
  assert.equal(resolveTarget("issue#42.md", ctx)?.real.endsWith("issue#42.md"), true);
  assert.equal(resolveTarget("$GOOKO_EVIDENCE_DIR/shot.png", ctx)?.real.endsWith("shot.png"), true);
  assert.equal(resolveTarget(`file://${join(dir, "sub", "shot.png")}`, ctx)?.real.endsWith("shot.png"), true);
  assert.ok(targetCandidates("sub/shot.png", ctx).length >= 1);
  assert.equal(isLocalTarget("https://example.com/a.png"), false);
  assert.equal(isLocalTarget("README.md:10"), true);
});

test("GET /v1/fs?kind=dir lists folders safely, respects ownership, GET /v1/files/:id serves SVG with sandbox CSP, and inspectFilesStore counts blobs", async () => {
  const dir = scratch("files-http-dir");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  const bob = store.accounts.createMember("bob");
  const ownerDev = store.registerDevice("mac");
  const bobPair = store.redeemPairingCode(store.createPairingCode(bob.id), "bob-mac");
  assert.equal(bobPair.ok, true);
  const bobDev = bobPair;

  const ownerFolder = join(home.root, "users", TEST_USER, "docs");
  mkdirSync(ownerFolder, { recursive: true });
  writeFileSync(join(ownerFolder, "a.txt"), "hello");
  writeFileSync(join(ownerFolder, "vec.svg"), "<svg><script>alert(1)</script></svg>");
  symlinkSync("/etc/passwd", join(ownerFolder, "escape"));
  store.upsertConversation({ id: "c1", kind: "main", cwd: ownerFolder, title: "Gooko", userId: TEST_USER, ownerConversation: "c1" });

  const svgArchived = archiveHostFileSync(home, store.files.db, join(ownerFolder, "vec.svg"), "markdown_file");
  assert.ok(svgArchived.file);
  store.files.insertRef({
    fileId: svgArchived.file.id,
    conversationId: "c1",
    entryId: "e1",
    role: "markdown_file",
    name: "vec.svg",
    mediaType: "image/svg+xml",
    target: join(ownerFolder, "vec.svg"),
    sourcePath: join(ownerFolder, "vec.svg"),
  });

  const srv = createServer((req, res) => {
    handleFilesHttpRequest(
      {
        homeRoot: home.root,
        store,
        db: store.files.db,
      },
      req,
      res,
    );
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const { port } = srv.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  try {
    const dirRes = await fetch(`${base}/v1/fs?kind=dir&path=${encodeURIComponent(ownerFolder)}`, {
      headers: { authorization: `Bearer ${ownerDev.token}` },
    });
    assert.equal(dirRes.status, 200);
    const listing = (await dirRes.json()) as { entries: { name: string; mediaType: string }[] };
    assert.ok(listing.entries.some((e) => e.name === "a.txt" && e.mediaType === "text/plain"));
    assert.ok(!listing.entries.some((e) => e.name === "escape"));

    const bobDir = await fetch(`${base}/v1/fs?kind=dir&path=${encodeURIComponent(ownerFolder)}`, {
      headers: { authorization: `Bearer ${bobDev.token}` },
    });
    assert.equal(bobDir.status, 404);

    const bobSvg = await fetch(`${base}/v1/files/${svgArchived.file.id}`, {
      headers: { authorization: `Bearer ${bobDev.token}` },
    });
    assert.equal(bobSvg.status, 404);

    const ownerSvg = await fetch(`${base}/v1/files/${svgArchived.file.id}?disposition=inline`, {
      headers: { authorization: `Bearer ${ownerDev.token}` },
    });
    assert.equal(ownerSvg.status, 200);
    assert.match(ownerSvg.headers.get("content-security-policy") ?? "", /sandbox/);
    assert.equal(ownerSvg.headers.get("x-content-type-options"), "nosniff");

    const stats = await inspectFilesStore(home, store.files.db);
    assert.equal(stats.dbFiles, 1);
    assert.equal(stats.diskBlobs, 1);
    assert.equal(stats.orphanBlobs, 0);
  } finally {
    srv.close();
    store.close();
    assert.equal(existsSync(join(ownerFolder, "a.txt")), true);
  }
});

test("archiveHostFileSync defers >1 MiB files in live projection while full archive handles large images", () => {
  const dir = scratch("files-large-defer");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  try {
    const big = join(dir, "big.png");
    const payload = Buffer.concat([TINY_PNG, Buffer.alloc(1_200_000, 0x41)]);
    writeFileSync(big, payload);
    const deferred = archiveHostFileSync(home, store.files.db, big, "markdown_media", 1024 * 1024);
    assert.equal(deferred.deferred, true);
    assert.equal(deferred.file, undefined);
    const archived = archiveHostFileSync(home, store.files.db, big, "markdown_media");
    assert.ok(archived.file);
    assert.equal(archived.file.size, payload.length);
  } finally {
    store.close();
  }
});

test("review regressions: colon targets, CRLF/collapsed refs, fake .svg binary rejection, and read-only projection", () => {
  const dir = scratch("files-regressions");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  try {
    // Fake .svg carrying PDF magic bytes must be rejected for markdown_media.
    const fakeSvg = join(dir, "fake.svg");
    writeFileSync(fakeSvg, "%PDF-1.7\nfake");
    const res = archiveHostFileSync(home, store.files.db, fakeSvg, "markdown_media");
    assert.equal(res.file, undefined);
    assert.equal(res.rejected, true);

    // Colon line targets and CRLF collapsed reference definitions extract cleanly.
    const targets = extractEntryFileTargets(assistant("r", "See [code](src/app.ts:42) and ![pic][pic]\r\n\r\n[pic]: /tmp/pic.png\r\n"));
    assert.deepEqual(
      targets.map((t) => `${t.role}:${t.target}`),
      ["markdown_media:/tmp/pic.png", "markdown_file:src/app.ts:42"],
    );
  } finally {
    store.close();
  }
});

test("projected entries separate embeddedFileIds from linked files cleanly", () => {
  const dir = scratch("files-embedded-sep");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  const host = new ConversationHost(home, store, { model: "test/model" });
  try {
    host.create("c", "main", dir, "Gooko", TEST_USER);
    const img = join(dir, "a.png");
    const doc = join(dir, "b.pdf");
    writeFileSync(img, TINY_PNG);
    writeFileSync(doc, "%PDF-1.4\nbody");
    const entry = assistant("e1", `![a](${img})\n\n[b](${doc})`);
    store.appendEntries("c", [entry]);
    scanEntryFilesSync(home, store, store.files.db, "c", "e1", extractEntryFileTargets(entry));
    const hist = host.history("c", Number.MAX_SAFE_INTEGER);
    assert.equal(hist[0]?.kind, "assistant");
    assert.equal(hist[0].embeddedFileIds?.length, 1);
    assert.equal(Object.keys(hist[0].files ?? {}).length, 2);
  } finally {
    store.close();
  }
});
