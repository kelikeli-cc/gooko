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
  checkRemoteTag(repo: string, tag: string, commit: string, gh: (...args: string[]) => string): void;
  remoteTagCommit(repo: string, tag: string, gh: (...args: string[]) => string): string | undefined;
  betaPointer(repo: string, gh: (...args: string[]) => string): { version?: string; build?: number } | undefined;
  betaPointerCalls(options: {
    release: { version: string; build: number };
    pointed: { version?: string; build?: number } | undefined;
    manifest: string;
    head: string;
  }): string[][];
} = await import(new URL("../scripts/desktop-release.mjs", import.meta.url).href);
const passed: {
  CI_JOBS: string[];
  CI_PLANNED_STEPS: Record<string, [string, string][]>;
  ciPassed(options: {
    repo: string;
    head: string;
    gitRun(...args: string[]): string;
    ghRun(...args: string[]): string;
    ciJobs(base: string): Record<"ios" | "macos_tests" | "desktop_app", boolean>;
  }): string;
} = await import(new URL("../scripts/ci-passed.mjs", import.meta.url).href);
const notesModule: {
  RELEASE_NOTES_DIR: string;
  parseNotesFile(text: string): { en: string; zh: string };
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
  assert.deepEqual(notesModule.parseNotesFile(ok), { en: "- Faster.", zh: "- 更快。" });
  for (const bad of ["- Faster.\n", `Intro\n${ok}`, "## 简体中文\n\n- 更快。\n\n## English\n\n- Faster.\n", `${ok}\n## Extra\n\nmore\n`, `# Gooko\n\n${ok}`]) {
    assert.throws(() => notesModule.parseNotesFile(bad), /two sections/);
  }
  const dir = scratch("release-notes");
  assert.equal(notesModule.releaseNotesFile("9.9.9", dir), undefined);
  writeFileSync(join(dir, "9.9.9.md"), ok);
  assert.deepEqual(notesModule.releaseNotesFile("9.9.9", dir), { en: "- Faster.", zh: "- 更快。" });
  writeFileSync(join(dir, "9.9.9.md"), "## English\n\n- It's faster.\n\n## 简体中文\n\n- 更快。\n");
  assert.throws(() => notesModule.releaseNotesFile("9.9.9", dir), /9\.9\.9\.md: use the typographic apostrophe/);
  writeFileSync(join(dir, "9.9.9.md"), "## English\n\n\n## 简体中文\n\n- 更快。\n");
  assert.throws(() => notesModule.releaseNotesFile("9.9.9", dir), /both languages/);
  writeFileSync(join(dir, "9.9.9.md"), `## English\n\n- ${"a".repeat(4001)}\n\n## 简体中文\n\n- 更快。\n`);
  assert.throws(() => notesModule.releaseNotesFile("9.9.9", dir), /limited to 4000/);
});

const EXAMPLE = `## English

Added memory controls and reply language in Settings, and fixed PR follow-up across sessions.

### New
- **Memory & reply language:** Turn memory on or off and choose your assistant’s reply language in Settings → General.

### Fixed
- **PR follow-up:** Unfollowing one PR no longer stops following the others in the same session.

### Update notes
- **Host Mac:** Updating Gooko on your host Mac also updates its background server.

## 简体中文

在「设置 → 通用」新增了记忆开关与回复语言设置，并修复了跨会话跟进 PR 的问题。

### 新增
- **记忆与回复语言**：可在「设置 → 通用」中开关记忆，并指定助手的回复语言。

### 修复
- **PR 跟进**：取消跟进单个 PR 时不再停止跟进同一会话里的其他 PR。

### 更新须知
- **主机 Mac**：在主机 Mac 上更新 Gooko 时，后台服务也会随之更新。
`;

