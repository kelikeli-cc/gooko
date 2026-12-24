import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { createDraftStore, DRAFT_TTL_MS, type StorageLike, withUnsent } from "../apps/desktop/src/drafts.ts";
import { unsentTextFallback } from "../apps/desktop/src/views/useUnsentFirstMessage.ts";
import type { DraftRecord, MessageQuote } from "../src/protocol.ts";
import { TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

const require = createRequire(import.meta.url);
const { applyDraftUpdate } = require("../apps/desktop/electron/draft-snapshot.ts");

function memoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

describe("Desktop composer draftStore", () => {
  it("persists per-conversation text drafts across switches and reload, ignoring whitespace-only input", () => {
    const storage = memoryStorage();
    const store = createDraftStore({ storage, debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false });

    store.setText("main", "记得明天看下 PR");
    store.setText("session-1", "修复输入框草稿");
    assert.equal(store.getText("main"), "记得明天看下 PR");
    assert.equal(store.getText("session-1"), "修复输入框草稿");
    assert.equal(store.hasDraft("main"), true);
    assert.equal(store.draftPreview("main"), "记得明天看下 PR");

    // Whitespace-only input clears the draft cleanly.
    store.setText("session-1", "   \n\t ");
    assert.equal(store.getText("session-1"), "");
    assert.equal(store.hasDraft("session-1"), false);

    // Reloading from storage restores the remaining draft.
    const reloaded = createDraftStore({ storage, debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false });
    assert.equal(reloaded.getText("main"), "记得明天看下 PR");
    assert.equal(reloaded.getText("session-1"), "");
  });

  it("clears submitted text only when unchanged and preserves concurrent new typing and attachments", () => {
    const storage = memoryStorage();
    const store = createDraftStore({ storage, debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false });

    store.setText("main", "first message");
    store.appendAttachment("main", { id: "a1", name: "shot.png", size: 120, isImage: true, status: "ready" });
    store.appendAttachment("main", { id: "a2", name: "extra.png", size: 200, isImage: true, status: "ready" });

    store.setText("main", "second message already typed");
    store.clearSubmitted("main", "first message", new Set(["a1"]));
    assert.equal(store.getText("main"), "second message already typed");
    assert.deepEqual(
      store.getAttachments("main").map((a) => a.id),
      ["a2"],
    );

    store.clearSubmitted("main", "second message already typed", new Set(["a2"]));
    assert.equal(store.getText("main"), "");
    assert.equal(store.getAttachments("main").length, 0);
    assert.equal(store.hasDraft("main"), false);
  });

  it("empties a composer opened while the message was on its way once it is sent", () => {
    const store = createDraftStore({ storage: memoryStorage(), debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false });
    store.setText("main", "on its way");
    // The conversation was left and opened again before the host took it: the new composer shows the text from the store.
    const shown: string[] = [];
    store.subscribeRemote("main", (text) => shown.push(text));
    store.clearSubmitted("main", "on its way", new Set());
    assert.deepEqual(shown, [""], "the sent text stays in the composer, one Enter from going twice");
  });

  it("puts back what a Stop returned behind what is there, on disk at once and shown by an open composer", () => {
    const storage = memoryStorage();
    const store = createDraftStore({ storage, debounceMs: 60_000, cloudDebounceMs: 0, attachWindowListeners: false });
    const ref = { id: "1".repeat(64), name: "shot.png", size: 12, mediaType: "image/png" };
    const shown: string[] = [];
    store.setText("main", "typed meanwhile");
    store.subscribeRemote("main", (text, putBack) => shown.push(`${putBack}: ${text}`));
    store.putBack("main", [
      { text: "first", files: [ref] },
      { text: "second", files: [ref], quote: { text: "that" } },
    ]);
    assert.deepEqual(shown, ["true: typed meanwhile\n\nfirst\n\nsecond"]);
    assert.deepEqual(
      store.getAttachments("main").map((item) => item.uploaded?.id),
      [ref.id],
    );
    assert.equal(store.getQuote("main")?.text, "that");
    // The host lets go of them now: an app that quits in this moment must still have them.
    const reopened = createDraftStore({ storage, attachWindowListeners: false });
    assert.equal(reopened.getText("main"), "typed meanwhile\n\nfirst\n\nsecond");
    assert.equal(reopened.getAttachments("main").length, 1);
  });

  it("keeps what came back behind a message on its way, and not that message once it is sent", () => {
    const store = createDraftStore({ storage: memoryStorage(), debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false });
    const shown: string[] = [];
    store.setText("main", "hello ");
    store.subscribeRemote("main", (text) => shown.push(text));
    store.putBack("main", [{ text: "queued" }]);
    store.clearSubmitted("main", "hello ", new Set());
    assert.equal(store.getText("main"), "queued");
    assert.equal(shown.at(-1), "queued", "the sent text stays in the composer, one Enter from going twice");

    // Not sent: it is there once, also when its words are part of what was typed since.
    assert.equal(withUnsent("hello ", "hello\n\nqueued"), "hello\n\nqueued");
    assert.equal(withUnsent("ok", "look at this"), "ok\n\nlook at this");
  });

  it("takes back only what the draft has room for: the host is told to let go of nothing else", () => {
    const store = createDraftStore({ storage: memoryStorage(), debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false });
    const long = "x".repeat(40 * 1024);
    store.setText("main", long);
    assert.deepEqual(store.putBack("main", [{ text: "short" }, { text: long }]), [{ text: "short" }]);
    assert.equal(store.getText("main"), `${long}\n\nshort`);
  });

  it("clears a sent message with its files in one cloud save", () => {
    const store = createDraftStore({ storage: memoryStorage(), debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false });
    const ref = { id: "1".repeat(64), name: "shot.png", size: 12, mediaType: "image/png" };
    const pushes: { text: string; files: number }[] = [];
    store.setCloudPusher(async (_key, text, _at, files) => {
      pushes.push({ text, files: files.length });
    });
    store.setText("main", "look");
    store.appendAttachment("main", { id: "a1", name: "shot.png", size: 12, isImage: true, status: "ready", uploaded: ref });
    pushes.length = 0;
    store.clearSubmitted("main", "look", new Set(["a1"]));
    // Not first the text gone and the picture still there (other devices would show it alone), then both gone.
    assert.deepEqual(pushes, [{ text: "", files: 0 }]);
  });

  it("restores text and file-only first messages as sendable attachments", () => {
    const storage = memoryStorage();
    const pushes: string[] = [];
    const store = createDraftStore({ storage, debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false });
    const ref = { id: "2".repeat(64), name: "first.txt", size: 12, mediaType: "text/plain" };
    store.setCloudPusher(async (key) => {
      pushes.push(key);
    });

    for (const text of ["first message", ""]) {
      const discard = store.restoreUnsent("session", text, [ref]);
      assert.ok(discard);
      store.applyRemoteSnapshot({});
      store.flush();
      assert.equal(store.getText("session"), text);
      assert.equal(store.hasDraft("session"), true);
      const [item] = store.getAttachments("session");
      assert.equal(item?.status, "ready");
      assert.deepEqual(item?.uploaded, ref);
      assert.equal(storage.data.size, 0);
      assert.deepEqual(pushes, []);
      discard();
      assert.equal(store.hasDraft("session"), false);
    }
  });

  it("restores a text-only first message alongside a draft file when revisiting the session", () => {
    const storage = memoryStorage();
    const options = { storage, debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false };
    const draft = createDraftStore(options);
    const file = { id: "3".repeat(64), name: "mine.txt", size: 3, mediaType: "text/plain" };
    const firstMessage = "Original first message";
    const visibleText = unsentTextFallback(draft.hasDraft("session"), firstMessage);
    assert.equal(visibleText, firstMessage);
    draft.appendAttachment("session", { id: "upload", name: file.name, size: file.size, isImage: false, status: "uploading" }, visibleText);
    draft.updateAttachment("session", "upload", { status: "ready", uploaded: file });

    const reopened = createDraftStore(options);
    assert.equal(reopened.hasDraft("session"), true);
    assert.equal(reopened.getText("session"), firstMessage);
    assert.equal(unsentTextFallback(reopened.hasDraft("session"), firstMessage), undefined);
    assert.deepEqual(
      reopened.getAttachments("session").map((item) => item.uploaded),
      [file],
    );
    assert.equal(unsentTextFallback(false, firstMessage, [file]), undefined);

    reopened.setText("session", "My replacement text");
    assert.equal(reopened.getText("session"), "My replacement text");
    assert.equal(unsentTextFallback(reopened.hasDraft("session"), firstMessage), undefined);
  });

  it("does not restore first-message text the user cleared from a synced draft with files", () => {
    let clock = 100;
    const options = { now: () => clock, debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false };
    const draft = createDraftStore(options);
    const snapshot: Record<string, DraftRecord> = {};
    draft.setCloudPusher(async (key, text, updatedAt, files) => {
      snapshot[key] = { text, updatedAt, files };
    });
    const file = { id: "4".repeat(64), name: "mine.txt", size: 3, mediaType: "text/plain" };
    const firstMessage = "Discarded first message";
    draft.appendAttachment("session", { id: "upload", name: file.name, size: file.size, isImage: false, status: "ready", uploaded: file }, firstMessage);
    assert.equal(draft.getText("session"), firstMessage);
    clock += 1;
    draft.setText("session", "");

    const reopened = createDraftStore(options);
    reopened.applyRemoteSnapshot(snapshot);
    assert.equal(reopened.hasDraft("session"), true);
    assert.equal(reopened.getText("session"), "");
    assert.equal(unsentTextFallback(reopened.hasDraft("session"), firstMessage), undefined);
    assert.deepEqual(
      reopened.getAttachments("session").map((item) => item.uploaded),
      [file],
    );
  });

  it("keeps existing and edited drafts instead of replacing them with first-message recovery", () => {
    const store = createDraftStore({ attachWindowListeners: false, now: () => 100 });
    const ref = { id: "5".repeat(64), name: "first.txt", size: 12, mediaType: "text/plain" };
    store.setText("text-draft", "already typed");
    store.appendAttachment("upload-draft", { id: "upload", name: "mine.txt", size: 3, isImage: false, status: "uploading" });
    assert.equal(store.restoreUnsent("text-draft", "old message", [ref]), undefined);
    assert.equal(store.getText("text-draft"), "already typed");
    assert.equal(store.restoreUnsent("upload-draft", "old message", [ref]), undefined);
    assert.equal(store.getAttachments("upload-draft")[0]?.id, "upload");

    const discardEdited = store.restoreUnsent("edited", "", [ref]);
    assert.ok(discardEdited);
    store.setText("edited", "new text");
    discardEdited();
    assert.equal(store.getText("edited"), "new text");
    assert.deepEqual(store.getAttachments("edited")[0]?.uploaded, ref);

    const discardSynced = store.restoreUnsent("synced", "old message", [ref]);
    assert.ok(discardSynced);
    store.applyRemoteSnapshot({ synced: { text: "remote draft", updatedAt: 50 } });
    discardSynced();
    assert.equal(store.getText("synced"), "remote draft");
    assert.equal(store.getAttachments("synced").length, 0);
  });

  it("expires drafts older than 14 days automatically", () => {
    let clock = 1_700_000_000_000;
    const storage = memoryStorage();
    const store = createDraftStore({ storage, debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false, now: () => clock });
    store.setText("main", "old draft");
    assert.equal(store.getText("main"), "old draft");

    clock += DRAFT_TTL_MS + 1000;
    assert.equal(store.getText("main"), "");
    assert.equal(store.hasDraft("main"), false);

    // Also pruned on hydrate.
    storage.setItem("gooko.composerDrafts.v2", JSON.stringify({ main: { text: "stale", updatedAt: clock - DRAFT_TTL_MS - 5000 } }));
    const reloaded = createDraftStore({ storage, debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false, now: () => clock });
    assert.equal(reloaded.getText("main"), "");
  });

  it("reconciles cloud snapshots with LWW, preserves offline dirty edits, and deletes remotely-cleared synced drafts", async () => {
    let clock = 1_700_000_000_000;
    const storage = memoryStorage();
    const pushed: { conversation: string; text: string; updatedAt: number }[] = [];
    const store = createDraftStore({ storage, debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false, now: () => clock });

    // Local draft typed while offline (dirtyCloud = true).
    store.setText("offline-conv", "typed on plane");
    // Previously synced local draft (dirtyCloud = false) that another device cleared while we were offline.
    store.applyRemoteDraft("cleared-elsewhere", "sent from iphone", clock - 1000);
    assert.equal(store.getText("cleared-elsewhere"), "sent from iphone");

    store.setCloudPusher(async (conversation, text, updatedAt) => {
      pushed.push({ conversation, text, updatedAt });
    });

    const remoteUpdates: string[] = [];
    store.subscribeRemote("main", (text) => remoteUpdates.push(text));

    store.applyRemoteSnapshot({
      main: { text: "from iphone", updatedAt: clock + 500 },
    });

    assert.equal(store.getText("main"), "from iphone");
    assert.deepEqual(remoteUpdates, ["from iphone"]);
    assert.equal(store.getText("cleared-elsewhere"), "");
    assert.equal(store.getText("offline-conv"), "typed on plane");
    assert.equal(
      pushed.some((p) => p.conversation === "offline-conv" && p.text === "typed on plane"),
      true,
    );

    // Older out-of-order remote update is ignored.
    clock += 1000;
    store.applyRemoteDraft("main", "stale packet", clock - 999);
    assert.equal(store.getText("main"), "from iphone");

    // Newer remote clear clears local immediately.
    store.applyRemoteDraft("main", "", clock + 2000);
    assert.equal(store.getText("main"), "");

    // Offline local clear preserves a dirty tombstone so reconnecting with an older server draft never resurrects it.
    clock += 3000;
    store.applyRemoteDraft("offline-del", "old server text", clock);
    assert.equal(store.getText("offline-del"), "old server text");
    store.setCloudPusher(async () => {
      throw new Error("offline");
    });
    clock += 500;
    store.setText("offline-del", "");
    assert.equal(store.getText("offline-del"), "");
    assert.equal(store.hasDraft("offline-del"), false);
    const reconnectedPushes: { conversation: string; text: string; updatedAt: number }[] = [];
    store.setCloudPusher(async (conversation, text, updatedAt) => {
      reconnectedPushes.push({ conversation, text, updatedAt });
    });
    store.applyRemoteSnapshot({ "offline-del": { text: "old server text", updatedAt: clock - 500 } });
    assert.equal(store.getText("offline-del"), "");
    assert.equal(
      reconnectedPushes.some((p) => p.conversation === "offline-del" && p.text === ""),
      true,
    );
  });
});

describe("Desktop draft files across devices", () => {
  const photo = { id: "6".repeat(64), name: "photo.png", mediaType: "image/png", size: 10 };

  it("hydrates file-only drafts from the Electron snapshot after reopening the window", () => {
    const now = 1_700_000_000_000;
    const update = { text: "", updatedAt: now, files: [photo] };
    const snapshot = applyDraftUpdate({}, "main", update);
    const reopened = createDraftStore({ storage: null, attachWindowListeners: false, now: () => now });
    reopened.applyRemoteSnapshot(snapshot);
    assert.deepEqual(
      reopened.getAttachments("main").map((item) => item.uploaded),
      [photo],
    );

    const withText = applyDraftUpdate(snapshot, "main", { ...update, text: "look at this", updatedAt: now + 1 });
    assert.deepEqual(withText.main, { ...update, text: "look at this", updatedAt: now + 1 });
    assert.equal(applyDraftUpdate(withText, "main", { text: "", updatedAt: now }), withText);
    assert.deepEqual(applyDraftUpdate(withText, "main", { text: "", updatedAt: now + 2, files: [] }), {});
  });

  it("expires uploaded attachments along with their draft without dropping a pending upload", () => {
    let clock = 1_700_000_000_000;
    const store = createDraftStore({ storage: null, attachWindowListeners: false, now: () => clock });
    for (const key of ["read-first", "snapshot-first", "still-uploading"]) store.applyRemoteDraft(key, "", clock, [photo]);
    assert.equal(store.getAttachments("read-first").length, 1);

    clock += DRAFT_TTL_MS + 1;
    assert.deepEqual(store.getAttachments("read-first"), []);
    assert.equal(store.hasDraft("read-first"), false);
    assert.equal(store.draftPreview("read-first"), undefined);

    store.appendAttachment("still-uploading", { id: "pending", name: "new.png", size: 10, isImage: true, status: "uploading" });
    store.applyRemoteSnapshot({});
    assert.deepEqual(store.getAttachments("snapshot-first"), []);
    assert.deepEqual(
      store.getAttachments("still-uploading").map((item) => item.id),
      ["pending"],
    );
  });

  it("clears an open composer's expired text with its attachments without clearing a replacement draft", async () => {
    let clock = 1_700_000_000_000;
    const store = createDraftStore({ storage: null, attachWindowListeners: false, now: () => clock });
    store.applyRemoteDraft("main", "old text", clock, [photo]);
    store.applyRemoteDraft("other", "old text", clock, [photo]);
    let visibleText = store.getText("main");
    const otherUpdates: string[] = [];
    store.subscribeRemote("main", (text) => {
      visibleText = text;
    });
    store.subscribeRemote("other", (text) => otherUpdates.push(text));

    clock += DRAFT_TTL_MS + 1;
    assert.deepEqual(store.getAttachments("other"), []);
    store.applyRemoteSnapshot({ other: { text: "replacement", updatedAt: clock } });
    await Promise.resolve();
    assert.equal(visibleText, "");
    assert.deepEqual(store.getAttachments("main"), []);
    assert.deepEqual(otherUpdates, ["replacement"]);
  });

  it("sends the uploaded files with the draft, keeps them across a reload, and takes another device's", async () => {
    const storage = memoryStorage();
    const pushed: { text: string; files: readonly unknown[] }[] = [];
    const store = createDraftStore({ storage, debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false, now: () => 1_700_000_000_000 + pushed.length });
    store.setCloudPusher(async (_c, text, _u, files) => {
      pushed.push({ text, files });
    });
    store.setText("main", "看这张");
    // Still uploading: nothing to send yet; once on the host, it goes with the draft.
    store.appendAttachment("main", { id: "a1", name: "photo.png", size: 10, isImage: true, status: "uploading" });
    assert.deepEqual(pushed.at(-1)?.files, []);
    store.updateAttachment("main", "a1", { status: "ready", uploaded: photo });
    assert.deepEqual(pushed.at(-1), { text: "看这张", files: [photo] });
    // A preview loaded later is not a change worth sending.
    const sent = pushed.length;
    store.updateAttachment("main", "a1", { previewUrl: "data:image/png;base64,AA" });
    assert.equal(pushed.length, sent);

    const reloaded = createDraftStore({ storage, debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false, now: () => 1_700_000_001_000 });
    assert.deepEqual(
      reloaded.getAttachments("main").map((a) => [a.status, a.uploaded?.id]),
      [["ready", photo.id]],
    );

    // Another device: a newer draft with the file shows it here, ready to send.
    const other = createDraftStore({ storage: memoryStorage(), debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false, now: () => 1_700_000_001_000 });
    other.applyRemoteDraft("main", "看这张", 1_700_000_000_500, [photo]);
    assert.equal(other.getText("main"), "看这张");
    assert.deepEqual(
      other.getAttachments("main").map((a) => a.uploaded?.id),
      [photo.id],
    );
    // Removed there: gone here too.
    other.applyRemoteDraft("main", "看这张", 1_700_000_000_600, []);
    assert.equal(other.getAttachments("main").length, 0);
    other.applyRemoteSnapshot({ s1: { text: "", updatedAt: 1_700_000_000_900, files: [photo] } });
    assert.equal(other.hasDraft("s1"), true);
  });
});

describe("Desktop drafts that reply to a quote", () => {
  const quote = { text: "It failed.", seq: 4 };
  const options = { debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false };

  it("keeps the quote through typing, a reload and the window's snapshot, and sends it with the draft", () => {
    const storage = memoryStorage();
    const store = createDraftStore({ ...options, storage });
    const pushed: (MessageQuote | undefined)[] = [];
    store.setCloudPusher(async (_key, _text, _at, _files, sent) => {
      pushed.push(sent);
    });
    store.setQuote("s1", quote);
    store.setText("s1", "why?");
    store.setText("s1", "");
    assert.deepEqual(pushed, [quote, quote, quote]);
    assert.deepEqual(createDraftStore({ ...options, storage }).getQuote("s1"), quote);

    const snapshot = applyDraftUpdate({}, "s1", { text: "", updatedAt: Date.now(), quote });
    const reopened = createDraftStore({ ...options, storage: null });
    reopened.applyRemoteSnapshot(snapshot);
    assert.deepEqual(reopened.getQuote("s1"), quote);

    store.setQuote("s1", undefined);
    assert.equal(store.hasDraft("s1"), false);
    assert.equal(pushed.at(-1), undefined);
  });

  it("takes the quote of the message sent, not one picked for the next meanwhile", () => {
    const store = createDraftStore({ ...options, storage: null });
    store.setText("s1", "why?");
    store.setQuote("s1", quote);
    store.clearSubmitted("s1", "why?", new Set(), quote);
    assert.equal(store.hasDraft("s1"), false);

    store.setText("s1", "why?");
    store.setQuote("s1", quote);
    const next = { text: "Then it passed.", seq: 9 };
    store.setQuote("s1", next);
    store.clearSubmitted("s1", "why?", new Set(), quote);
    assert.equal(store.getText("s1"), "");
    assert.deepEqual(store.getQuote("s1"), next);

    // Typed on while it was on its way: those words stay, what the sent message replied to does not.
    store.setText("s1", "and now");
    store.clearSubmitted("s1", "", new Set(), next);
    assert.equal(store.getText("s1"), "and now");
    assert.equal(store.getQuote("s1"), undefined);
  });

  it("follows another device's quote, and its removal", () => {
    const store = createDraftStore({ ...options, storage: null });
    const at = Date.now();
    store.applyRemoteDraft("s1", "", at, [], quote);
    assert.deepEqual(store.getQuote("s1"), quote);
    store.applyRemoteDraft("s1", "", at + 1, []);
    assert.equal(store.hasDraft("s1"), false);
  });
});

describe("Server Store cloud drafts", () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-drafts-store-"));
  const store = testStore(join(dir, "app.sqlite"));
  after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("enforces LWW timestamps, deletion tombstones, 14-day TTL pruning, and clears drafts on archive", () => {
    const now = 1_700_000_000_000;
    store.upsertConversation({
      userId: TEST_USER,
      ownerConversation: TEST_MAIN,
      id: "sess-1",
      kind: "session",
      cwd: "/tmp",
      title: "S1",
      origin: "owner",
      status: "ready",
    });

    assert.equal(store.setDraft("main", "hello", now).applied, true);
    assert.equal(store.setDraft("main", "older", now - 100).applied, false);
    assert.equal(store.listDrafts(now).main?.text, "hello");

    // Clearing writes a tombstone so an older offline flush cannot resurrect cleared text.
    assert.equal(store.setDraft("main", "", now + 200).applied, true);
    assert.equal(store.listDrafts(now + 200).main, undefined);
    assert.equal(store.setDraft("main", "stale offline edit", now + 100).applied, false);
    assert.equal(store.listDrafts(now + 200).main, undefined);
    assert.equal(store.setDraft("main", "fresh draft", now + 300).applied, true);
    assert.equal(store.listDrafts(now + 300).main?.text, "fresh draft");

    store.setDraft("sess-1", "session draft", now);
    store.setDraft("expired", "too old", now - 15 * 24 * 60 * 60 * 1000);
    const listed = store.listDrafts(now + 300);
    assert.equal(listed.main?.text, "fresh draft");
    assert.equal(listed["sess-1"]?.text, "session draft");
    assert.equal(listed.expired, undefined);

    assert.equal(store.archiveConversation("sess-1"), true);
    assert.equal(store.listDrafts(now + 300)["sess-1"], undefined);
  });

  it("lists one person's newest drafts even when someone else has many newer ones", () => {
    const now = 1_699_999_000_000;
    store.setDraft("hers", "her draft", now);
    for (let i = 0; i < 60; i += 1) store.setDraft(`his-${i}`, `his ${i}`, now + 1 + i);
    const hers = store.listDrafts(now + 100, (id) => id === "hers");
    assert.deepEqual(Object.keys(hers), ["hers"]);
    assert.equal(Object.keys(store.listDrafts(now + 100)).length, 50);
  });

  it("keeps what a draft replies to until it is saved without it", () => {
    const now = 1_700_000_200_000;
    const quote = { text: "It failed.", seq: 4 };
    assert.deepEqual(store.setDraft("quoted", "", now, undefined, quote), { applied: true, text: "", updatedAt: now, quote });
    assert.deepEqual(store.listDrafts(now).quoted, { text: "", updatedAt: now, quote });
    assert.deepEqual(store.setDraft("quoted", "stale", now - 1).quote, quote);
    store.setDraft("quoted", "", now + 1);
    assert.equal(store.listDrafts(now + 1).quoted, undefined);
  });

  it("keeps a draft's uploaded attachments with it, so it continues on another device whole", () => {
    const now = 1_700_000_100_000;
    const photo = { id: "a".repeat(64), name: "photo.png", mediaType: "image/png", size: 10, width: 10, height: 10 };
    store.files.upsertFile({ id: photo.id, sniffedType: photo.mediaType, size: photo.size, width: photo.width, height: photo.height });
    // Files alone are a draft too.
    assert.equal(store.setDraft("att", "", now, [photo]).applied, true);
    assert.deepEqual(store.listDrafts(now).att?.files, [photo]);
    // A call that omits files leaves them as they are.
    store.setDraft("att", "看这张", now + 10);
    assert.deepEqual(store.listDrafts(now + 10).att, { text: "看这张", updatedAt: now + 10, files: [photo] });
    // An empty list removes them; with no text either, the draft is gone.
    store.setDraft("att", "", now + 20, []);
    assert.equal(store.listDrafts(now + 20).att, undefined);
    // A stale write answers with what is stored.
    store.setDraft("att", "新的", now + 30, [photo]);
    assert.deepEqual(store.setDraft("att", "旧的", now + 25, []), { applied: false, text: "新的", updatedAt: now + 30, files: [photo] });
  });
});
