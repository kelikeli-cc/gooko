// The ⌘K palette's pure pieces: an answer for other filters narrowed to the current ones while the next is on its way.
import assert from "node:assert/strict";
import test from "node:test";
import { narrowResponse } from "../apps/desktop/src/components/commandPaletteRows.ts";
import type { SearchResponse } from "../src/protocol.ts";

const hit = { kind: "session" as const, archived: false, updatedAt: 0 };
const entity = {
  title: "",
  conversationId: "c",
  conversationTitle: "",
  conversationKind: "session" as const,
  archived: false,
  seq: 1,
  entryId: "e",
  timestampMs: 0,
  count: 1,
};
const answer: SearchResponse = {
  query: "a",
  tookMs: 1,
  conversations: [
    { ...hit, id: "s1", title: "One", project: "p1" },
    { ...hit, id: "s2", title: "Two", project: "p2" },
  ],
  entities: [
    { ...entity, kind: "link", key: "l1", project: "p1" },
    { ...entity, kind: "pr", key: "pr2", project: "p2" },
  ],
  messages: [],
};

test("switching project or type shows the last answer cut down at once, never another project's results", () => {
  const p1 = narrowResponse(answer, "p1", "all");
  assert.deepEqual(
    p1.conversations.map((c) => c.id),
    ["s1"],
  );
  assert.deepEqual(
    p1.entities.map((e) => e.key),
    ["l1"],
  );
  const links = narrowResponse(answer, undefined, "links");
  assert.deepEqual(links.conversations, []);
  assert.deepEqual(
    links.entities.map((e) => e.key),
    ["l1"],
  );
});
