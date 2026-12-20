// A published migration is never changed (scripts/guard-migrations.mjs), and src/migrations/ is what MIGRATIONS holds.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIGRATIONS } from "../src/store-migrations.ts";
import { git, scratch } from "./helpers.ts";

type Tree = { baseline: number; files: Record<string, string> };
type Tag = Tree & { tag: string; stable: boolean; older: boolean };
const guard: {
  MIGRATIONS_DIR: string;
  migrationVersion(name: string): number | undefined;
  baselineOf(text: string): number;
  schemaOf(tree: Tree): number;
  migrationViolations(head: Tree, tags: Tag[]): string[];
} = await import(new URL("../scripts/guard-migrations.mjs", import.meta.url).href);

const tag = (name: string, tree: Tree, over: Partial<Tag> = {}): Tag => ({ tag: name, stable: true, older: true, ...tree, ...over });

test("a migration file's name is its version", () => {
  assert.equal(guard.migrationVersion("015-task-due.ts"), 15);
  assert.equal(guard.migrationVersion("1203-x.ts"), 1203);
  for (const name of ["15-x.ts", "015_x.ts", "015-X.ts", "015-x.js", "README.md"]) assert.equal(guard.migrationVersion(name), undefined, name);
  assert.equal(guard.baselineOf("const A = 1;\nconst BASELINE = 14;\n"), 14);
  assert.throws(() => guard.baselineOf("const BASELINE: number = 14;"), /no "const BASELINE/);
  assert.equal(guard.schemaOf({ baseline: 14, files: {} }), 14);
  assert.equal(guard.schemaOf({ baseline: 14, files: { "015-a.ts": "x", "016-b.ts": "y" } }), 16);
});

test("a published migration stays as it is: changed, removed or renamed is refused", () => {
  const published = tag("v0.3.0", { baseline: 14, files: { "015-a.ts": "blob-a", "016-b.ts": "blob-b" } });
  assert.deepEqual(guard.migrationViolations({ baseline: 14, files: { "015-a.ts": "blob-a", "016-b.ts": "blob-b", "017-c.ts": "new" } }, [published]), []);
  assert.match(
    guard.migrationViolations({ baseline: 14, files: { "015-a.ts": "edited", "016-b.ts": "blob-b" } }, [published]).join("\n"),
    /015-a\.ts was published in v0\.3\.0 and has changed/,
  );
  assert.match(
    guard.migrationViolations({ baseline: 14, files: { "016-b.ts": "blob-b" } }, [published]).join("\n"),
    /015-a\.ts was published in v0\.3\.0 and is gone/,
  );
  // From a release/ branch cut before it, main's release is newer: lacking its files is fine, having one otherwise
  // is not.
  const ahead = { ...published, older: false };
  assert.deepEqual(guard.migrationViolations({ baseline: 14, files: {} }, [ahead]), []);
  assert.match(
    guard.migrationViolations({ baseline: 14, files: { "015-a.ts": "other" } }, [ahead]).join("\n"),
    /015-a\.ts was published in v0\.3\.0 and has changed/,
  );
  // A fix of an older line, cherry-picked (so not an ancestor of main): its databases update to main's next release,
  // which keeps its migration.
  const fix = tag("v0.2.1", { baseline: 14, files: { "015-a.ts": "blob-a" } });
  assert.match(guard.migrationViolations({ baseline: 14, files: {} }, [fix]).join("\n"), /015-a\.ts was published in v0\.2\.1 and is gone/);
  // A beta's migrations ran on its testers' databases: they stay too.
  const beta = tag("v0.4.0-beta.1", { baseline: 14, files: { "015-a.ts": "blob-a", "016-b.ts": "blob-b", "017-c.ts": "blob-c" } }, { stable: false });
  assert.match(
    guard.migrationViolations({ baseline: 14, files: { "015-a.ts": "blob-a", "016-b.ts": "blob-b", "017-c.ts": "fixed" } }, [published, beta]).join("\n"),
    /017-c\.ts was published in v0\.4\.0-beta\.1/,
  );
});

test("a release's databases update to HEAD when its version is at most HEAD's, or it fixes HEAD's line", () => {
  const updatesTo = (guard as unknown as { updatesTo(tag: string, head: string): boolean }).updatesTo;
  assert.deepEqual(
    ["v0.2.0", "v0.2.1", "v0.3.0-beta.1", "v0.3.0", "v0.1.1-203", "v0.4.0-beta.1", "v0.4.0", "v1.3.0"].map((tag) => updatesTo(tag, "0.3.0")),
    [true, true, true, true, true, false, false, false],
  );
  // Main still at 0.3.0 when 0.3.1 ships from release/0.3 (it says its next version only in that release's PR): it
  // holds v0.3.1's migrations already. And a fix branch behind a newer fix of its line holds that one's.
  assert.deepEqual([updatesTo("v0.3.1", "0.3.0"), updatesTo("v0.3.2", "0.3.1"), updatesTo("v0.3.1-beta.1", "0.3.0")], [true, true, true]);
});

test("raising BASELINE retires the migrations below it, never past the newest release's schema", () => {
  const release = tag("v0.3.0", { baseline: 14, files: { "015-a.ts": "blob-a", "016-b.ts": "blob-b" } });
  // Squashed into the CREATE statements up to 16: every database of v0.3.0 is at 16, so it still opens.
  assert.deepEqual(guard.migrationViolations({ baseline: 16, files: {} }, [release]), []);
  assert.match(guard.migrationViolations({ baseline: 17, files: {} }, [release]).join("\n"), /BASELINE 17 is above v0\.3\.0's schema \(16\)/);
  // Neither a prerelease nor a release of another line holds it back.
  const beta = tag("v0.4.0-beta.1", { baseline: 14, files: {} }, { stable: false });
  const other = tag("v0.4.0", { baseline: 14, files: {} }, { older: false });
  assert.deepEqual(guard.migrationViolations({ baseline: 16, files: {} }, [release, beta, other]), []);
  // A fix of an older line that carries one of main's migrations has more of them than the newest release: the newest
  // by version is the one its databases' schema holds BASELINE to.
  const newer = tag("v0.4.0", { baseline: 14, files: {} });
  const fix = tag("v0.3.1", { baseline: 14, files: { "015-a.ts": "blob-a" } });
  assert.match(guard.migrationViolations({ baseline: 15, files: {} }, [newer, fix]).join("\n"), /BASELINE 15 is above v0\.4\.0's schema \(14\)/);
});

test("src/migrations is what MIGRATIONS holds, in order, each its file's version", async () => {
  const dir = join(import.meta.dirname, "..", guard.MIGRATIONS_DIR);
  const files = existsSync(dir) ? readdirSync(dir).sort() : [];
  for (const name of files) assert.ok(guard.migrationVersion(name) !== undefined, `${name}: not <NNN>-<what>.ts`);
  const fromFiles = [];
  for (const name of files) {
    const module = (await import(pathToFileURL(join(dir, name)).href)) as { migration: (typeof MIGRATIONS)[number] };
    assert.equal(module.migration.version, guard.migrationVersion(name), name);
    fromFiles.push(module.migration);
  }
  assert.deepEqual(MIGRATIONS, fromFiles);
  // One after another from BASELINE.
  const baseline = guard.baselineOf(readFileSync(join(import.meta.dirname, "..", "src", "store-migrations.ts"), "utf8"));
  assert.deepEqual(
    MIGRATIONS.map((migration) => migration.version),
    MIGRATIONS.map((_, i) => baseline + i + 1),
  );
});

test("in a real repository: a migration a tag has, edited afterwards, fails the check", () => {
  const root = scratch("guard-migrations");
  const repo = join(root, "repo");
  mkdirSync(join(repo, "scripts"), { recursive: true });
  mkdirSync(join(repo, "src", "migrations"), { recursive: true });
  mkdirSync(join(repo, "src", "shared"), { recursive: true });
  copyFileSync(fileURLToPath(new URL("../scripts/guard-migrations.mjs", import.meta.url)), join(repo, "scripts", "guard-migrations.mjs"));
  copyFileSync(fileURLToPath(new URL("../src/shared/version.ts", import.meta.url)), join(repo, "src", "shared", "version.ts"));
  const version = (v: string) => writeFileSync(join(repo, "package.json"), `${JSON.stringify({ version: v })}\n`);
  version("0.3.0");
  writeFileSync(join(repo, "src", "store-migrations.ts"), "const BASELINE = 14;\n");
  writeFileSync(join(repo, "src", "migrations", "015-a.ts"), "export const migration = 1;\n");
  git(root, "init", "-q", "-b", "main", repo);
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "0.3.0");
  git(repo, "tag", "v0.3.0");
  const check = () =>
    spawnSync(process.execPath, [join(repo, "scripts", "guard-migrations.mjs")], { cwd: repo, encoding: "utf8", env: { ...process.env, CI: "" } });
  assert.equal(check().status, 0, check().stderr);
  // Edited and committed.
  writeFileSync(join(repo, "src", "migrations", "015-a.ts"), "export const migration = 2;\n");
  git(repo, "commit", "-qam", "edit");
  const edited = check();
  assert.equal(edited.status, 1, edited.stdout + edited.stderr);
  assert.match(edited.stderr, /015-a\.ts was published in v0\.3\.0 and has changed/);
  // A new one instead: fine.
  git(repo, "reset", "-q", "--hard", "v0.3.0");
  version("0.4.0");
  writeFileSync(join(repo, "src", "migrations", "016-b.ts"), "export const migration = 3;\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "add");
  git(repo, "tag", "v0.4.0");
  assert.equal(check().status, 0);
  // A fix of v0.3.0 on its own branch: v0.4.0's 016 is not there, and need not be.
  git(repo, "switch", "-q", "-c", "release/0.3", "v0.3.0");
  version("0.3.1");
  git(repo, "commit", "-qam", "fix");
  git(repo, "tag", "v0.3.1");
  assert.equal(check().status, 0, check().stderr);
  // Back on main, which never had that fix's commit: dropping the migration v0.3.1 published is refused.
  git(repo, "switch", "-q", "main");
  git(repo, "rm", "-q", "src/migrations/015-a.ts");
  git(repo, "commit", "-qm", "drop");
  const dropped = check();
  assert.equal(dropped.status, 1);
  assert.match(dropped.stderr, /015-a\.ts was published in v0\.3\.0 and is gone/);
  assert.match(dropped.stderr, /015-a\.ts was published in v0\.3\.1 and is gone/);
});
