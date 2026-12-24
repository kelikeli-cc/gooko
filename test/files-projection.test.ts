import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { writeBlobBufferSync } from "../src/files/blobs.ts";
import { FileProjectionScanner, rewriteAssistantMarkdown } from "../src/files/projection.ts";
import { FileScanQueue } from "../src/files/scan-queue.ts";
import { formatCommandKeyMarker } from "../src/gooko/input-format.ts";
import { autoRecall } from "../src/memory/recall.ts";
import { runResultCard } from "../src/sessions/result-cards.ts";
import { parseGookoUri } from "../src/shared/gooko-uri.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("FileScanQueue cleans up #inFlight so pending entries rescan when target appears, bumping mediaRev and search entities", async (t) => {
  const dir = scratch("files-scan-rescan-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  t.after(() => store.close());

  const workDir = join(dir, "work");
  mkdirSync(workDir, { recursive: true });
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: workDir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });

  const lateImg = join(workDir, "late-chart.png");
  const entry = {
    id: "e-late",
    type: "message",
    timestamp: new Date().toISOString(),
    message: { role: "assistant", content: [{ type: "text", text: `Chart: ![chart](${lateImg})` }] },
  };
  store.appendEntries(TEST_MAIN, [entry]);

  const updates: { convId: string; entryId: string; mediaRev: number }[] = [];
  const queue = new FileScanQueue({
    home,
    store,
    db: store.files.db,
    onEntryUpdated: (convId, entryId, mediaRev) => updates.push({ convId, entryId, mediaRev }),
    onFilesArchived: (convId, entryId) => store.indexEntryFiles(convId, entryId),
  });

  // First prescan while file does not exist -> marks pending and must remove from #inFlight cleanly.
  await queue.prescanEntry(TEST_MAIN, "e-late", entry, 1500);
  assert.equal(queue.isInFlight(TEST_MAIN, "e-late"), false);
  assert.equal(updates.length, 0);

  // Now the file appears on disk; rescanning pending must archive it, bump media_rev, emit entry_updated, and index in search.
  writeFileSync(lateImg, TINY_PNG);
  queue.enqueuePending(TEST_MAIN);
  for (let i = 0; i < 40 && updates.length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 25));
  }
  await queue.close();

  assert.equal(updates.length, 1);
  assert.equal(updates[0]!.entryId, "e-late");
  assert.equal(updates[0]!.mediaRev, 1);
  const searchRes = store.search({ query: "late-chart.png", userId: TEST_USER, kinds: ["file"] });
  assert.equal(searchRes.entities.length, 1);
  assert.equal(searchRes.entities[0]!.title, "late-chart.png");
});

test("a gooko://fs link drops an injected fragment and rewriteAssistantMarkdown guards dir/role mismatches", (t) => {
  const dir = scratch("files-fs-uri-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  t.after(() => store.close());

  const link = { kind: "fs", fsKind: "file", path: "/tmp/a.ts" };
  assert.deepEqual(parseGookoUri("gooko://fs?kind=file&path=%2Ftmp%2Fa.ts#L10-L20"), { ...link, fragment: "#L10-L20", line: 10, lineEnd: 20 });
  assert.deepEqual(parseGookoUri('gooko://fs?kind=file&path=%2Ftmp%2Fa.ts#" onclick="alert(1)'), link);

  const workDir = join(dir, "work");
  mkdirSync(join(workDir, "sub"), { recursive: true });
  const mdPath = join(workDir, "notes.md");
  writeFileSync(mdPath, "# Hello\n");
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: workDir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });

  // Scanning both an image pointing at a directory and a link pointing at a markdown file must never embed non-media into embeddedFileIds.
  const entry = {
    id: "e-mix",
    type: "message",
    timestamp: new Date().toISOString(),
    message: { role: "assistant", content: [{ type: "text", text: `![dir](${join(workDir, "sub")}) ![doc](${mdPath}) [doc](${mdPath})` }] },
  };
  const added = store.appendEntries(TEST_MAIN, [entry]);
  const scanner = new FileProjectionScanner(home, store, store.files.db);
  const refs = scanner.resolve(TEST_MAIN, added).get("e-mix");
  const rewritten = rewriteAssistantMarkdown(
    home,
    store,
    store.files.db,
    TEST_MAIN,
    `![dir](${join(workDir, "sub")}) ![doc](${mdPath}) [doc](${mdPath})`,
    refs,
  );
  assert.deepEqual(rewritten.embeddedFileIds, []);
  assert.match(rewritten.text, /\[doc\]\(gooko:\/\/files\/[0-9a-f]{64}\)/);
});

