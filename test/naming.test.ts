import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { NAMING_RULE } from "../src/prompt.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
// Prompts, tool descriptions, server text, templates, skills and the apps' interface text.
const roots = ["src", "extensions", "templates", "skills", "apps/desktop/src", "apps/desktop/electron", "apps/ios/Gooko"];
const extensions = /\.(ts|tsx|cjs|mjs|md|json|swift|strings|xcstrings)$/;
const roleWords = /主人|主助手|辅助手|副助手|专家助手/;
const roleWordsEnglish = /\b(main|primary|specialist) assistants?\b/i;
const commentLine = /^\s*(\/\/|\/?\*)/;

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : files(path);
    return extensions.test(entry.name) ? [path] : [];
  });

test("the owner and the assistants are called by name, not by role", () => {
  const found: string[] = [];
  for (const path of roots.flatMap((dir) => files(join(root, dir)))) {
    // The naming rule itself is the one place that spells the words out.
    const lines = readFileSync(path, "utf8").replace(NAMING_RULE, "").split("\n");
    const code = /\.(ts|tsx|cjs|mjs|swift)$/.test(path);
    lines.forEach((line, index) => {
      // Code comments are for maintainers and may name the roles in English; no model or person using Gooko reads them.
      if (roleWords.test(line) || (!(code && commentLine.test(line)) && roleWordsEnglish.test(line))) {
        found.push(`${relative(root, path)}:${index + 1}: ${line.trim().slice(0, 120)}`);
      }
    });
  }
  assert.deepEqual(found, []);
});

test("every conversation's base rules carry the naming rule, without the owner's name in it", async () => {
  const { BASE_RULES } = await import("../src/prompt.ts");
  assert.ok(BASE_RULES.includes(NAMING_RULE));
  assert.match(NAMING_RULE, /USER\.md/);
  assert.match(NAMING_RULE, /@Name/);
  assert.doesNotMatch(NAMING_RULE, /Alice/);
});
