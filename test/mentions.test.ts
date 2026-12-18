// `@Name` chips (apps/desktop/src/mentions.ts): which text is a mention of a known assistant.
import assert from "node:assert/strict";
import test from "node:test";
import { findMentions, findMentionsInSource, holdStreamingMention, mentionTargets, remarkMentions, splitMentions } from "../apps/desktop/src/mentions.ts";

const targets = mentionTargets(
  [
    { id: "biscuit", name: "Biscuit", conversationId: "assistant_biscuit", avatar: { kind: "monogram" } },
    { id: "a2", name: "Starlight", conversationId: "assistant_a2", avatar: { kind: "preset", id: "starlight" } },
    { id: "star", name: "Star", conversationId: "assistant_star" },
    { id: "cookie", name: "饼干", conversationId: "assistant_cookie" },
    { id: "reviewer", name: "Code Reviewer", conversationId: "assistant_reviewer" },
  ],
  "main_u-test",
);

const found = (text: string, streaming = false) =>
  findMentions(text, targets, { streaming }).map((m) => `${text.slice(m.start, m.end)}>${m.target.conversationId}`);

test("a known name is a mention, Gooko included", () => {
  assert.deepEqual(found("我把这条交给 @Gooko"), ["@Gooko>main_u-test"]);
  assert.deepEqual(found("@Biscuit 在做周报，@Starlight 在看 PR。"), ["@Biscuit>assistant_biscuit", "@Starlight>assistant_a2"]);
  assert.deepEqual(found("交给@Gooko。"), ["@Gooko>main_u-test"]);
  assert.deepEqual(found("(@Biscuit)"), ["@Biscuit>assistant_biscuit"]);
  assert.deepEqual(found("ask @Code Reviewer first"), ["@Code Reviewer>assistant_reviewer"]);
});

test("an id is not a mention: it says nothing about who is meant", () => {
  assert.deepEqual(found("问问 @a2 和 @reviewer 和 @cookie"), []);
  assert.deepEqual(found("问问 @main"), []);
});

test("case does not matter", () => {
  assert.deepEqual(found("@gooko @BISCUIT @starLIGHT"), ["@gooko>main_u-test", "@BISCUIT>assistant_biscuit", "@starLIGHT>assistant_a2"]);
});

test("an unknown name stays text", () => {
  assert.deepEqual(found("@nobody 和 @main 和 @ 和 @@Gooko"), []);
  assert.deepEqual(findMentions("@Gooko", []), []);
});

test("only the whole word", () => {
  assert.deepEqual(found("@Gookoo @Biscuits @Gooko_2 @gooko.com @gooko-2 me@gooko x/@gooko"), []);
  assert.deepEqual(found("@Gooko's turn. Then @Gooko. And @Gooko-"), ["@Gooko>main_u-test", "@Gooko>main_u-test", "@Gooko>main_u-test"]);
  // The longest name wins; a shorter one is not cut out of a longer word.
  assert.deepEqual(found("@Starlight @Star @Stars"), ["@Starlight>assistant_a2", "@Star>assistant_star"]);
  // Scripts written without spaces may touch the name on either side.
  assert.deepEqual(found("让@饼干在做周报，@Gooko在等"), ["@饼干>assistant_cookie", "@Gooko>main_u-test"]);
});

test("the streaming tail waits for the name to end", () => {
  assert.deepEqual(found("交给 @Star", true), []);
  assert.deepEqual(found("交给 @Star 了", true), ["@Star>assistant_star"]);
  assert.deepEqual(found("@Gooko 交给 @Goo", true), ["@Gooko>main_u-test"]);
  assert.deepEqual(found("交给 @Star"), ["@Star>assistant_star"]);
  assert.equal(holdStreamingMention("交给 @Star", targets), "交给 @\u2060Star");
  assert.deepEqual(found(holdStreamingMention("交给 @Star", targets)), []);
  assert.equal(holdStreamingMention("交给 @Star。", targets), "交给 @Star。");
  assert.equal(holdStreamingMention("交给 @Sta", targets), "交给 @Sta");
});

test("text shown as written skips code and links", () => {
  const source = [
    "@Gooko 看 `@Biscuit` 和 ``a ` @Star``",
    "[@Starlight](https://example.com/@gooko) https://example.com/@Biscuit <https://x.dev/@Star>",
    "```sh",
    "echo @Gooko",
    "```",
    "~~~",
    "@Biscuit",
    "~~~",
    "完了 @Biscuit",
    "```",
    "@Star",
  ].join("\n");
  assert.deepEqual(
    findMentionsInSource(source, targets).map((m) => source.slice(m.start, m.end)),
    ["@Gooko", "@Biscuit"],
  );
});

test("splitting keeps every character", () => {
  const text = "a @Gooko b @Biscuit";
  const parts = splitMentions(text, findMentions(text, targets));
  assert.deepEqual(
    parts.map((p) => (typeof p === "string" ? p : `<${p.target.id}>`)),
    ["a ", "<main>", " b ", "<biscuit>"],
  );
});

test("the remark plugin marks text and leaves code and links alone", () => {
  const tree = {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          { type: "text", value: "交给 @gooko 和 " },
          { type: "strong", children: [{ type: "text", value: "@Biscuit" }] },
          { type: "inlineCode", value: "@Gooko" },
          { type: "link", url: "https://example.com", children: [{ type: "text", value: "@Gooko" }] },
          { type: "text", value: " @nobody" },
        ],
      },
      { type: "code", value: "@Gooko" },
    ],
  };
  remarkMentions(targets)(tree);
  const mention = (id: string, written: string) => ({
    type: "gookoMention",
    data: { hName: "gooko-mention", hProperties: { target: id } },
    children: [{ type: "text", value: written }],
  });
  assert.deepEqual(tree, {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          { type: "text", value: "交给 " },
          mention("main", "@gooko"),
          { type: "text", value: " 和 " },
          { type: "strong", children: [mention("biscuit", "@Biscuit")] },
          { type: "inlineCode", value: "@Gooko" },
          { type: "link", url: "https://example.com", children: [{ type: "text", value: "@Gooko" }] },
          { type: "text", value: " @nobody" },
        ],
      },
      { type: "code", value: "@Gooko" },
    ],
  });
});
