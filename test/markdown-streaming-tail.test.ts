// The shared cases for a streamed reply's unfinished end (test/fixtures/markdown-streaming-tail.json). iOS closes it
// with ChatStreamingTail (GookoTests/ChatStreamingTailTests.swift); the desktop app with remend, which Streamdown runs
// before rendering. This checks the desktop column still says what remend does, so an upgrade that changes it shows up
// here, and that where both sources agree, iOS shows the same.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

interface Case {
  input: string;
  ios: string;
  desktop: string;
  source: "both" | "remend" | "markdownview" | "gooko";
}

const root = path.join(import.meta.dirname, "..");
const { cases } = JSON.parse(fs.readFileSync(path.join(root, "test/fixtures/markdown-streaming-tail.json"), "utf8")) as { cases: Case[] };

async function loadRemend(): Promise<(text: string) => string> {
  // remend is Streamdown's dependency, not the app's: load the copy Streamdown uses.
  const streamdown = fs.realpathSync(path.join(root, "apps/desktop/node_modules/streamdown"));
  const dir = path.join(streamdown, "..", "remend");
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const entry = pkg.exports?.["."]?.import ?? pkg.exports?.["."]?.default ?? pkg.module ?? pkg.main;
  const mod = await import(pathToFileURL(path.join(dir, typeof entry === "string" ? entry : entry.default)).href);
  return mod.default;
}

test("the desktop column is what remend makes of each unfinished end", async () => {
  const remend = await loadRemend();
  for (const c of cases) assert.equal(remend(c.input), c.desktop, JSON.stringify(c.input));
});

test("where remend and MarkdownView agree, iOS shows what the desktop shows", () => {
  const both = cases.filter((c) => c.source === "both");
  assert.ok(both.length >= 10);
  for (const c of both) assert.equal(c.ios, c.desktop, JSON.stringify(c.input));
});