test("runResultCard truncates safely at MAX_REPLY and surfaces cut-off screenshots in galleryIds", (t) => {
  const dir = scratch("files-card-cut-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = testStore(join(dir, "app.sqlite"));
  t.after(() => store.close());

  store.upsertConversation({ id: "s1", kind: "session", cwd: dir, title: "Long", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const fid = "a".repeat(64);
  store.files.upsertFile({ id: fid, sniffedType: "image/png", size: 10, width: 100, height: 100 });
  const toolEntry = {
    id: "t1",
    type: "message",
    timestamp: new Date().toISOString(),
    message: { role: "toolResult", toolCallId: "c1", toolName: "shot", content: [{ type: "image", fileId: fid, mimeType: "image/png" }] },
  };
  const longText = `${"x".repeat(8050)} ![late](/tmp/late.png)`;
  const assistantEntry = {
    id: "a1",
    type: "message",
    timestamp: new Date().toISOString(),
    message: { role: "assistant", content: [{ type: "text", text: longText }], stopReason: "stop" },
  };
  store.appendEntries("s1", [toolEntry, assistantEntry]);
  store.files.insertRef({
    fileId: fid,
    conversationId: "s1",
    entryId: "t1",
    role: "tool_inline",
    name: "late.png",
    mediaType: "image/png",
    target: "inline:0",
  });
  store.files.insertRef({
    fileId: fid,
    conversationId: "s1",
    entryId: "a1",
    role: "markdown_media",
    name: "late.png",
    mediaType: "image/png",
    target: "/tmp/late.png",
    sourcePath: "/tmp/late.png",
  });

  const card = runResultCard(store, { kind: "session", conversationId: "s1", title: "Long", state: "done", fromSeq: 0, toSeq: 10 }, 1000);
  assert.ok(card);
  assert.equal(card.cut, true);
  assert.equal(card.embeddedFileIds, undefined, "cut-off embedded image is pruned from embeddedFileIds");
  assert.deepEqual(card.galleryIds, [fid], "cut-off image still surfaces in galleryIds");
});

test("setCommandState, dismissInterrupted, and lazy draft LWW clean up __cmd refs and converge cleanly", (t) => {
  const dir = scratch("files-cmd-cleanup-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  t.after(() => store.close());

  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const blob = writeBlobBufferSync(home, TINY_PNG);
  const fileObj = { id: blob.id, name: "a.png", mediaType: "image/png", size: blob.size };
  store.files.upsertFile({ id: blob.id, sniffedType: "image/png", size: blob.size });

  store.recordCommand("k-fail", TEST_MAIN, { type: "prompt", message: "hi", files: [fileObj] }, { origin: "owner", intent: "chat", files: [fileObj] });
  assert.deepEqual(store.files.owners(blob.id), [TEST_USER]);
  store.setCommandState("k-fail", "failed", "boom");
  assert.deepEqual(store.files.owners(blob.id), [], "failed command releases __cmd:<key> ref");

  store.recordCommand("k-int", TEST_MAIN, { type: "prompt", message: "hi", files: [fileObj] }, { origin: "owner", intent: "chat", files: [fileObj] });
  store.setCommandState("k-int", "interrupted");
  assert.deepEqual(store.files.owners(blob.id), [TEST_USER]);
  store.dismissInterrupted(TEST_MAIN, ["k-other"]);
  assert.deepEqual(store.files.owners(blob.id), [TEST_USER]);
  store.dismissInterrupted(TEST_MAIN, ["k-int"]);
  assert.deepEqual(store.files.owners(blob.id), [], "dismissInterrupted releases __cmd:<key> ref");

  // Lazy draft resolver: stale LWW write returns applied=false without invoking resolver (which would throw on GC'd fileId).
  store.setDraft(TEST_MAIN, "newer draft", 2000, []);
  const stale = store.setDraft(TEST_MAIN, "older offline draft", 1000, () => {
    throw new Error("should not resolve files on stale LWW draft");
  });
  assert.equal(stale.applied, false);
  assert.equal(stale.text, "newer draft");

  // autoRecall scopes commandKey lookup to row.id (never resolves another conversation's command key).
  store.upsertConversation({ id: "other", kind: "main", cwd: dir, title: "Other", userId: TEST_USER, ownerConversation: "other" });
  store.recordCommand("k-other", "other", { type: "prompt", message: "secret phrase from other conv" }, { origin: "owner", intent: "peer" });
  const recalled = autoRecall(home, store, store.conversation(TEST_MAIN)!, { text: formatCommandKeyMarker("k-other", "ok") });
  assert.deepEqual(recalled.keys, []);
});
