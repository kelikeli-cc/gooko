// The desktop composer's text and its editor document (apps/desktop/src/composerMarkdown.ts).
import assert from "node:assert/strict";
import test from "node:test";
import { type DocNode, docToText, textToDoc, textToSend } from "../apps/desktop/src/composerMarkdown.ts";

const roundTrip = (text: string) => docToText(textToDoc(text));
const kinds = (doc: DocNode): string[] => (doc.content ?? []).map((n) => n.type);

test("plain text reads back exactly, one paragraph a line", () => {
  for (const text of ["", "hello", "a\n\nb", "a\n", "\n\n", "  indented", "**not bold here**", "1.5 apples", "-dash", "#5 and 2024年"]) {
    assert.equal(roundTrip(text), text);
  }
  assert.deepEqual(kinds(textToDoc("a\n\nb")), ["paragraph", "paragraph", "paragraph"]);
});

test("lists become list nodes and read back", () => {
  assert.deepEqual(kinds(textToDoc("清单：\n1. 构建\n2. 测试\n备注")), ["paragraph", "orderedList", "paragraph"]);
  for (const text of ["1. a\n2. b", "- a\n- b", "1. a\n   - x\n   - y\n2. b", "- a\n  - b\n    - c", "1. a\n\n1. b", "3. c\n4. d", "- \n- b"]) {
    assert.equal(roundTrip(text), text);
  }
});

test("lists come back in one form: `-` bullets, numbers counted from the first", () => {
  assert.equal(roundTrip("* a\n+ b"), "- a\n- b");
  assert.equal(roundTrip("1. a\n1. b\n1. c"), "1. a\n2. b\n3. c");
  assert.equal(roundTrip("1) a"), "1. a");
});

test("another kind of list at the same depth starts a new list", () => {
  const doc = textToDoc("1. a\n- b");
  assert.deepEqual(kinds(doc), ["orderedList", "bulletList"]);
  assert.equal(docToText(doc), "1. a\n- b");
  const nested = textToDoc("- a\n  1. x\n  - y");
  const item = nested.content![0]!.content![0]!;
  assert.deepEqual(
    item.content!.map((n) => n.type),
    ["paragraph", "orderedList", "bulletList"],
  );
});

test("a line indented to an item's text continues it", () => {
  const doc = textToDoc("1. a\n   more\nafter");
  assert.deepEqual(kinds(doc), ["orderedList", "paragraph"]);
  assert.equal(doc.content![0]!.content![0]!.content!.length, 2);
  assert.equal(docToText(doc), "1. a\n   more\nafter");
});

test("code fences keep list-looking lines as text", () => {
  const text = "```\n1. not a list\n- nor this\n```\n- but this";
  const doc = textToDoc(text);
  assert.deepEqual(kinds(doc), ["paragraph", "paragraph", "paragraph", "paragraph", "bulletList"]);
  assert.equal(docToText(doc), text);
});

test("an empty item left at the end is not sent", () => {
  assert.equal(textToSend("1. a\n2. b\n3. "), "1. a\n2. b");
  assert.equal(textToSend("- a\n- \n- "), "- a");
  assert.equal(textToSend("- "), "");
  assert.equal(textToSend("看看 -"), "看看 -");
  assert.equal(textToSend("你好\n- "), "你好");
  assert.equal(textToSend("1. a\n2. b"), "1. a\n2. b");
  assert.equal(textToSend("  hello  "), "hello");
});
