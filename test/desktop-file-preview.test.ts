// The bytes behind the desktop app's file preview: which kind a name is, tables, text encodings, reading only the
// start of a large file, and how wide a tall picture opens.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isHighlightable } from "../apps/desktop/src/codeHighlighter.ts";
import { readingScale } from "../apps/desktop/src/components/imageLightboxMotion.ts";
import { delimiterOf, parseDelimited } from "../apps/desktop/src/files/delimited.ts";
import { decodeText, firstLines, markdownStart, readStart } from "../apps/desktop/src/files/fileSource.ts";
import { fileNameFor, filePreviewIcon, filePreviewKind, isTallImage } from "../src/shared/file-preview.ts";

test("a name says what a file is, as on iOS; a hidden file or a folder's dot is not an extension", () => {
  const { cases } = JSON.parse(readFileSync(new URL("./fixtures/file-kinds.json", import.meta.url), "utf8")) as {
    cases: { name: string; kind: string | null; icon: string | null }[];
  };
  for (const { name, kind, icon } of cases) {
    assert.equal(filePreviewKind(name), kind ?? "unknown", name);
    assert.equal(filePreviewIcon(filePreviewKind(name)) ?? null, icon, name);
  }
});

test("the media type says what an unnamed file is, and never overrules a known extension", () => {
  assert.equal(filePreviewKind("季度 图表", "image/png"), "image");
  assert.equal(filePreviewKind("notes", "text/plain; charset=utf-8"), "text");
  assert.equal(filePreviewKind("main.ts", "video/mp2t"), "text");
});

test("only a picture much taller than wide is cut; one without a size is not", () => {
  assert.equal(isTallImage(1080, 9000), true);
  assert.equal(isTallImage(1170, 2532), false);
  assert.equal(isTallImage(0, 900), false);
});

test("quoted commas, quotes and line breaks stay in their cell", () => {
  assert.deepEqual(parseDelimited('\uFEFFname,note\r\n"Ada, L.","said ""hi""\nthen left"\r\n\r\nBob,', ",", 10), {
    rows: [
      ["name", "note"],
      ["Ada, L.", 'said "hi"\nthen left'],
      ["Bob", ""],
    ],
    more: false,
  });
});

test("a table is cut after its first rows, and says so only when rows are left", () => {
  assert.equal(parseDelimited("a\nb\nc\n", ",", 2).more, true);
  assert.equal(parseDelimited("a\nb\n\n", ",", 2).more, false);
});

test("a European CSV is split at its semicolons, not its decimal commas in quotes", () => {
  assert.equal(delimiterOf("q4.csv", '"a,b,c,d";2;3\n'), ";");
  assert.equal(delimiterOf("q4.tsv", "a,b\tc"), "\t");
  assert.equal(delimiterOf("one-column.csv", "name\n"), ",");
});

test("a Chinese CSV saved by Excel reads as Chinese; a program is not text", () => {
  assert.equal(decodeText(new Uint8Array([0xb5, 0xd8, 0xc7, 0xf8])), "地区");
  assert.equal(decodeText(new Uint8Array([0xff, 0xfe, 0x30, 0x57])), "地");
  assert.equal(decodeText(new Uint8Array([0xcf, 0xfa, 0xed, 0xfe, 0x00])), undefined);
});

test("a large file is read only to the limit, and a character cut there does not turn it to garbage", async () => {
  let pulled = 0;
  const line = new TextEncoder().encode("地区");
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      controller.enqueue(line);
    },
  });
  const { bytes, cut } = await readStart(new Response(endless), 10);
  assert.equal(cut, true);
  assert.ok(pulled < 10);
  assert.equal(decodeText(bytes), "地区地");
  assert.equal((await readStart(new Response("short"), 10)).cut, false);
});

test("a log of hundreds of thousands of short lines is cut by lines, as its bytes alone would still freeze the window", () => {
  const log = "a\n".repeat(260_000);
  const start = firstLines(log, 10_000);
  assert.equal(start.cut, true);
  assert.equal(start.text.split("\n").length, 10_000);
  // A file of exactly that many lines is whole, with or without its last newline.
  for (const text of ["1\n2\n3", "1\n2\n3\n"]) assert.deepEqual(firstLines(text, 3), { text, cut: false });
});

test("a long Markdown file is drawn to the end of a paragraph, and one endless paragraph to the limit", () => {
  const paragraph = `${"word ".repeat(50)}\n\n`;
  const start = markdownStart(paragraph.repeat(2000));
  assert.equal(start.cut, true);
  assert.ok(start.text.length <= 100_000 && start.text.endsWith("word "));
  assert.equal(markdownStart("x".repeat(500_000)).text.length, 100_000);
  assert.equal(markdownStart(paragraph).cut, false);
});

test("a picture named by its caption is saved with its type's extension, a named file keeps its own", () => {
  assert.equal(fileNameFor("活动海报", "image/png"), "活动海报.png");
  assert.equal(fileNameFor("季度 表格", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"), "季度 表格.xlsx");
  assert.equal(fileNameFor("main.ts", "video/mp4"), "main.ts");
  assert.equal(fileNameFor("LICENSE", "text/plain"), "LICENSE");
  assert.equal(fileNameFor("app.vsix", "application/zip"), "app.vsix");
});

test("a tall picture opens as a column no wider than its own pixels, the window or a comfortable line", () => {
  assert.equal(readingScale(1080, 100, 1440), 7.6);
  assert.equal(readingScale(400, 100, 1440), 4);
  assert.equal(readingScale(1080, 100, 556), 5);
  assert.equal(readingScale(1080, 0, 1440), 1);
});

test("a minified file is shown without colors, which would hang the window", () => {
  assert.equal(isHighlightable("function a(b){return b+1};".repeat(4000)), false);
  assert.equal(isHighlightable("const a = 1;\n".repeat(4000)), true);
});
