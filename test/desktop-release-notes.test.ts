import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { foldReleaseNotes, parseReleaseInline, parseReleaseNotes, plainReleaseSummary, releaseNotesLength } from "../apps/desktop/src/releaseNotesText.ts";

const notesOf = async (version: string) => {
  const { releaseNotesFile }: { releaseNotesFile(version: string): { en: string; zh: string } } = await import(
    new URL("../scripts/release-notes.mjs", import.meta.url).href
  );
  return releaseNotesFile(version);
};

test("inline: bold and code, code first, anything else and unclosed marks as text", () => {
  assert.deepEqual(parseReleaseInline("**Menu:** run `gooko **x**` now"), [
    { kind: "strong", text: "Menu:" },
    { kind: "text", text: " run " },
    { kind: "code", text: "gooko **x**" },
    { kind: "text", text: " now" },
  ]);
  for (const text of ["<b>bold</b> & <script>x</script>", "[link](https://example.com)", "**open bold", "`open code", "a **** b", "a `` b", "__x__"]) {
    assert.deepEqual(parseReleaseInline(text), [{ kind: "text", text }], text);
  }
  // An empty pair is text, and the marks after it still read.
  assert.deepEqual(parseReleaseInline("a **** **b** `` `c`"), [
    { kind: "text", text: "a **** " },
    { kind: "strong", text: "b" },
    { kind: "text", text: " `` " },
    { kind: "code", text: "c" },
  ]);
  assert.deepEqual(parseReleaseInline("**记忆**：可以关闭"), [
    { kind: "strong", text: "记忆" },
    { kind: "text", text: "：可以关闭" },
  ]);
});

test("blocks: paragraphs, ### groups, - lists; other markup reads as text", () => {
  const blocks = parseReleaseNotes("Lead line\none.\n\n### New\n- **A:** one\n  continued\n- `b`\n\nClosing.\n\n# Big\n> quote\n1. one");
  assert.deepEqual(blocks, [
    { kind: "paragraph", inline: [{ kind: "text", text: "Lead line one." }] },
    { kind: "heading", inline: [{ kind: "text", text: "New" }] },
    {
      kind: "list",
      items: [
        [
          { kind: "strong", text: "A:" },
          { kind: "text", text: " one continued" },
        ],
        [{ kind: "code", text: "b" }],
      ],
    },
    { kind: "paragraph", inline: [{ kind: "text", text: "Closing." }] },
    { kind: "paragraph", inline: [{ kind: "text", text: "# Big > quote 1. one" }] },
  ]);
  assert.equal(releaseNotesLength(blocks), 6);
  assert.deepEqual(parseReleaseNotes(""), []);
  // An item's next line belongs to it, flush or indented, until a blank line; CRLF reads as LF.
  assert.deepEqual(parseReleaseNotes("- one\r\nwraps\r\n- two\r\n\r\nAfter."), [
    { kind: "list", items: [[{ kind: "text", text: "one wraps" }], [{ kind: "text", text: "two" }]] },
    { kind: "paragraph", inline: [{ kind: "text", text: "After." }] },
  ]);
  // A closing run of # needs a space before it.
  assert.deepEqual(parseReleaseNotes("### C#\n### Fixed ##"), [
    { kind: "heading", inline: [{ kind: "text", text: "C#" }] },
    { kind: "heading", inline: [{ kind: "text", text: "Fixed" }] },
  ]);
});

test("the summary: the opening paragraph, else the first item past the group headings, as plain text", async () => {
  assert.equal(plainReleaseSummary("Faster **menus**.\n\n### New\n- A thing."), "Faster menus.");
  assert.equal(plainReleaseSummary("### New\n- **Memory:** turn it off with `/memory off`.\n- Other."), "Memory: turn it off with /memory off.");
  assert.equal(plainReleaseSummary("### New\n"), "");
  assert.equal(plainReleaseSummary("Plain old note"), "Plain old note");
  const v011 = await notesOf("0.1.1");
  assert.match(plainReleaseSummary(v011.en), /^Following a pull request is your choice for each PR/);
  assert.match(plainReleaseSummary(v011.zh), /^是否跟进 PR 改为逐个选择/);
  assert.match(plainReleaseSummary((await notesOf("0.1.0")).en), /^The first public release of Gooko/);
});

test("folded notes keep their first lines and never end on a group heading", () => {
  const blocks = parseReleaseNotes("Lead.\n\n### New\n- a\n- b\n- c\n\n### Fixed\n- d\n- e");
  assert.equal(releaseNotesLength(blocks), 8);
  assert.deepEqual(foldReleaseNotes(blocks, 4), [
    blocks[0],
    blocks[1],
    { kind: "list", items: [[{ kind: "text", text: "a" }], [{ kind: "text", text: "b" }]] },
  ]);
  // Five lines would end on "### Fixed": it waits for the whole view.
  assert.deepEqual(foldReleaseNotes(blocks, 5), [blocks[0], blocks[1], blocks[2]]);
  assert.deepEqual(foldReleaseNotes(blocks, 99), blocks);
  // Headings one after another (a note no check read) are all left out at the cut.
  const stacked = parseReleaseNotes("Lead.\n\n### New\n### Fixed\n- a");
  assert.deepEqual(foldReleaseNotes(stacked, 3), [stacked[0]]);
});

test("the published notes files read back as the blocks they were written as", async () => {
  const doc = readFileSync(new URL("../docs/releases/0.1.0.md", import.meta.url), "utf8");
  assert.ok(doc.includes("## English"));
  const blocks = parseReleaseNotes((await notesOf("0.1.0")).zh);
  assert.deepEqual(
    blocks.map((block) => block.kind),
    ["paragraph", "list", "paragraph"],
  );
  assert.equal(blocks[1]?.kind === "list" && blocks[1].items.length, 5);
});
