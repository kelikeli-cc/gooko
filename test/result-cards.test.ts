// The cards a person reads where its assistant was told how a run ended: the run's reply and screenshots, taken from
// the run itself, beside the notes the model reads.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { takeNotes } from "../src/sessions/news.ts";
import { runResultCard, settledReport } from "../src/sessions/result-cards.ts";
import type { Store } from "../src/store.ts";
import { scratch, TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

let n = 0;
const at = (ms: number) => new Date(ms).toISOString();
const user = (text: string, ms = Date.now()) => ({
  id: `u${++n}`,
  type: "message",
  timestamp: at(ms),
  message: { role: "user", content: [{ type: "text", text }] },
});
const reply = (text: string) => ({
  id: `a${++n}`,
  type: "message",
  timestamp: at(Date.now()),
  message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" },
});
const shot = (fileId: string) => ({
  id: `t${++n}`,
  type: "message",
  timestamp: at(Date.now()),
  message: {
    role: "toolResult",
    toolCallId: `c${n}`,
    toolName: "screenshot",
    content: [{ type: "image", fileId, mimeType: "image/png", width: 800, height: 600 }],
  },
});

function setUp(store: Store) {
  store.upsertConversation({
    id: TEST_MAIN,
    kind: "main",
    cwd: "/tmp",
    title: "Gooko",
    userId: TEST_USER,
    ownerConversation: TEST_MAIN,
    origin: "owner",
    followUp: false,
  });
  store.upsertConversation({
    id: "s1",
    kind: "session",
    cwd: "/tmp",
    title: "Fix the header",
    userId: TEST_USER,
    ownerConversation: TEST_MAIN,
    origin: "gooko",
    followUp: true,
  });
}

test("a run's card: its last reply without hidden markers, the pictures it shows, and the screenshots it does not", (t) => {
  const root = scratch("result-cards");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = testStore(join(root, "app.sqlite"));
  setUp(store);
  store.appendEntries("s1", [reply("An older run's answer.")]);
  const fromSeq = store.lastSeq("s1");
  const idOld = "1".repeat(64);
  const idAfter = "2".repeat(64);
  const idNew = "3".repeat(64);
  for (const id of [idOld, idAfter, idNew]) {
    store.files.upsertFile({ id, sniffedType: "image/png", size: 100, width: 800, height: 600 });
  }
  const sOld = shot(idOld);
  const sAfter = shot(idAfter);
  const sNew = shot(idNew);
  const answer = reply("Fixed it. ![after](/tmp/after.png)\n<!--gooko:todo 看看截图-->");
  store.appendEntries("s1", [user("Fix the header"), sOld, sAfter, sNew, answer]);
  store.files.insertRef({
    fileId: idOld,
    conversationId: "s1",
    entryId: sOld.id,
    role: "tool_inline",
    name: "old.png",
    mediaType: "image/png",
    target: "inline:0",
  });
  store.files.insertRef({
    fileId: idAfter,
    conversationId: "s1",
    entryId: sAfter.id,
    role: "tool_inline",
    name: "after.png",
    mediaType: "image/png",
    target: "inline:0",
  });
  store.files.insertRef({
    fileId: idNew,
    conversationId: "s1",
    entryId: sNew.id,
    role: "tool_inline",
    name: "new.png",
    mediaType: "image/png",
    target: "inline:0",
  });
  store.files.insertRef({
    fileId: idAfter,
    conversationId: "s1",
    entryId: answer.id,
    role: "markdown_media",
    name: "after.png",
    mediaType: "image/png",
    target: "/tmp/after.png",
    sourcePath: "/tmp/after.png",
  });

  const report = settledReport(store, store.conversation("s1")!, { fromSeq, aborted: false }, false, "session");
  assert.equal(report.state, "done");
  assert.deepEqual(report.details, { kind: "session", conversationId: "s1", title: "Fix the header", state: "done", fromSeq, toSeq: store.lastSeq("s1") });
  assert.match(report.reply, /Fixed it/);

  const card = runResultCard(store, report.details, 1000);
  assert.equal(card?.reply, `Fixed it. ![after](gooko://files/${idAfter})`);
  assert.deepEqual(card?.embeddedFileIds, [idAfter]);
  assert.deepEqual(card?.galleryIds, [idOld, idNew], "the screenshot the reply shows is not shown twice");
  assert.ok(card?.files?.[idAfter] && card?.files?.[idOld] && card?.files?.[idNew]);
  assert.equal(runResultCard(store, { ...report.details, fromSeq: store.lastSeq("s1") }, 1000), undefined, "nothing left of the run: no card");

  // A run that ends on an error without words: no card (the note says why), and never an earlier, in-between reply.
  const before = store.lastSeq("s1");
  const failure = {
    id: `e${++n}`,
    type: "message",
    timestamp: at(Date.now()),
    message: { role: "assistant", content: [], stopReason: "error", errorMessage: "overloaded" },
  };
  store.appendEntries("s1", [reply("Let me look at the file first."), failure]);
  const failed = settledReport(store, store.conversation("s1")!, { fromSeq: before, aborted: false }, false, "session");
  assert.equal(failed.state, "error");
  assert.equal(runResultCard(store, failed.details, 2000), undefined);
  store.close();
});

test("handed-over notes carry a card per run; other notes stay lines, and one the person overtook has no card", (t) => {
  const root = scratch("result-cards-take");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = testStore(join(root, "app.sqlite"));
  setUp(store);
  const fromSeq = store.lastSeq("s1");
  store.appendEntries("s1", [user("Fix the header", Date.now() - 60_000), reply("Done, the header is fixed.")]);
  const { details } = settledReport(store, store.conversation("s1")!, { fromSeq, aborted: false }, false, "session");
  store.addNote(TEST_MAIN, 'Session "Fix the header" (s1) stopped. Last reply:\nDone, the header is fixed.', "s1", "action", details);
  store.addNote(TEST_MAIN, "Nothing new", "daily", "info", { kind: "routine", routine: "Daily" });

  const main = store.conversation(TEST_MAIN)!;
  const handed = takeNotes(store, () => false, main, true);
  assert.match(handed.text, /Last reply:\nDone, the header is fixed\./, "the model still reads the outcome");
  assert.equal(handed.ids.length, 2);
  assert.equal(handed.cards?.length, 1);
  assert.equal(handed.cards?.[0]?.reply, "Done, the header is fixed.");
  assert.equal(handed.rest?.count, 1);
  assert.match(handed.rest?.text ?? "", /\[Routine: Daily\] Nothing new/);
  assert.deepEqual(handed.rest?.finding, { title: "Daily", text: "Nothing new" });
  store.markNotesDelivered(handed.ids);

  // The person talked to the session after it reported: the old report is no one's to read.
  store.addNote(TEST_MAIN, 'Session "Fix the header" (s1) stopped. Last reply:\nDone.', "s1", "info", details);
  store.appendEntries("s1", [user("Make it blue too", Date.now() + 1000)]);
  const later = takeNotes(store, () => false, main, false);
  assert.match(later.text, /out of date/);
  assert.equal(later.cards, undefined);
  store.close();
});
