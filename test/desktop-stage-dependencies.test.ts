// What the packaged desktop app's node_modules holds (apps/desktop/scripts/stage-dependencies.mjs).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { scratch } from "./helpers.ts";

const { stageRuntimeDependencies } = await import(new URL("../apps/desktop/scripts/stage-dependencies.mjs", import.meta.url).href);

/** A package that exports its own version, and what each of its dependencies exports. */
function writePackage(dir: string, name: string, version: string, dependencies: Record<string, string> = {}): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version, main: "index.js", dependencies }));
  const needs = Object.keys(dependencies).map((dep) => `${JSON.stringify(dep)}: require(${JSON.stringify(dep)})`);
  writeFileSync(join(dir, "index.js"), `module.exports = { version: "${version}", ${needs.join(", ")} };\n`);
}

test("in the packaged app, two packages that need different versions of a third each load their own", () => {
  const root = scratch("stage-dependencies-");
  const from = join(root, "from", "node_modules");
  writePackage(join(from, "parser"), "parser", "1.0.0", { entities: "^8.0.0", utils: "^4.0.0" });
  writePackage(join(from, "entities"), "entities", "8.1.0");
  writePackage(join(from, "utils"), "utils", "4.1.0", { "@acme/serializer": "^3.0.0" });
  writePackage(join(from, "@acme/serializer"), "@acme/serializer", "3.2.0", { entities: "^9.0.0" });
  writePackage(join(from, "@acme/serializer/node_modules/entities"), "entities", "9.0.0");

  const stage = join(root, "stage");
  stageRuntimeDependencies(join(dirname(from), "main.cjs"), ["parser"], join(stage, "node_modules"));

  assert.deepEqual(createRequire(join(stage, "main.cjs"))("parser"), {
    version: "1.0.0",
    entities: { version: "8.1.0" },
    utils: { version: "4.1.0", "@acme/serializer": { version: "3.2.0", entities: { version: "9.0.0" } } },
  });
});
