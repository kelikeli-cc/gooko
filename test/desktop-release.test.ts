import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { parseVersion } from "../src/shared/version.ts";
import { scratch } from "./helpers.ts";

type Tag = { tag: string; version: string; prerelease: boolean };
type Titled = { tagName: string; name: string; isDraft?: boolean };
type Ports = { git?(...args: string[]): string; gh?(...args: string[]): string; pkg?: object; notesFile?(version: string): object | undefined };
const plan: {
  BUILD_BASE: number;
  releaseTag(tag: string): Tag | undefined;
  releaseBuild(runNumber: string | number): number;
  titleRelease(title: string | undefined): { version: string; build: number } | undefined;
  checkBuildAbove(build: number, releases: Titled[], tag: string): void;
  makesLatest(release: { version: string; build: number }, latestTitle: string | undefined): boolean;
  releaseArgs(release: { tag: string; title: string; notesFile: string; files: string[]; prerelease: boolean; latest: boolean }): {
    create: string[];
    publish: string[];
  };
  plan(env: Record<string, string>, ports: Ports): { tag: string; version: string; build: string; prerelease: string };
} = await import(new URL("../scripts/desktop-release.mjs", import.meta.url).href);
const notesModule: {
  RELEASE_NOTES_DIR: string;
  parseNotesFile(text: string): { notes: string; notesZh: string };
  releaseNotesFile(version: string, dir?: string): { en: string; zh: string } | undefined;
} = await import(new URL("../scripts/release-notes.mjs", import.meta.url).href);
const { desktopReleaseId }: { desktopReleaseId(pkg: object, env: Record<string, string>): { version: string; build: number } } = await import(
  new URL("../apps/desktop/scripts/release-id.mjs", import.meta.url).href
);

test("a release tag is v1.2.3 or v1.2.3-beta.N; the tags published before the workflow are neither", () => {
  assert.deepEqual(plan.releaseTag("v0.2.0"), { tag: "v0.2.0", version: "0.2.0", prerelease: false });
  assert.deepEqual(plan.releaseTag("v0.2.0-beta.12"), { tag: "v0.2.0-beta.12", version: "0.2.0-beta.12", prerelease: true });
  for (const name of [
    "v0.1.1-203",
    "v0.1.0-202",
    "0.2.0",
    "v0.2",
    "v01.2.0",
    "v0.2.0-beta.0",
    "v0.2.0-beta.01",
    "v0.2.0-rc.1",
    "v0.2.0-beta",
    "v0.2.0+5",
    "v0.2.0 ",
  ]) {
    assert.equal(plan.releaseTag(name), undefined, name);
  }
});

test("a release's build is the base plus the run: above 0.1.1's, the same on a re-run", () => {
  assert.equal(plan.BUILD_BASE, 203);
  assert.equal(plan.releaseBuild("1"), 204);
  assert.equal(plan.releaseBuild(17), 220);
  for (const bad of ["0", "", "-1", "1.5", "x"]) assert.throws(() => plan.releaseBuild(bad), /not a run number/, bad);
});

