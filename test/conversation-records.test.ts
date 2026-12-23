import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { conversationRecords } from "../src/conversation-records.ts";
import { insertFileRef, upsertFile } from "../src/files/store.ts";
import type { FileRole } from "../src/files/types.ts";
import type { ConversationRecordsResponse, RecordKind } from "../src/protocol.ts";
import type { Store } from "../src/store.ts";
import { scratch, TEST_MAIN, TEST_USER, testStore, zhError } from "./helpers.ts";

const at = (minute: number) => Date.UTC(2026, 10, 1, 8, minute);
const stamp = (minute: number) => new Date(at(minute)).toISOString();
const say = (id: string, minute: number, role: "user" | "assistant", text: string, tools: readonly { name: string; arguments: object }[] = []) => ({
  id,
  type: "message",
  timestamp: stamp(minute),
  message: { role, content: [{ type: "text", text }, ...tools.map((tool) => ({ type: "toolCall", id: `${id}-call`, ...tool }))] },
});

function newStore(): { store: Store; file: (entryId: string, hex: string, name: string, mediaType: string, role: FileRole) => void } {
  const path = `${scratch("records-")}/app.sqlite`;
  const store = testStore(path);
  for (const id of [TEST_MAIN, "s-1"]) {
    store.upsertConversation({
      userId: TEST_USER,
      ownerConversation: TEST_MAIN,
      id,
      kind: id === TEST_MAIN ? "main" : "session",
      cwd: "/tmp/x",
      title: id === TEST_MAIN ? "Gooko" : "Task",
    });
  }
  const db = new DatabaseSync(path);
  return {
    store,
    file: (entryId, hex, name, mediaType, role) => {
      const fileId = hex.repeat(64);
      upsertFile(db, { id: fileId, sniffedType: mediaType, size: 10 });
      insertFileRef(db, { fileId, conversationId: TEST_MAIN, entryId, role, name, mediaType });
    },
  };
}

const list = (store: Store, kind: RecordKind, more: object = {}) => conversationRecords(store.searchIndex, { conversationId: TEST_MAIN, kind, ...more });
const seqs = (page: ConversationRecordsResponse) => page.records.map((r) => r.seq);

test("messages without a search are each question and where its answer ended, not the words between steps", () => {
  const { store } = newStore();
  const context = { id: "a5", type: "custom_message", customType: "gooko-client-context", display: true, timestamp: stamp(5), content: "device" };
  store.appendEntries(TEST_MAIN, [
    say("a1", 1, "user", "check the build"),
    say("a2", 2, "assistant", "looking at the log", [{ name: "bash", arguments: { command: "cat build.log" } }]),
    say("a3", 3, "assistant", "the build is green"),
    say("a4", 4, "user", "thanks"),
    context,
  ]);
  assert.deepEqual(seqs(list(store, "message")), [4, 3, 1]);
  // Searched for, the words between steps and the commands are found too.
  assert.deepEqual(seqs(list(store, "message", { query: "log" })), [2]);
  assert.deepEqual(seqs(list(store, "message", { query: "device" })), []);
});

test("a search stays in its conversation and pages through every match once", () => {
  const { store } = newStore();
  store.appendEntries("s-1", [say("x1", 1, "user", "火星计划 elsewhere")]);
  store.appendEntries(
    TEST_MAIN,
    Array.from({ length: 25 }, (_, i) => say(`b${i}`, i, i % 2 ? "assistant" : "user", i % 2 ? `普通消息 ${i}` : `火星计划 ${i}`)),
  );
  const found: number[] = [];
  let cursor: string | undefined;
  do {
    const page = list(store, "message", { query: "火星计划", limit: 5, cursor });
    assert.ok(page.records.every((r) => r.kind === "message" && r.highlights.length > 0));
    found.push(...seqs(page));
    cursor = page.cursor;
  } while (cursor);
  assert.deepEqual(
    found,
    Array.from({ length: 13 }, (_, i) => 25 - i * 2),
  );
  // Nothing but an emoji: not in the word index, still found.
  store.appendEntries(TEST_MAIN, [say("b99", 40, "user", "done 🎉")]);
  assert.deepEqual(seqs(list(store, "message", { query: "🎉" })), [26]);
});

test("a day narrows every kind, and what came up again later is still found on its day", () => {
  const { store, file } = newStore();
  store.appendEntries(TEST_MAIN, [
    say("c1", 1, "user", "see https://example.com/spec"),
    say("c2", 2, "assistant", "read it"),
    say("c3", 30, "user", "again https://example.com/spec"),
  ]);
  file("c1", "a", "plan.pdf", "application/pdf", "upload");
  file("c3", "a", "plan.pdf", "application/pdf", "upload");
  const early = { sinceMs: at(0), untilMs: at(10) };
  assert.deepEqual(seqs(list(store, "message", early)), [2, 1]);
  assert.deepEqual(seqs(list(store, "link")), [3]);
  assert.deepEqual(seqs(list(store, "link", early)), [1]);
  assert.deepEqual(seqs(list(store, "file")), [3]);
  assert.deepEqual(seqs(list(store, "file", early)), [1]);
});

test("media and files are what was sent or shown, not what a tool read", () => {
  const { store, file } = newStore();
  store.appendEntries(TEST_MAIN, [say("d1", 1, "user", "here"), say("d2", 2, "assistant", "made these")]);
  file("d1", "a", "photo.png", "image/png", "upload");
  file("d1", "b", "notes.txt", "text/plain", "upload");
  file("d2", "c", "clip.mp4", "video/mp4", "markdown_media");
  file("d2", "d", "logo.svg", "image/svg+xml", "markdown_file");
  file("d2", "e", "screen.png", "image/png", "tool_inline");
  file("__draft__", "f", "unsent.png", "image/png", "upload");
  const names = (page: ConversationRecordsResponse) => page.records.map((r) => (r.kind === "media" || r.kind === "file" ? r.file.name : r.kind));
  assert.deepEqual(names(list(store, "media")), ["clip.mp4", "photo.png"]);
  assert.deepEqual(names(list(store, "file")), ["logo.svg", "notes.txt"]);
  assert.deepEqual(names(list(store, "file", { query: "NOTES" })), ["notes.txt"]);
  // Two in one message, one to a page: the second is not skipped.
  const first = list(store, "media", { limit: 1 });
  assert.deepEqual(names(list(store, "media", { limit: 1, cursor: first.cursor })), ["photo.png"]);
});

test("links are the ones written in a message, not the ones a tool call opened", () => {
  const { store } = newStore();
  store.appendEntries(TEST_MAIN, [
    say("f1", 1, "assistant", "See [the guide](https://docs.example.com/guide) and ENG-12", [
      { name: "web_fetch", arguments: { url: "https://internal.example.com/raw" } },
      { name: "web_fetch", arguments: { url: "https://docs.example.com/guide" } },
    ]),
  ]);
  const { records } = list(store, "link");
  assert.deepEqual(
    records.map((r) => r.kind === "link" && [r.title, r.host, r.url]),
    [["the guide", "docs.example.com", "https://docs.example.com/guide"]],
  );
  // The search across conversations still finds what only a tool opened.
  assert.equal(store.search({ query: "internal.example.com", kinds: ["link"] }).entities.length, 1);
});

test("a cursor that no page answered with is refused", () => {
  const { store } = newStore();
  assert.throws(() => list(store, "message", { cursor: "1; DROP" }), zhError(/无效的分页游标/));
});