test("docs/releases/README.md's example is notes the check takes", () => {
  const readme = readFileSync(join(notesModule.RELEASE_NOTES_DIR, "README.md"), "utf8");
  const example = /```markdown\n([\s\S]*?)\n```/.exec(readme)?.[1];
  assert.ok(example);
  assert.doesNotThrow(() => notesModule.parseNotesFile(example));
  assert.equal(example, EXAMPLE.trim());
});

test("notes are a Markdown subset: paragraphs, ### groups of both languages, flat - lists, **bold** and `code`", () => {
  const parsed = notesModule.parseNotesFile(EXAMPLE);
  assert.match(parsed.en, /^Added memory controls[\s\S]*background server\.$/);
  assert.match(parsed.zh, /^在「设置 → 通用」[\s\S]*随之更新。$/);
  // Commands and tools in code; a straight apostrophe inside code is the command's own.
  assert.doesNotThrow(() =>
    notesModule.parseNotesFile("## English\n\n- Works with `cua-driver 0.78` and `echo 'hi'`.\n\n## 简体中文\n\n- 适配 `cua-driver 0.78`。\n"),
  );

  const both = (en: string, zh: string) => `## English\n\n${en}\n\n## 简体中文\n\n${zh}\n`;
  const rejects = (en: string, zh: string, pattern: RegExp) => assert.throws(() => notesModule.parseNotesFile(both(en, zh)), pattern, `${en} / ${zh}`);
  // Outside the subset.
  rejects("- See [the docs](https://example.com).", "- 见文档。", /not link/);
  rejects("- <b>New</b> menu.", "- 新菜单。", /not html/);
  rejects("![shot](a.png)", "- 新菜单。", /not image/);
  rejects("- A *new* menu.", "- 新菜单。", /not emphasis/);
  rejects("```\ncode\n```", "- 新菜单。", /not code/);
  rejects("> Quoted.", "- 新菜单。", /not blockquote/);
  rejects("1. First.", "- 新菜单。", /not numbered/);
  rejects("- Menu:\n  - nested.", "- 菜单。", /one paragraph/);
  rejects("| a | b |\n| - | - |\n| 1 | 2 |", "- 新菜单。", /no tables/);
  rejects("- ~~Old~~ menu.", "- 新菜单。", /does not close/);
  rejects("#### Small", "- 新菜单。", /group heading is ###/);
  // Groups: from the list, both languages alike, none empty or twice.
  rejects("### Changes\n- A menu.", "### 新增\n- 菜单。", /group heading is ### and one of New, Improved, Fixed, Update notes, as plain text: ### Changes/);
  rejects("### New\n- A menu.", "### 修复\n- 菜单。", /Chinese groups match the English ones/);
  rejects("### New\n- A menu.\n\n### Fixed\n- A crash.", "### 修复\n- 崩溃。\n\n### 新增\n- 菜单。", /same order/);
  rejects("### New\n- A menu.", "- 菜单。", /Chinese groups match/);
  rejects("### New\n\n### Fixed\n- A crash.", "### 新增\n\n### 修复\n- 崩溃。", /group New is empty/);
  rejects("### Fixed\n- A crash.\n\n### Fixed\n- Another.", "### 修复\n- 崩溃。", /there twice/);
  rejects("- A crash.\n\n### Fixed", "- 崩溃。\n\n### 修复", /group Fixed is empty/);
  // Words: checked in text, item by item.
  rejects("- Bug fixes and improvements.", "- 新菜单。", /not filler/);
  rejects("- A new menu.\n- Minor fixes.", "- 新菜单。", /not filler/);
  rejects("- A new menu.", "- 新菜单。\n- 修复了一些已知问题。", /not filler/);
  rejects("- Seamlessly faster.", "- 更快。", /no hype/);
  rejects("- Faster IPC.", "- 更快。", /words of the code/);
  rejects("- Faster `src/server.ts`.", "- 更快。", /no source paths/);
  rejects('- The "Settings" page.', "- 设置页。", /curly quotes/);
  // In Chinese the colon goes after the bold: inside it, CommonMark on GitHub leaves the ** as they are.
  rejects("- **Menu:** New.", "- **菜单：**新的。", /colon goes after the bold/);
  rejects("- **Menu:** New.", "- **菜单：** 新的。", /punctuation goes after the bold/);
  // One spelling for each form, as the desktop app reads it.
  rejects("- __Menu:__ New.", "- 菜单。", /bold is \*\*…\*\*/);
  rejects("+ A menu.", "- 菜单。", /starts with "- "/);
  rejects("* A menu.", "- 菜单。", /starts with "- "/);
  rejects("- A menu.\n\n- A crash.", "- 菜单。", /no blank lines between/);
  rejects("- [ ] A menu.", "- 菜单。", /no task boxes/);
  rejects("### *New*\n- A menu.", "### 新增\n- 菜单。", /as plain text/);
  rejects("### `New`\n- A menu.", "### 新增\n- 菜单。", /as plain text/);
  rejects("New\n---\n- A menu.", "- 菜单。", /two sections/);
  rejects("- Run ``a `b` c``.", "- 菜单。", /one backtick on each side/);
  rejects("- Run ` a `.", "- 菜单。", /one backtick on each side/);
  rejects("- A foo\\_bar menu.", "- 菜单。", /no escapes or entities/);
  rejects("- Fish &amp; chips.", "- 菜单。", /no escapes or entities/);
  rejects("- A ~small~ menu.", "- 菜单。", /does not close/);
  rejects("- Fixed in #123.", "- 菜单。", /no issue or PR numbers/);
  // GitHub's own extensions: a table without outer pipes, a bare link, an address.
  rejects("Feature | Behavior\n--- | ---\nMemory | Optional", "- 菜单。", /no tables/);
  rejects("- See https://example.com/setup.", "- 菜单。", /no links or addresses/);
  rejects("- See www.example.com.", "- 菜单。", /no links or addresses/);
  rejects("- Write to help@example.com.", "- 菜单。", /no links or addresses/);
  rejects("- The preview opens at http://localhost:5173.", "- 菜单。", /no links or addresses/);
  rejects("- See https://bücher.example/help.", "- 菜单。", /no links or addresses/);
  rejects("- See www._dev.example.com.", "- 菜单。", /no links or addresses/);
  rejects("- Write to help@mail_hub.example.", "- 菜单。", /no links or addresses/);
  rejects("- 菜单。", "- 见 https://例子.测试/帮助。", /no links or addresses/);
  // A scheme alone links nowhere, on GitHub either.
  assert.doesNotThrow(() => notesModule.parseNotesFile(both("- The address field adds https:// by itself.", "- 地址栏会自动加上 https://。")));
  // A bold anchor wrapped onto the next line is one anchor, in the check as in the app.
  assert.doesNotThrow(() => notesModule.parseNotesFile(both("- **Memory and\n  reply language:** Choose a language.", "- **记忆与\n  回复语言**：可以选择。")));
  // What CommonMark joins, the app joins too: an item's next line, written flush or indented.
  assert.doesNotThrow(() => notesModule.parseNotesFile(both("- A menu\nthat wraps.\n- And\n  another.", "- 菜单。")));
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
  type Over = {
    tagged?: string;
    remote?: string;
    branches?: string;
    ci?: string;
    status?: string;
    releases?: Titled[];
    notes?: boolean;
    trees?: Record<string, string>;
    merged?: string;
  };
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
        if (args[0] === "ls-tree") return over.trees?.[args[1]!] ?? "";
        if (args[0] === "tag") return over.merged ?? "";
        throw new Error(`unexpected git ${args.join(" ")}`);
      },
      gh: (...args) => {
        calls.push(`gh ${args.join(" ")}`);
        if (args[0] === "release") return JSON.stringify(over.releases ?? [{ tagName: "v0.1.1-203", name: "Gooko 0.1.1 (203)", isDraft: false }]);
        if (args[0] === "api" && args[1]?.includes("/git/ref/tags/")) {
          return JSON.stringify({ ref: `refs/tags/${args[1].split("/git/ref/tags/")[1]}`, object: { type: "commit", sha: over.remote ?? head } });
        }
        // The commit's "CI result": passed ("1"), or none yet and no pull request to go by ("0").
        if (args[0] === "api" && args[1]?.includes("/check-runs")) return over.ci === "0" ? "[]" : '[{"status":"completed","conclusion":"success"}]';
        if (args[0] === "api" && args[1]?.endsWith("/pulls")) return "[]";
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
  fails({ remote: "c".repeat(40) }, /on GitHub is ccccccccc, not aaaaaaaaa/);
  fails({ branches: "origin/feature" }, /neither main nor a release\/ branch/);
  assert.doesNotThrow(() => plan.plan(env, make({ branches: "origin/release/0.2" }).ports));
  // A fix on a release/ branch: the migrations main has, as main has them, and no others.
  const m15 = "100644 blob aaa\tsrc/migrations/015-a.ts";
  // Its branch has v0.1.1 and v0.2.0 published, and a v0.2.1 whose release was refused.
  const fix = (headTree: string, mainTree: string, baseTree?: string, refused = "") =>
    make({
      branches: "origin/release/0.2",
      merged: "v0.1.1\nv0.2.0\nv0.2.1",
      releases: [
        { tagName: "v0.1.1", name: "Gooko 0.1.1 (203)", isDraft: false },
        { tagName: "v0.2.0", name: "Gooko 0.2.0 (206)", isDraft: false },
      ],
      trees: { [head]: headTree, "origin/main": mainTree, "v0.2.0": baseTree ?? "", "v0.1.1": "", "v0.2.1": refused },
    }).ports;
  assert.doesNotThrow(() => plan.plan(env, fix(m15, `${m15}\n100644 blob bbb\tsrc/migrations/016-b.ts`)));
  assert.throws(() => plan.plan(env, fix(`${m15}\n100644 blob ccc\tsrc/migrations/016-fix.ts`, m15)), /migrations main lacks \(src\/migrations\/016-fix\.ts\)/);
  assert.throws(() => plan.plan(env, fix("100644 blob changed\tsrc/migrations/015-a.ts", m15)), /migrations main lacks \(src\/migrations\/015-a\.ts\)/);
  // Main squashed 015 into its BASELINE: the fix still has it from its release. A new name at that version, though,
  // is the fix's own.
  assert.doesNotThrow(() => plan.plan(env, fix(m15, "", m15)));
  assert.throws(() => plan.plan(env, fix("100644 blob ddd\tsrc/migrations/015-other.ts", "", m15)), /migrations main lacks \(src\/migrations\/015-other\.ts\)/);
  // A tag on the branch whose release was refused (it brought that migration) is not where the fix started.
  const own = `${m15}\n100644 blob eee\tsrc/migrations/016-fix.ts`;
  assert.throws(() => plan.plan(env, fix(own, m15, m15, own)), /migrations main lacks \(src\/migrations\/016-fix\.ts\)/);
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

test("the tag on GitHub is peeled to its commit; a missing one is undefined", () => {
  const commit = "d".repeat(40);
  const gh = (...args: string[]) => {
    if (args[1] === "repos/acme/app/git/ref/tags/v0.2.0") return JSON.stringify({ ref: "refs/tags/v0.2.0", object: { type: "tag", sha: "t1" } });
    if (args[1] === "repos/acme/app/git/tags/t1") return JSON.stringify({ object: { type: "commit", sha: commit } });
    throw Object.assign(new Error("gh: Not Found (HTTP 404)"), { stderr: "gh: Not Found (HTTP 404)" });
  };
  assert.equal(plan.remoteTagCommit("acme/app", "v0.2.0", gh), commit);
  assert.equal(plan.remoteTagCommit("acme/app", "v0.2.1", gh), undefined);
  assert.doesNotThrow(() => plan.checkRemoteTag("acme/app", "v0.2.0", commit, gh));
  assert.throws(() => plan.checkRemoteTag("acme/app", "v0.2.0", "e".repeat(40), gh), /v0\.2\.0 on GitHub is ddddddddd, not eeeeeeeee/);
  assert.throws(() => plan.checkRemoteTag("acme/app", "v0.2.1", commit, gh), /v0\.2\.1 on GitHub is gone/);
  // GitHub lists the tags that start with the name when there is none of it.
  const prefix = () => JSON.stringify([{ ref: "refs/tags/v0.2.0-beta.1", object: { type: "commit", sha: commit } }]);
  assert.equal(plan.remoteTagCommit("acme/app", "v0.2.0", prefix), undefined);
  // Anything but a missing tag is not an answer.
  const down = () => {
    throw Object.assign(new Error("gh: Server Error (HTTP 500)"), { stderr: "gh: Server Error (HTTP 500)" });
  };
  assert.throws(() => plan.remoteTagCommit("acme/app", "v0.2.0", down), /HTTP 500/);
});

test("the Beta channel points at the newest release or beta published, and is never the latest release", () => {
  const notFound = Object.assign(new Error("gh failed"), { stderr: "gh: Not Found (HTTP 404)" });
  const answers =
    (release: unknown, manifest?: string) =>
    (...args: string[]) => {
      if (args.includes("Accept: application/octet-stream")) {
        if (manifest === undefined) throw new Error("download failed");
        return manifest;
      }
      if (release === undefined) throw notFound;
      return JSON.stringify(release);
    };
  assert.equal(plan.betaPointer("acme/app", answers(undefined)), undefined);
  assert.deepEqual(plan.betaPointer("acme/app", answers({ assets: [] })), {});
  const withManifest = { assets: [{ id: 9, name: "latest.json" }] };
  assert.deepEqual(plan.betaPointer("acme/app", answers(withManifest, JSON.stringify({ version: "0.3.0-beta.1", build: 210 }))), {
    version: "0.3.0-beta.1",
    build: 210,
  });
  assert.deepEqual(plan.betaPointer("acme/app", answers(withManifest, "<html>")), {});
  // A download that fails is not "nothing there": an older line's fix would replace a newer beta.
  assert.throws(() => plan.betaPointer("acme/app", answers(withManifest)), /download failed/);
  assert.throws(
    () =>
      plan.betaPointer("acme/app", () => {
        throw new Error("HTTP 500");
      }),
    /500/,
  );

  const calls = (release: { version: string; build: number }, pointed: { version?: string; build?: number } | undefined) =>
    plan.betaPointerCalls({ release, pointed, manifest: "/stage/latest.json", head: "abc" });
  // None yet: made, as a prerelease that is never the latest, then given this manifest.
  const upload = [["release", "upload", "beta", "/stage/latest.json", "--clobber"]];
  const [create, ...then] = calls({ version: "0.3.0-beta.1", build: 210 }, undefined);
  assert.deepEqual(create?.slice(0, 3), ["release", "create", "beta"]);
  assert.ok(!create?.includes("/stage/latest.json"), "no file with the create: gh would make a draft first");
  for (const flag of ["--prerelease", "--latest=false"]) assert.ok(create?.includes(flag), flag);
  assert.equal(create?.[create.indexOf("--target") + 1], "abc");
  assert.deepEqual(then, upload);
  // A beta, then its release: each newer, each pointed at.
  assert.deepEqual(calls({ version: "0.3.0-beta.2", build: 211 }, { version: "0.3.0-beta.1", build: 210 }), upload);
  assert.deepEqual(calls({ version: "0.3.0", build: 212 }, { version: "0.3.0-beta.2", build: 211 }), upload);
  // A fix of an older line, or the same release again: left where it is.
  assert.deepEqual(calls({ version: "0.2.1", build: 213 }, { version: "0.3.0", build: 212 }), []);
  assert.deepEqual(calls({ version: "0.3.0", build: 212 }, { version: "0.3.0", build: 212 }), []);
  // A manifest it cannot read: pointed again.
  assert.deepEqual(calls({ version: "0.3.0", build: 212 }, {}), upload);
});

test("CI passed: the commit's own result, or the same tree's run of the pull request it was merged from, with every job and step it calls for", () => {
  const head = "a".repeat(40);
  const prHead = "b".repeat(40);
  type Steps = Record<string, string>;
  type Job = { conclusion: string; steps?: Steps };
  type World = {
    own?: { status: string; conclusion: string | null }[];
    prTree?: string;
    commits?: number;
    runs?: { id: number; created_at: string }[];
    behind?: number;
    sharing?: number[];
    moved?: string[];
    jobs?: Record<number, Record<string, Job>>;
    needed?: Partial<Record<"ios" | "macos_tests" | "desktop_app", boolean>>;
  };
  const ok = { conclusion: "success" };
  // Plan left macOS and iOS out: their jobs pass, their steps skipped.
  const macSteps = (conclusion: string): Steps => ({
    "macOS-only tests": conclusion,
    "Package the desktop app": conclusion,
    "Boot the packaged server": conclusion,
    "Open the window": conclusion,
  });
  const passing: Record<string, Job> = {
    Plan: ok,
    "Static checks": ok,
    "Unit tests (1/2)": ok,
    "Unit tests (2/2)": ok,
    "E2E and model tests": ok,
    "Linux server package": ok,
    "macOS tests and desktop app": { conclusion: "skipped", steps: {} },
    "iOS tests": { conclusion: "skipped", steps: {} },
    "CI result": ok,
  };
  const bases: string[] = [];
  const check = (world: World = {}) =>
    passed.ciPassed({
      repo: "acme/app",
      head,
      gitRun: (...args: string[]) => {
        if (args.at(-1) === `${head}^{tree}`) return "tree-1";
        if (args[0] === "rev-parse" && args.includes("--verify")) return `base-of-${args.at(-1)}`;
        throw new Error(`unexpected git ${args.join(" ")}`);
      },
      ghRun: (...args: string[]) => {
        const path = args[1]!;
        if (path.includes("/check-runs")) return JSON.stringify(world.own ?? []);
        if (path.endsWith(`/commits/${head}/pulls`)) return JSON.stringify([{ number: 7, head: prHead }]);
        if (path.endsWith(`/commits/${prHead}/pulls`)) return JSON.stringify([7, ...(world.sharing ?? [])]);
        if (path.includes("/issues/7/events")) return JSON.stringify(world.moved ?? []);
        if (path.endsWith(`/git/commits/${prHead}`)) return world.prTree ?? "tree-1";
        if (path.endsWith("/pulls/7")) return String(world.commits ?? 2);
        if (path.includes("/actions/runs?head_sha=")) return JSON.stringify(world.runs ?? [{ id: 41, created_at: "2026-01-01T00:00:00Z" }]);
        if (path.includes("/compare/")) return String(world.behind ?? 0);
        const id = /\/actions\/runs\/(\d+)\/jobs/.exec(path)?.[1];
        if (id) {
          const jobs = world.jobs?.[Number(id)] ?? passing;
          return JSON.stringify(Object.entries(jobs).map(([name, job]) => [name, { conclusion: job.conclusion, steps: Object.entries(job.steps ?? {}) }]));
        }
        throw new Error(`unexpected gh ${args.join(" ")}`);
      },
      ciJobs: (base: string) => {
        bases.push(base);
        return { ios: false, macos_tests: false, desktop_app: false, ...world.needed };
      },
    });
  const reused = "pull request #7, run 41, the same tree";
  // Its own: enough. One of its own that failed stops it, a passed or a running one beside it notwithstanding.
  assert.equal(check({ own: [{ status: "completed", conclusion: "success" }] }), "its own CI result");
  assert.throws(() => check({ own: [{ status: "completed", conclusion: "failure" }] }), /CI failed on aaaaaaaaa/);
  assert.throws(
    () =>
      check({
        own: [
          { status: "completed", conclusion: "failure" },
          { status: "in_progress", conclusion: null },
        ],
      }),
    /CI failed/,
  );
  assert.throws(
    () =>
      check({
        own: [
          { status: "completed", conclusion: "success" },
          { status: "completed", conclusion: "cancelled" },
        ],
      }),
    /CI failed/,
  );
  // Still running, or not started: the pull request's run of the same tree.
  assert.equal(check({ own: [{ status: "in_progress", conclusion: null }] }), reused);
  assert.equal(check(), reused);
  // What its changes call for is reckoned from main before the merge: the commit less the pull request's two commits.
  assert.equal(bases.at(-1), `base-of-${head}~2^{commit}`);
  // Other code: a merge that resolved a conflict, or main moved on before the rebase.
  assert.throws(() => check({ prTree: "tree-2" }), /CI has not passed on aaaaaaaaa \(#7 was tested with other code\)/);
  // Its head is another pull request's too (a backport to a release/ branch): whose run is which is not known.
  assert.throws(() => check({ sharing: [8] }), /#7's head is #8's too/);
  // Main before the merge is not in its head: its run tested it merged into a base, other code than its head.
  assert.throws(() => check({ behind: 3 }), /#7 did not have main as it was before the merge/);
  // Moved to another base after its run (no new run for that): it tested another merge.
  assert.throws(() => check({ moved: ["2026-01-01T00:00:01Z"] }), /#7 was moved to another base after its run 41/);
  assert.equal(check({ moved: ["2025-12-31T00:00:00Z"] }), reused);
  // A job or step the changes call for, left out of that run (its plan saw a smaller change).
  assert.throws(() => check({ needed: { ios: true } }), /#7's run 41 did not pass iOS tests: Unit tests/);
  const mac = (steps: Steps): Record<number, Record<string, Job>> => ({ 41: { ...passing, "macOS tests and desktop app": { conclusion: "success", steps } } });
  // The macOS job passes with only the tests run: the app the changes call for was not packaged nor opened.
  assert.throws(
    () => check({ needed: { desktop_app: true }, jobs: mac({ ...macSteps("skipped"), "macOS-only tests": "success" }) }),
    /did not pass macOS tests and desktop app: Package the desktop app, macOS tests and desktop app: Boot the packaged server/,
  );
  assert.equal(check({ needed: { desktop_app: true, macos_tests: true }, jobs: mac(macSteps("success")) }), reused);
  assert.equal(
    check({ needed: { ios: true }, jobs: { 41: { ...passing, "iOS tests": { conclusion: "success", steps: { "Unit tests": "success" } } } } }),
    reused,
  );
  // The newest run counts: an older one that passed does not, a newer that failed does.
  const runs = [
    { id: 41, created_at: "2026-01-01T00:00:00Z" },
    { id: 42, created_at: "2026-01-02T00:00:00Z" },
  ];
  assert.throws(
    () => check({ runs, jobs: { 41: passing, 42: { ...passing, "Unit tests (1/2)": { conclusion: "failure" }, "CI result": { conclusion: "failure" } } } }),
    /run 42 did not pass Unit tests \(1\/2\), CI result/,
  );
  assert.throws(() => check({ runs: [] }), /#7 has no CI run/);
});

test("the CI jobs and steps a release looks for are in the CI workflow", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const named = (name: string) => workflow.includes(`name: ${name}\n`);
  // The two unit test shards are one job of a matrix.
  for (const job of passed.CI_JOBS) assert.ok(named(job) || (job.startsWith("Unit tests (") && named("Unit tests (${{ matrix.shard }}/2)")), job);
  for (const [job, step] of Object.values(passed.CI_PLANNED_STEPS).flat()) assert.ok(named(job) && named(step), `${job}: ${step}`);
});