test("the build must be above every release's but a draft of its own tag", () => {
  const releases = [
    { tagName: "v0.1.1-203", name: "Gooko 0.1.1 (203)" },
    { tagName: "v0.2.0-beta.1", name: "Gooko 0.2.0-beta.1 (206)", isDraft: true },
    { tagName: "notes", name: "Some other release" },
  ];
  assert.doesNotThrow(() => plan.checkBuildAbove(207, releases, "v0.2.0-beta.2"));
  assert.throws(() => plan.checkBuildAbove(206, releases, "v0.2.0-beta.2"), /not above v0\.2\.0-beta\.1's \(206\)/);
  assert.throws(() => plan.checkBuildAbove(204, releases, "v0.2.0"), /not above/);
  // A re-run of the run that left that draft.
  assert.doesNotThrow(() => plan.checkBuildAbove(206, releases, "v0.2.0-beta.1"));
  assert.deepEqual(plan.titleRelease("Gooko 0.2.0-beta.1 (206)"), { version: "0.2.0-beta.1", build: 206 });
  // Published, its own tag counts too.
  const published = releases.map((release) => ({ ...release, isDraft: false }));
  assert.throws(() => plan.checkBuildAbove(206, published, "v0.2.0-beta.1"), /not above/);
});

test("only a release newer than the latest becomes the latest; a prerelease never does", () => {
  const latest = "Gooko 0.2.0 (210)";
  assert.equal(plan.makesLatest({ version: "0.2.1", build: 211 }, latest), true);
  assert.equal(plan.makesLatest({ version: "0.3.0", build: 211 }, latest), true);
  // A fix of the line before, built later: the feed stays on 0.2.0.
  assert.equal(plan.makesLatest({ version: "0.1.2", build: 212 }, latest), false);
  assert.equal(plan.makesLatest({ version: "0.3.0-beta.1", build: 213 }, latest), false);
  assert.equal(plan.makesLatest({ version: "0.3.0-beta.1", build: 213 }, undefined), false);
  assert.equal(plan.makesLatest({ version: "0.2.1", build: 211 }, undefined), true);
  assert.throws(() => plan.makesLatest({ version: "0.2.1", build: 211 }, "Gooko"), /not "Gooko <version> \(<build>\)"/);
  assert.throws(() => plan.makesLatest({ version: "0.2", build: 211 }, undefined), /not a version/);
});

test("gh is told outright: a draft on the pushed tag, then published, a beta as a prerelease and never the latest", () => {
  const release = { tag: "v0.2.0-beta.1", title: "Gooko 0.2.0-beta.1 (206)", notesFile: "/n.md", files: ["/a.zip"], prerelease: true, latest: true };
  const beta = plan.releaseArgs(release);
  assert.deepEqual(beta.create, [
    "release",
    "create",
    "v0.2.0-beta.1",
    "/a.zip",
    "--draft",
    "--verify-tag",
    "--title",
    "Gooko 0.2.0-beta.1 (206)",
    "--notes-file",
    "/n.md",
    "--prerelease=true",
  ]);
  assert.deepEqual(beta.publish.slice(-3), ["--prerelease=true", "--draft=false", "--latest=false"]);
  const stable = plan.releaseArgs({ ...release, tag: "v0.2.0", prerelease: false });
  assert.deepEqual(stable.publish.slice(-3), ["--prerelease=false", "--draft=false", "--latest=true"]);
  assert.equal(plan.releaseArgs({ ...release, prerelease: false, latest: false }).publish.at(-1), "--latest=false");
});

test("a notes file is an English and a Chinese section, checked as release notes are", () => {
  const ok = "## English\n\n- Faster.\n\n## 简体中文\n\n- 更快。\n";
  assert.deepEqual(notesModule.parseNotesFile(ok), { notes: "- Faster.", notesZh: "- 更快。" });
  for (const bad of ["- Faster.\n", `Intro\n${ok}`, "## 简体中文\n\n- 更快。\n\n## English\n\n- Faster.\n", `${ok}\n## Extra\n\nmore\n`]) {
    assert.throws(() => notesModule.parseNotesFile(bad), /two sections/);
  }
  const dir = scratch("release-notes");
  assert.equal(notesModule.releaseNotesFile("9.9.9", dir), undefined);
  writeFileSync(join(dir, "9.9.9.md"), ok);
  assert.deepEqual(notesModule.releaseNotesFile("9.9.9", dir), { en: "- Faster.", zh: "- 更快。" });
  writeFileSync(join(dir, "9.9.9.md"), "## English\n\n- It's faster.\n\n## 简体中文\n\n- 更快。\n");
  assert.throws(() => notesModule.releaseNotesFile("9.9.9", dir), /9\.9\.9\.md: English release notes must use typographic apostrophe/);
  writeFileSync(join(dir, "9.9.9.md"), "## English\n\n\n## 简体中文\n\n- 更快。\n");
  assert.throws(() => notesModule.releaseNotesFile("9.9.9", dir), /both languages/);
});

test("every file in docs/releases is a release's notes, named for its version", () => {
  const files = readdirSync(notesModule.RELEASE_NOTES_DIR).filter((name) => name !== "README.md");
  assert.ok(files.includes("0.1.1.md"));
  for (const file of files) {
    const version = file.replace(/\.md$/, "");
    assert.ok(file.endsWith(".md") && plan.releaseTag(`v${version}`), `${file}: not <version>.md (1.2.3.md, 1.2.3-beta.4.md)`);
    assert.ok(notesModule.releaseNotesFile(version));
  }
});

test("a build's version is the package's, or a prerelease of it named by the release; its build the release's", () => {
  const pkg = { version: "0.2.0", gookoBuild: 203 };
  assert.deepEqual(desktopReleaseId(pkg, {}), { version: "0.2.0", build: 203 });
  assert.deepEqual(desktopReleaseId(pkg, { GOOKO_VERSION: "0.2.0-beta.3", GOOKO_BUILD: "230" }), { version: "0.2.0-beta.3", build: 230 });
  assert.deepEqual(desktopReleaseId({ version: "0.2.0" }, {}), { version: "0.2.0", build: 1 });
  for (const version of ["0.2.1", "0.1.0", "0.2.0+5", "0.2", "0.2.0-01"]) {
    assert.throws(() => desktopReleaseId(pkg, { GOOKO_VERSION: version }), /is not 0\.2\.0/, version);
  }
  assert.throws(() => desktopReleaseId({ version: "0.2.0-beta.1" }, {}), /version is X\.Y\.Z/);
  for (const build of ["0", "1.5", "x", "-3", "1e3", "9999999999"]) {
    assert.throws(() => desktopReleaseId(pkg, { GOOKO_BUILD: build }), /not a build number/, build);
  }
  assert.ok(parseVersion(JSON.parse(readFileSync(new URL("../apps/desktop/package.json", import.meta.url), "utf8")).version));
});

test("desktop:publish publishes only a tag, of this version, with the repository's notes", () => {
  const publish = (...args: string[]) => {
    try {
      // --skip-build: a check that let one through would not start a build here.
      execFileSync(process.execPath, ["scripts/desktop-publish.mjs", "--skip-build", ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, GOOKO_VERSION: "", GOOKO_BUILD: "" },
        timeout: 30_000,
      });
      return "";
    } catch (error) {
      return String((error as { stderr?: string }).stderr);
    }
  };
  const version = JSON.parse(readFileSync(new URL("../apps/desktop/package.json", import.meta.url), "utf8")).version as string;
  assert.match(publish("--github", "--dry-run"), /--github needs --tag/);
  assert.match(publish("--github", "--tag", "v0.1.1-203", "--dry-run"), /not a release tag/);
  assert.match(publish("--github", "--tag", "v99.0.0", "--dry-run"), /is not this build's version/);
  assert.match(publish("--github", "--tag", `v${version}`, "--notes", "Other", "--notes-zh", "别的", "--dry-run"), /takes its notes from docs\/releases/);
});

test("the plan: a pushed tag of this version, its notes, on main, CI passed, a new build; a rehearsal needs less", () => {
  const head = "a".repeat(40);
  type Over = { tagged?: string; branches?: string; ci?: string; status?: string; releases?: Titled[]; notes?: boolean };
  const make = (over: Over = {}) => {
    const calls: string[] = [];
    const ports: Ports = {
      pkg: { version: "0.2.0" },
      notesFile: () => (over.notes === false ? undefined : { en: "x", zh: "y" }),
      git: (...args) => {
        calls.push(`git ${args.join(" ")}`);
        if (args[0] === "status") return over.status ?? "";
        if (args.includes("--verify")) return over.tagged ?? head;
        if (args[0] === "rev-parse") return head;
        if (args[0] === "branch") return over.branches ?? "origin/main\norigin/feature";
        throw new Error(`unexpected git ${args.join(" ")}`);
      },
      gh: (...args) => {
        calls.push(`gh ${args.join(" ")}`);
        if (args[0] === "release") return JSON.stringify(over.releases ?? [{ tagName: "v0.1.1-203", name: "Gooko 0.1.1 (203)", isDraft: false }]);
        if (args[0] === "api") return over.ci ?? "1";
        throw new Error(`unexpected gh ${args.join(" ")}`);
      },
    };
    return { ports, calls };
  };
  const env = { TAG: "v0.2.0-beta.2", RUN_NUMBER: "5", GITHUB_REPOSITORY: "acme/app", REHEARSAL: "0" };
  const ok = make();
  assert.deepEqual(plan.plan(env, ok.ports), { tag: "v0.2.0-beta.2", version: "0.2.0-beta.2", build: "208", prerelease: "true" });
  assert.ok(ok.calls.some((call) => call.includes("check-runs?check_name=CI%20result")));

  const fails = (over: Over, pattern: RegExp, overEnv: Record<string, string> = {}) =>
    assert.throws(() => plan.plan({ ...env, ...overEnv }, make(over).ports), pattern);
  fails({}, /is not a release of 0\.2\.0/, { TAG: "v0.3.0" });
  fails({}, /not a release tag/, { TAG: "" });
  fails({ notes: false }, /docs\/releases\/0\.2\.0-beta\.2\.md is missing/);
  fails({ tagged: "b".repeat(40) }, /is not the commit checked out/);
  fails({ branches: "origin/feature" }, /neither main nor a release\/ branch/);
  assert.doesNotThrow(() => plan.plan(env, make({ branches: "origin/release/0.2" }).ports));
  fails({ ci: "0" }, /CI has not passed/);
  fails({ status: " M package.json" }, /the checkout has changes/);
  fails({ releases: [{ tagName: "v0.2.0-beta.1", name: "Gooko 0.2.0-beta.1 (208)", isDraft: false }] }, /not above v0\.2\.0-beta\.1's/);
  fails({ releases: [{ tagName: "v0.2.0-beta.2", name: "Gooko 0.2.0-beta.2 (207)", isDraft: false }] }, /published already/);
  // A broken-off run's draft of this tag: picked up.
  assert.doesNotThrow(() => plan.plan(env, make({ releases: [{ tagName: "v0.2.0-beta.2", name: "Gooko 0.2.0-beta.2 (208)", isDraft: true }] }).ports));

  // A rehearsal: the version's tag by default, no notes, nothing of git's or CI's asked but HEAD.
  const rehearsal = make({ notes: false, tagged: "", branches: "", ci: "0", status: " M x" });
  assert.deepEqual(plan.plan({ ...env, TAG: "", REHEARSAL: "1" }, rehearsal.ports), { tag: "v0.2.0", version: "0.2.0", build: "208", prerelease: "false" });
  assert.deepEqual(
    rehearsal.calls.filter((call) => !call.startsWith("gh release list")),
    ["git rev-parse HEAD"],
  );
});
