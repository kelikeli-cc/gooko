import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { encodeGookoFsPath, extractLineFragment, extractMarkdownTargets, rewriteMarkdownTargets } from "../src/files/markdown-rewrite.ts";
import { extractEntryFileTargets, FileScanQueue } from "../src/files/scan-queue.ts";
import { getConversationMediaRev, queryEntryFileRefs } from "../src/files/store.ts";
import type { FileObject } from "../src/files/types.ts";
import { humanizeGookoUris, parseGookoUri } from "../src/shared/gooko-uri.ts";
import { scratch, TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

const ID_A = "a".repeat(64);
const ID_B = "b".repeat(64);
const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

const fileA: FileObject = { id: ID_A, name: "shot (1).png", mediaType: "image/png", size: 123, width: 100, height: 80, sourcePath: "/tmp/shot (1).png" };
const fileB: FileObject = { id: ID_B, name: "report.ts", mediaType: "text/typescript", size: 456, sourcePath: "/Users/me/app/src/report.ts" };

test("extractMarkdownTargets skips all code constructs (fences, blockquote fences, indented code, multi-backtick spans)", () => {
  const md = [
    "```md",
    "![inside-fence](/tmp/nope1.png)",
    "[link](/tmp/nope2.ts)",
    "```",
    "",
    "> ~~~",
    "> ![inside-quote-fence](/tmp/nope3.png)",
    "> ~~~",
    "",
    "    ![indented-code](/tmp/nope4.png)",
    "",
    "Inline ``![backticks](/tmp/nope5.png)`` and `[link](/tmp/nope6.ts)` stay untouched.",
    "",
    "Real ![nested [alt] text](/tmp/real.png) and [code](/Users/me/app/src/report.ts#L10-L20).",
  ].join("\n");

  const hits = extractMarkdownTargets(md);
  assert.deepEqual(
    hits.map((h) => ({ target: h.target, role: h.role })),
    [
      { target: "/tmp/real.png", role: "markdown_media" },
      { target: "/Users/me/app/src/report.ts#L10-L20", role: "markdown_file" },
    ],
  );
});

test("rewriteMarkdownTargets preserves line ranges, handles parens/spaces/defs/HTML, neutralizes untrusted gooko://, and populates embeddedFileIds", () => {
  const md = [
    '![shot](</tmp/shot (1).png> "my title")',
    "![paren](/tmp/shot(1).png)",
    "[report](/Users/me/app/src/report.ts#L10-L20)",
    "[colon](/Users/me/app/src/report.ts:42-55)",
    "[folder](</Users/me/my (dir)!'*>)",
    "![ref-img][r1]",
    "[bad](gooko://pair#secret-token)",
    '<img src="/tmp/shot (1).png" alt="html" />',
    '<a href="/Users/me/app/src/report.ts#L5">open</a>',
    "",
    "[r1]: </tmp/shot (1).png>",
  ].join("\n");

  const res = rewriteMarkdownTargets(md, (hit) => {
    if (hit.gookoUri) return { kind: "drop" };
    if (hit.target.includes("shot (1).png") || hit.target.includes("shot(1).png")) return { kind: "file", file: fileA };
    if (hit.target.includes("report.ts")) return { kind: "file", file: fileB };
    if (hit.target.includes("my (dir)")) return { kind: "dir", realPath: "/Users/me/my (dir)!'*" };
    return undefined;
  });

  assert.ok(res.text.includes(`![shot](gooko://files/${ID_A} "my title")`));
  assert.ok(res.text.includes(`![paren](gooko://files/${ID_A})`));
  assert.ok(res.text.includes(`[report](gooko://files/${ID_B}#L10-L20)`));
  assert.ok(res.text.includes(`[colon](gooko://files/${ID_B}#L42-L55)`));
  assert.ok(res.text.includes(`[folder](gooko://fs?kind=dir&path=${encodeGookoFsPath("/Users/me/my (dir)!'*")})`));
  assert.ok(res.text.includes("[bad](#)"), "untrusted gooko:// scheme must be neutralized");
  assert.ok(res.text.includes(`<img src="gooko://files/${ID_A}" alt="html" />`));
  assert.ok(res.text.includes(`<a href="gooko://files/${ID_B}#L5">open</a>`));
  assert.ok(res.text.includes(`[r1]: gooko://files/${ID_A}`));
  assert.deepEqual(res.embeddedFileIds, [ID_A]);
  assert.equal(Object.keys(res.files).length, 2);

  // encodeGookoFsPath must not leave raw unencoded parentheses that break Markdown links
  const encoded = encodeGookoFsPath("/Users/me/a (1)!'*.txt");
  assert.ok(!/[()'*!]/.test(encoded));
  assert.deepEqual(parseGookoUri(`gooko://fs?kind=dir&path=${encoded}`), { kind: "fs", fsKind: "dir", path: "/Users/me/a (1)!'*.txt" });
  assert.deepEqual(parseGookoUri(`GOOKO://FILES/${ID_A.toUpperCase()}#L10-L20`), { kind: "file", id: ID_A, fragment: "#L10-L20", line: 10, lineEnd: 20 });
  assert.equal(extractLineFragment("/a/b.ts:12:4"), "#L12");
});

test("humanizeGookoUris restores paths for clipboard outside code blocks", () => {
  const rewritten = [
    `Look at ![pic](gooko://files/${ID_A}) and [code](gooko://files/${ID_B}#L10-L20).`,
    "```",
    `![literal](gooko://files/${ID_A})`,
    "```",
    `Open [dir](gooko://fs?kind=dir&path=${encodeGookoFsPath("/Users/me/my folder")}).`,
  ].join("\n");

  const humanized = humanizeGookoUris(rewritten, { [ID_A]: fileA, [ID_B]: fileB });
  assert.ok(humanized.includes("![pic](</tmp/shot (1).png>)"));
  assert.ok(humanized.includes("[code](/Users/me/app/src/report.ts#L10-L20)"));
  assert.ok(humanized.includes(`![literal](gooko://files/${ID_A})`), "code block must stay unchanged");
  assert.ok(humanized.includes("[dir](</Users/me/my folder>)"));

  // HTML attributes with spaces must NOT be wrapped in `<...>` and uppercase GOOKO:// must be humanized
  const htmlHuman = humanizeGookoUris(`<img src="GOOKO://FILES/${ID_A.toUpperCase()}" />`, { [ID_A]: fileA });
  assert.equal(htmlHuman, '<img src="/tmp/shot (1).png" />');
});

test("a destination on the next line of a blockquote is rewritten, not the `>` in front of it", () => {
  const md = ["> ![shot](", "> /tmp/a.png)", ">", "> [bad](", "> gooko://pair#secret)", ">", "> [r1]:", "> /tmp/a.png"].join("\n");
  const res = rewriteMarkdownTargets(md, (hit) => (hit.gookoUri ? { kind: "drop" } : { kind: "file", file: fileA }));
  assert.equal(res.text, ["> ![shot](", `> gooko://files/${ID_A})`, ">", "> [bad](", "> #)", ">", "> [r1]:", `> gooko://files/${ID_A}`].join("\n"));
});

test("adversarial gooko:// bypasses, blockquote HTML offset drift, and complex CommonMark labels", () => {
  const md = [
    "<gooko://pair#secret>",
    "[ent](gooko&#58;//pair#secret)",
    "[esc](gooko\\://pair#secret)",
    '<A HREF="gooko://pair#secret">upper</A>',
    "<a href=gooko:pair>unquoted</a>",
    '<a data-href="ok" href="gooko://pair#secret">data-attr</a>',
    '<img href="x" src="gooko://pair#secret" />',
    '<a title="a > b" href="gooko://pair#secret">gt</a>',
    "",
    "> <div>",
    '> <p title="WRONG">keep</p>',
    '> <img src="/tmp/shot (1).png">',
    "> </div>",
    "",
    '[![a](/tmp/shot(1).png "x ] y")](/Users/me/app/src/report.ts)',
    '[<span title="]">x</span>](/Users/me/app/src/report.ts)',
    "[`a```]b`](/Users/me/app/src/report.ts)",
  ].join("\n");

  const res = rewriteMarkdownTargets(md, (hit) => {
    if (hit.gookoUri) return { kind: "drop" };
    if (hit.target.includes("shot")) return { kind: "file", file: fileA };
    if (hit.target.includes("report.ts")) return { kind: "file", file: fileB };
    return undefined;
  });

  // Zero untrusted gooko://pair links remain clickable
  assert.ok(res.text.includes("`gooko://pair#secret`"), "autolink must be neutralized to code");
  assert.ok(res.text.includes("[ent](#)"));
  assert.ok(res.text.includes("[esc](#)"));
  assert.ok(res.text.includes('<A HREF="#">upper</A>'));
  assert.ok(res.text.includes("<a href=#>unquoted</a>"));
  assert.ok(res.text.includes('<a data-href="ok" href="#">data-attr</a>'));
  assert.ok(res.text.includes('<img href="x" src="#" />'));
  assert.ok(res.text.includes('<a title="a > b" href="#">gt</a>'));
  // Blockquote multi-line HTML must not corrupt preceding <p title="WRONG">
  assert.ok(res.text.includes('> <p title="WRONG">keep</p>'));
  assert.ok(res.text.includes(`> <img src="gooko://files/${ID_A}">`));
  // Complex labels all rewrite cleanly
  assert.ok(res.text.includes(`[![a](gooko://files/${ID_A} "x ] y")](gooko://files/${ID_B})`));
  assert.ok(res.text.includes(`[<span title="]">x</span>](gooko://files/${ID_B})`));
  assert.ok(res.text.includes(`[\`a\`\`\`]b\`](gooko://files/${ID_B})`));
});

test("randomized property test: code blocks are never corrupted and valid links always rewrite cleanly", () => {
  let seed = 42;
  const next = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const fences = ["```", "~~~~"];
  for (let i = 0; i < 40; i += 1) {
    const fence = fences[i % 2]!;
    const codeTarget = `/tmp/code-${i}.png`;
    const liveTarget = `/tmp/live-${i}.png`;
    const quotePrefix = next() > 0.5 ? "> " : "";
    const md = [
      `${quotePrefix}${fence}ts`,
      `${quotePrefix}const x = "![ignored](${codeTarget})";`,
      `${quotePrefix}${fence}`,
      "",
      `Here is \`![inline](${codeTarget})\` and real ![img](${liveTarget}).`,
    ].join("\n");

    const hits = extractMarkdownTargets(md);
    assert.equal(hits.length, 1, `iteration ${i} should find exactly 1 live target`);
    assert.equal(hits[0]!.target, liveTarget);
  }
});

test("FileScanQueue prescanEntry timeout finishes in background, bumps media_rev, and emits entry_updated", async () => {
  const dir = scratch("scan-queue-");
  const dbPath = join(dir, "app.sqlite");
  const store = testStore(dbPath);
  const db = store.files.db;

  const workDir = join(dir, "work");
  mkdirSync(workDir, { recursive: true });
  const imgPath = join(workDir, "result.png");
  writeFileSync(imgPath, TINY_PNG);

  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: workDir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const home = { root: dir, piDir: join(dir, "pi"), sessionsDir: join(dir, "sessions") };

  const updates: { convId: string; entryId: string; mediaRev: number }[] = [];
  const queue = new FileScanQueue({
    home,
    store,
    db,
    onEntryUpdated: (convId, entryId, mediaRev) => updates.push({ convId, entryId, mediaRev }),
  });

  const entry = {
    type: "message",
    message: { role: "assistant", content: [{ type: "text", text: `Done: ![out](${imgPath})` }] },
  };
  assert.equal(extractEntryFileTargets(entry).length, 1);

  // Use timeoutMs = 0 to force the timeout branch and confirm background completion still fires onEntryUpdated
  await queue.prescanEntry(TEST_MAIN, "e-1", entry, 0);
  // Wait briefly for the background async scan to finish
  for (let i = 0; i < 40 && updates.length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 25));
  }

  assert.equal(updates.length, 1);
  assert.equal(updates[0]!.convId, TEST_MAIN);
  assert.equal(updates[0]!.entryId, "e-1");
  assert.equal(updates[0]!.mediaRev, 1);
  assert.equal(getConversationMediaRev(db, TEST_MAIN), 1);
  assert.equal(queryEntryFileRefs(db, TEST_MAIN, ["e-1"]).get("e-1")?.length, 1);

  await queue.close();
  store.close();
});

test("a link that says a document's name loses the extension; one that would mislead or that the model worded keeps every letter", () => {
  const says = (md: string) => {
    const { text } = rewriteMarkdownTargets(md, (hit) => ({ kind: "live", realPath: hit.target }));
    return text.replace(/\]\([^)]*\)/g, "]");
  };
  assert.equal(says("见 [季度_报告.PDF](/w/季度_报告.PDF) 和 [q3.csv](/w/q3.csv)。"), "见 [季度_报告] 和 [q3]。");
  // Code and archives go by their whole name; so do two files that differ only by the extension.
  const whole = "[main.ts](/w/main.ts) [app.tar.gz](/w/app.tar.gz) [notes.md](/w/notes.md) [plan.pdf](/w/plan.pdf) [plan.docx](/w/plan.docx)";
  assert.equal(says(whole), "[main.ts] [app.tar.gz] [notes.md] [plan.pdf] [plan.docx]");
  // Other words, another file's name, code, a picture's caption.
  assert.equal(says("[old.pdf](/w/new.pdf) [the PDF](/w/a.pdf) [`a.pdf`](/w/a.pdf) ![a.png](/w/a.png)"), "[old.pdf] [the PDF] [`a.pdf`] ![a.png]");
});
