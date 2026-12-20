// A published migration is never changed (docs/releases/README.md, "Migrations"). A database that ran one is at its
// version for good: a changed one would leave databases that ran the old one and databases that run the new one at
// the same version with different schemas. So against every release tag (v*):
//
// - Each file of src/migrations/ that a release up to HEAD's version has (HEAD's own, the ones before it, a fix of an
//   older line: their databases update to what HEAD becomes), above HEAD's BASELINE, is at HEAD with the same content
//   (its blob). Of a newer release (main's, seen from a release/ branch), HEAD only may not have one otherwise.
// - HEAD's BASELINE is at most the schema version of the newest release (not a prerelease) up to HEAD's version: the
//   people on it can update.
//
//   node scripts/guard-migrations.mjs        (part of `pnpm check`; in CI, where the tags are fetched)
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compareReleases } from "../src/shared/version.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const MIGRATIONS_DIR = "src/migrations";
const STORE_MIGRATIONS = "src/store-migrations.ts";
/** `NNN-name.ts`: its version, then what it does. */
export const MIGRATION_FILE = /^(\d{3,})-[a-z0-9-]+\.ts$/;

/** The version a migration file's name gives; undefined for any other file. */
export function migrationVersion(name) {
  const match = MIGRATION_FILE.exec(name);
  return match ? Number(match[1]) : undefined;
}

/** BASELINE in a store-migrations.ts's text. */
export function baselineOf(text) {
  const match = /^const BASELINE = (\d+);$/m.exec(text);
  if (!match) throw new Error(`${STORE_MIGRATIONS} has no "const BASELINE = <n>;"`);
  return Number(match[1]);
}

/** A tree's schema version: the newest migration file's, else its BASELINE. */
export function schemaOf(tree) {
  return Math.max(tree.baseline, ...Object.keys(tree.files).map((name) => migrationVersion(name) ?? 0));
}

/**
 * What breaks the rules above. `head` and each tag: `{ baseline, files }` (file name → blob); a tag also has `tag`,
 * `stable` (not a prerelease) and `older` (its version is at most HEAD's: its databases update to HEAD). Returns the
 * messages, none when all is well.
 */
export function migrationViolations(head, tags) {
  const out = [];
  for (const tag of tags) {
    for (const [name, blob] of Object.entries(tag.files)) {
      const version = migrationVersion(name);
      if (version === undefined || version <= head.baseline) continue;
      if (!(name in head.files)) {
        if (tag.older) {
          out.push(
            `${MIGRATIONS_DIR}/${name} was published in ${tag.tag} and is gone: a published migration stays as it is (if ${tag.tag}'s release was refused, delete its tag: docs/releases/README.md, "Migrations")`,
          );
        }
      } else if (head.files[name] !== blob)
        out.push(`${MIGRATIONS_DIR}/${name} was published in ${tag.tag} and has changed since: a published migration stays as it is; add a new one`);
    }
  }
  // The newest release by version, not the one with the most migrations: a fix of an older line may carry one of
  // main's that the newest release has not (docs/releases/README.md), and the newest's databases are behind it.
  const releases = tags.filter((tag) => tag.stable && tag.older);
  const later = (a, b) => (compareReleases({ version: tagVersion(a.tag), build: 0 }, { version: tagVersion(b.tag), build: 0 }) ?? 0) > 0;
  const newest = releases.reduce((best, tag) => (!best || later(tag, best) ? tag : best), undefined);
  if (newest && head.baseline > schemaOf(newest)) {
    out.push(
      `BASELINE ${head.baseline} is above ${newest.tag}'s schema (${schemaOf(newest)}): its databases could not update; keep the migrations after ${schemaOf(newest)}`,
    );
  }
  return out;
}

const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** `{ baseline, files }` of a commit or tag, from git's trees and the one file it reads. */
function treeAt(ref) {
  const files = {};
  const listing = git("ls-tree", ref, `${MIGRATIONS_DIR}/`);
  for (const line of listing ? listing.split("\n") : []) {
    const [meta, path] = line.split("\t");
    files[path.slice(MIGRATIONS_DIR.length + 1)] = meta.split(" ")[2];
  }
  return { baseline: baselineOf(git("show", `${ref}:${STORE_MIGRATIONS}`)), files };
}

/** The version a release tag names: `v0.3.0-beta.1`, and `v0.1.1-203` of the releases before the workflow. */
export function tagVersion(tag) {
  return /^v(\d+\.\d+\.\d+)-\d+$/.exec(tag)?.[1] ?? tag.slice(1);
}

/**
 * Whether a release's databases update to HEAD: its version is at most HEAD's, or it is a later fix of HEAD's line
 * (main still says 0.3.0 when 0.3.1 ships from release/0.3; whatever it releases next is newer than both).
 */
export function updatesTo(tag, headVersion) {
  const version = tagVersion(tag);
  const line = (v) => /^(\d+\.\d+)\./.exec(v)?.[1];
  if (line(version) !== undefined && line(version) === line(headVersion)) return true;
  return (compareReleases({ version, build: 0 }, { version: headVersion, build: 0 }) ?? 1) <= 0;
}

/** The release tags: v1.2.3, v1.2.3-beta.4, and the v<version>-<build> of the releases before the workflow. */
const RELEASE_TAG = /^v\d+\.\d+\.\d+(?:-beta\.\d+|-\d+)?$/;

function main() {
  const names = git("tag", "--list", "v*")
    .split("\n")
    .filter((name) => RELEASE_TAG.test(name));
  if (!names.length) {
    if (process.env.CI) throw new Error("no release tags here: CI checks out with its tags (fetch-depth: 0)");
    console.log("guard-migrations: no release tags here, nothing to compare");
    return;
  }
  const head = treeAt("HEAD");
  const headVersion = JSON.parse(git("show", "HEAD:package.json")).version;
  const tags = names.map((tag) => ({ tag, stable: !tag.includes("-beta."), older: updatesTo(tag, headVersion), ...treeAt(tag) }));
  const violations = migrationViolations(head, tags);
  for (const message of violations) console.error(`✗ ${message}`);
  if (violations.length) process.exit(1);
  console.log(`guard-migrations: ok (${names.length} releases)`);
}

// Run, not imported; compared as real paths (a temp folder on macOS is behind a symlink).
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (error) {
    console.error(`guard-migrations: ${error.message}`);
    process.exit(1);
  }
}
