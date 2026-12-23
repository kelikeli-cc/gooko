// How a run's card is shown (src/run-card-view.ts): open or closed, and what a closed one says.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { FileObject, RunResultCard } from "../src/protocol.ts";
import { runCardView } from "../src/run-card-view.ts";

const id = (letter: string) => letter.repeat(64);
const file = (letter: string, name: string, mediaType: string): Record<string, FileObject> => ({ [id(letter)]: { id: id(letter), name, mediaType, size: 1 } });
const card = (over: Partial<RunResultCard> = {}): RunResultCard => ({
  kind: "session",
  conversationId: "s-1",
  title: "Fix login",
  state: "done",
  at: 1,
  reply: "All green.",
  ...over,
});
const opens = (over: Partial<RunResultCard>) => runCardView(card(over)).expanded === true;

test("a card stands open when it asks something or has a picture or a video to show", () => {
  assert.equal(opens({}), false);
  assert.equal(opens({ state: "error" }), false);
  assert.equal(opens({ state: "asking" }), true);
  assert.equal(opens({ questions: ["Merge it?"] }), true);
  assert.equal(opens({ files: file("a", "shot.png", "image/png"), galleryIds: [id("a")] }), true);
  assert.equal(opens({ files: file("a", "shot.png", "image/png"), embeddedFileIds: [id("a")] }), true);
  assert.equal(opens({ files: file("a", "demo.mp4", "video/mp4"), embeddedFileIds: [id("a")] }), true);
});

test("a file the reply only links to, or shows as a chip, does not open it", () => {
  assert.equal(opens({ files: file("a", "shot.png", "image/png"), reply: `See [the shot](gooko://files/${id("a")})` }), false);
  assert.equal(opens({ files: file("a", "logo.svg", "image/svg+xml"), embeddedFileIds: [id("a")] }), false);
  assert.equal(opens({ files: {}, embeddedFileIds: [id("a")] }), false);
});

test("a closed card says its reply on one line, a bare file link by the file's name", () => {
  const reply = `## Done\n- Fixed **login**, see [the report](gooko://files/${id("b")}#L3)\n- <gooko://files/${id("b")}> and <gooko://fs?kind=dir&path=%2Frepo%2Fsrc>\n\`\`\`ts\nconst a = 1;\n\`\`\``;
  assert.equal(
    runCardView(card({ reply, files: file("b", "my report.md", "text/markdown") })).preview,
    "Done Fixed login, see the report my report.md and src",
  );
  assert.equal(runCardView(card({ reply: "" })).preview, undefined);
  // Nothing but code: the code, rather than a card that says nothing.
  assert.equal(runCardView(card({ reply: "```sh\npnpm test\n```" })).preview, "pnpm test");
  assert.equal(runCardView(card({ reply: "word ".repeat(2000) })).preview?.length, 240);
});
