// Line breaks in model Markdown (apps/desktop/src/markdownBreaks.ts): `<br>` and a single newline, never literal text or a space.
import assert from "node:assert/strict";
import test from "node:test";
import { closeAutolinkEmphasis, copyableMarkdown, remarkBreakTags, remarkLineBreaks, separateNumberedLists } from "../apps/desktop/src/markdownBreaks.ts";

test("remark plugin turns inline <br> into breaks and drops standalone ones", () => {
  const tree = {
    type: "root",
    children: [
      { type: "html", value: "<br>" },
      {
        type: "paragraph",
        children: [
          { type: "text", value: "a" },
          { type: "html", value: "<br/>" },
          { type: "text", value: "b" },
        ],
      },
      { type: "table", children: [{ type: "tableRow", children: [{ type: "tableCell", children: [{ type: "html", value: "<BR />" }] }] }] },
      { type: "html", value: "<div>kept</div>" },
    ],
  };
  remarkBreakTags()(tree);
  assert.deepEqual(
    tree.children.map((c) => c.type),
    ["paragraph", "table", "html"],
  );
  assert.deepEqual(
    (tree.children[0] as { children: { type: string }[] }).children.map((c) => c.type),
    ["text", "break", "text"],
  );
});

test("a single newline ends the line, inside a quote and emphasis too; beside a <br> it adds no second break", () => {
  const text = (value: string) => ({ type: "text", value });
  const br = { type: "break" };
  const broken = (...children: object[]) => {
    const paragraph = { type: "paragraph", children };
    remarkLineBreaks()({ type: "root", children: [{ type: "blockquote", children: [paragraph] }] } as never);
    return paragraph.children;
  };
  assert.deepEqual(broken(text("Two fields:\n• "), { type: "inlineCode", value: "level" }, text(": a\n• b")), [
    text("Two fields:"),
    br,
    text("• "),
    { type: "inlineCode", value: "level" },
    text(": a"),
    br,
    text("• b"),
  ]);
  assert.deepEqual(broken({ type: "strong", children: [text("a\nb")] }), [{ type: "strong", children: [text("a"), br, text("b")] }]);
  assert.deepEqual(broken(text("a\n"), br, text("\nb")), [text("a"), br, text("b")]);
  assert.deepEqual(broken(text("a"), br, br, text("b")), [text("a"), br, br, text("b")]);
});

test("copied text keeps double-backtick spans and drops standalone tag lines", () => {
  assert.equal(copyableMarkdown("a\n<br>\nb ``x<br>y`` c<br>d"), "a\nb ``x<br>y`` c\nd");
});

test("copied text gets newlines for <br>, but code keeps it", () => {
  assert.equal(copyableMarkdown("<br>\n\n午安。a<br>b"), "\n午安。a\nb".replace(/^\n+/, ""));
  assert.equal(copyableMarkdown("use `<br>` and\n```html\n<br>\n```"), "use `<br>` and\n```html\n<br>\n```");
});

test("a bare URL in bold right before Chinese text keeps its bold and drops the marks from the link", () => {
  assert.equal(closeAutolinkEmphasis("网址还是 **http://192.168.1.3:4401/**，刷新一下"), "网址还是 **<http://192.168.1.3:4401/>**，刷新一下");
  assert.equal(closeAutolinkEmphasis("see *https://a.dev/x* now"), "see *<https://a.dev/x>* now");
  // Code, links with words, and URLs without marks stay as written.
  assert.equal(closeAutolinkEmphasis("`**http://a.dev/**，`"), "`**http://a.dev/**，`");
  assert.equal(closeAutolinkEmphasis("```\n**http://a.dev/**，\n```"), "```\n**http://a.dev/**，\n```");
  assert.equal(closeAutolinkEmphasis("[a](http://a.dev/)**x**"), "[a](http://a.dev/)**x**");
  assert.equal(closeAutolinkEmphasis("http://a.dev/path_name"), "http://a.dev/path_name");
  assert.equal(closeAutolinkEmphasis("see https://example.com/foo_/bar"), "see https://example.com/foo_/bar");
});

test("a numbered list that doesn't start at 1 right under a line of text still becomes a list", () => {
  // CommonMark lets only `1.` interrupt a paragraph, so `5.` joined the bold line above it as plain text.
  assert.equal(separateNumberedLists("**第二档**\n5. **补项目指令**：\n   - a\n6. b"), "**第二档**\n\n5. **补项目指令**：\n   - a\n6. b");
  assert.equal(separateNumberedLists("intro\n3) x"), "intro\n\n3) x");
  assert.equal(separateNumberedLists("intro\n   2. x"), "intro\n\n   2. x");
  // `1.`, list items, indented lines, tables, quotes and code are left as written.
  for (const md of ["intro\n1. x", "4. a\n5. b", "- a\n2. b", "- a\n  x\n2. b", "| a |\n2. b", "> a\n2. b", "```\na\n2. b\n```", "a\n\n2. b", "a\n2.5 版本"]) {
    assert.equal(separateNumberedLists(md), md);
  }
});

test("a longer fence holds shorter fence lines as code", () => {
  const md = ["````md", "```", "a<br>b", "```", "````", "c<br>d"].join("\n");
  assert.equal(copyableMarkdown(md), ["````md", "```", "a<br>b", "```", "````", "c", "d"].join("\n"));
});
