// What the model reads about its person (the assistant templates, the bridge's tool descriptions, the built-in
// skills) never assumes their gender, in English or in Chinese, and says only what is true of every install.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name.startsWith(".") || name === "node_modules") return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path, ext) : ext.test(name) ? [path] : [];
  });
}

const ENGLISH = /\b(?:he|she|him|his|hers|her|himself|herself)\b/i;
// 他 and 她 as pronouns; 其他 / 其它 ("other") are not about a person.
const CHINESE = /(?<!其)[他她]/;

test("assistant templates, tool descriptions and built-in skills never assume the person's gender", () => {
  const prompts = [...files(join(root, "templates"), /\.md$/), ...files(join(root, "skills"), /\.md$/), ...files(join(root, "extensions"), /\.ts$/)];
  assert.ok(prompts.some((path) => path.endsWith("SOUL.zh-CN.md")));
  const found = prompts.flatMap((path) =>
    readFileSync(path, "utf8")
      .split("\n")
      .flatMap((line, index) => (ENGLISH.test(line) || CHINESE.test(line) ? [`${relative(root, path)}:${index + 1}: ${line.trim()}`] : [])),
  );
  assert.deepEqual(found, []);
});
