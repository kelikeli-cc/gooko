// Skill files Pi itself reads (src/frontmatter.ts): the same metadata, with Gooko's two recorded differences.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseFrontmatter } from "../src/frontmatter.ts";

test("frontmatter is read from a file with a BOM, CR or CRLF line ends, or spaces after a fence", () => {
  for (const raw of [
    "\uFEFF---\nname: a\n---\nbody",
    "---\r\nname: a\r\n---\r\nbody",
    "---\rname: a\r---\rbody",
    "---\nname: a\n---   \nbody",
    "---\t\nname: a\n---\t\nbody",
  ]) {
    assert.deepEqual(parseFrontmatter(raw), { data: { name: "a" }, body: "body" }, JSON.stringify(raw));
  }
  assert.deepEqual(parseFrontmatter("---\n---\nbody"), { data: {}, body: "body" });
});

test("malformed YAML still gives the body, and the body keeps its leading spaces", () => {
  assert.deepEqual(parseFrontmatter("---\nname: [unclosed\n---\nbody"), { data: {}, body: "body" });
  assert.deepEqual(parseFrontmatter("\uFEFF---\nname: a\n---\n\n    indented code"), { data: { name: "a" }, body: "    indented code" });
  // Not a closing fence: no metadata, as before.
  assert.deepEqual(parseFrontmatter("---\nname: a\n---x\nbody").data, {});
});
