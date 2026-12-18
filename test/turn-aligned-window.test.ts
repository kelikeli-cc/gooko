// What the host sends of a conversation never starts inside a turn (src/shared/turn-start.ts): a coding turn is often
// longer than a page, and a window cut into it showed the steps without the message that asked for them. The desktop's
// render window follows the same rule (renderWindow.ts).
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { WINDOW_OPEN_OVER } from "../apps/desktop/src/views/conversation/renderWindow.ts";
import { ConversationHost } from "../src/conversations.ts";
import { gookoHome } from "../src/home.ts";
import type { ProjectedEntry, ServerMessage } from "../src/protocol.ts";
import { opensTurn, TURN_REACH_MAX } from "../src/shared/turn-start.ts";
import { scratch, TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

type Raw = { id: string };
let n = 0;
const user = (text: string, key?: string): Raw =>
  ({ id: `u${++n}`, type: "message", message: { role: "user", content: [{ type: "text", text: key ? `<!--gooko:cmd ${key}-->\n${text}` : text }] } }) as Raw;
const step = (): Raw => ({ id: `a${++n}`, type: "message", message: { role: "assistant", content: [{ type: "text", text: "step" }] } }) as Raw;
const steps = (count: number): Raw[] => Array.from({ length: count }, step);

function setup(name: string) {
  const dir = scratch(name);
  const store = testStore(`${dir}/app.sqlite`);
  after(() => store.close());
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "c1", kind: "session", cwd: dir, title: "S" });
  const host = new ConversationHost(gookoHome({ GOOKO_HOME: dir }), store, { model: "test/mock" });
  const snapshotEntries = (): readonly ProjectedEntry[] => (host.snapshot("c1") as Extract<ServerMessage, { t: "snapshot" }>).entries;
  return { store, host, snapshotEntries };
}

const seqs = (entries: readonly ProjectedEntry[]) => [entries[0]?.seq, entries.at(-1)?.seq, entries.length];

test("a snapshot of a turn longer than a page starts at the message that began it, in one run of seq", () => {
  const { store, snapshotEntries } = setup("aligned-snapshot");
  // As a session an assistant opened: a turn or two, then the task and 76 steps of work on it.
  store.appendEntries("c1", [user("hi"), step(), user("align the KYT screen"), ...steps(77)]);
  const entries = snapshotEntries();
  assert.deepEqual(seqs(entries), [3, 80, 78]);
  assert.equal(entries[0]?.kind, "user");
  // A short conversation, or one whose last page starts at a turn, is sent as before.
  store.appendEntries("c1", [user("next"), ...steps(49)]);
  assert.deepEqual(seqs(snapshotEntries()), [81, 130, 50]);
});

test("a window does not start at a reply to questions, and does start at a trigger that woke the agent", () => {
  const { store, snapshotEntries } = setup("aligned-kinds");
  store.recordCommand("k-ans", "c1", { type: "answer", request: "q1", answers: [] }, { origin: "owner", intent: "answer" });
  store.recordCommand("k-job", "c1", { type: "prompt", message: "job done" }, { origin: "system", intent: "job" });
  // The owner's task, the agent asks, the owner answers, the turn goes on past a page.
  store.appendEntries("c1", [user("task"), ...steps(9), user("yes", "k-ans"), ...steps(60)]);
  assert.deepEqual(seqs(snapshotEntries()), [1, 71, 71]);
  // A background job wakes it: its turn begins at the job's trigger.
  store.appendEntries("c1", [user("job done", "k-job"), ...steps(60)]);
  const entries = snapshotEntries();
  assert.deepEqual(seqs(entries), [72, 132, 61]);
  assert.equal(entries[0]?.kind, "trigger");
});

test("a window starts at a job or a PR follow-up that woke the agent, stored as a shown custom message", () => {
  const { store, snapshotEntries } = setup("aligned-custom");
  const wake = (customType: string, display: boolean): Raw =>
    ({ id: `w${++n}`, type: "custom_message", customType, display, content: [{ type: "text", text: "done" }], details: {} }) as Raw;
  store.appendEntries("c1", [user("task"), ...steps(9), wake("gooko-job", true), ...steps(60)]);
  const entries = snapshotEntries();
  assert.deepEqual([seqs(entries), entries[0]?.kind], [[11, 71, 61], "trigger"]);
  // One kept from the model and the apps (`display: false`) begins nothing: the window reaches past it.
  store.appendEntries("c1", [wake("gooko-pr-follow", true), ...steps(9), wake("gooko-job", false), ...steps(60)]);
  assert.deepEqual(seqs(snapshotEntries()), [72, 142, 71]);
});

test("a turn longer than the reach is cut where the page is, and its start comes with the page that can reach it", () => {
  const { store, host, snapshotEntries } = setup("aligned-long");
  store.appendEntries("c1", [user("task"), ...steps(600)]);
  assert.deepEqual(seqs(snapshotEntries()), [552, 601, 50]);
  assert.deepEqual(seqs(host.history("c1", 552, 64)), [488, 551, 64]);
  // A page reaches back at most TURN_REACH_MAX entries from its newest one.
  assert.deepEqual(seqs(host.history("c1", TURN_REACH_MAX + 2, 64)), [TURN_REACH_MAX - 62, TURN_REACH_MAX + 1, 64]);
  assert.deepEqual(seqs(host.history("c1", TURN_REACH_MAX + 1, 64)), [1, TURN_REACH_MAX, TURN_REACH_MAX]);
});

test("a history page that cuts into a turn reaches back to where it began", () => {
  const { store, host } = setup("aligned-history");
  store.appendEntries("c1", [user("one"), ...steps(9), user("two"), ...steps(99), user("three"), ...steps(9)]);
  // The page of 64 above seq 111 would start at seq 47, inside the turn that began at seq 11.
  const page = host.history("c1", 111, 64);
  assert.deepEqual(seqs(page), [11, 110, 100]);
  assert.equal(page[0]?.kind, "user");
});

test("the host and the desktop agree on where a turn begins, and the host never sends more than the desktop opens whole", () => {
  assert.ok(TURN_REACH_MAX <= WINDOW_OPEN_OVER, "a window the host aligned would be cut again by the render window");
  assert.equal(opensTurn({ kind: "user" }), true);
  assert.equal(opensTurn({ kind: "trigger" }), true);
  assert.equal(opensTurn({ kind: "user", answers: [{ answer: "yes" }] }), false);
  for (const kind of ["assistant", "tool_result", "hidden", "notice", "compaction"]) assert.equal(opensTurn({ kind }), false, kind);
});
