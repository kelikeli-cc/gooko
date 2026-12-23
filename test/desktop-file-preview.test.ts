// The bytes behind the desktop app's file preview: which kind a name is, tables, text encodings, reading only the
// start of a large file, and how wide a tall picture opens.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readingScale } from "../apps/desktop/src/components/imageLightboxMotion.ts";
import { delimiterOf, parseDelimited } from "../apps/desktop/src/files/delimited.ts";
import { decodeText, fileNameFor, readStart } from "../apps/desktop/src/files/fileSource.ts";
import { filePreviewKind, isTallImage } from "../src/shared/file-preview.ts";

test("a name's kind: hidden files and bare names are not extensions, and the media type fills in", () => {
  const cases: [string, string | undefined, string][] = [
    ["/work/Dockerfile", undefined, "text"],
    ["/work/v1.2/README", undefined, "unknown"],
    [".mp4", undefined, "unknown"],
    ["main.TS", "video/mp2t", "text"],
    ["季度 图表", "image/png", "image"],
    ["logo.svg", "image/png", "svg"],
    ["notes", "text/plain; charset=utf-8", "text"],
  ];
  for (const [name, mediaType, kind] of cases) assert.equal(filePreviewKind(name, mediaType), kind, name);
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

test("a picture named by its caption is saved with its type's extension, a named file keeps its own", () => {
  assert.equal(fileNameFor("活动海报", "image/png"), "活动海报.png");
  assert.equal(fileNameFor("main.ts", "video/mp4"), "main.ts");
});

test("a tall picture opens as a column no wider than its own pixels, the window or a comfortable line", () => {
  assert.equal(readingScale(1080, 100, 1440), 7.6);
  assert.equal(readingScale(400, 100, 1440), 4);
  assert.equal(readingScale(1080, 100, 556), 5);
  assert.equal(readingScale(1080, 0, 1440), 1);
});
