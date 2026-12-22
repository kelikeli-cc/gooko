// Plans a desktop release from its tag, for .github/workflows/release-desktop.yml (docs/releases/README.md):
//   node scripts/desktop-release.mjs plan
// reads TAG (v0.2.0, v0.2.0-beta.1), RUN_NUMBER and REHEARSAL ("1": build it, publish nothing) from the environment,
// checks the release can be made, and writes tag, version, build and prerelease to $GITHUB_OUTPUT. Nothing is built.
//
// - The tag names the version: vX.Y.Z is a release, vX.Y.Z-beta.N a prerelease of it. apps/desktop/package.json
//   declares the X.Y.Z, so a beta needs no commit of its own.
// - The build is BUILD_BASE + the workflow's run number: rising with every run, the same when a run is re-run. It must
//   be above every release's build there is: Gooko 0.1.x compares builds alone when its app starts its server's update.
// - The notes are docs/releases/<version>.md.
// - The tag is on main or a release/ branch, at a commit whose "CI result" passed (or, its own run not done yet, the
//   pull request it was merged from passed with the same tree: ciPassed); on a release/ branch only, it brings no
//   migration main lacks.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { desktopReleaseId } from "../apps/desktop/scripts/release-id.mjs";
import { compareReleases, parseVersion } from "../src/shared/version.ts";
import { releaseNotesFile } from "./release-notes.mjs";
import { ciJobsSince } from "./verify-changed.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Builds before the release workflow: v0.1.1 was 203, published from a Mac. */
export const BUILD_BASE = 203;

/** `{ tag, version, prerelease }` for a release tag (`v1.2.3`, `v1.2.3-beta.4`); undefined for any other name. */
export function releaseTag(tag) {
  const match = /^v(\d+\.\d+\.\d+(?:-beta\.[1-9]\d*)?)$/.exec(tag);
  if (!match || !parseVersion(match[1])) return undefined;
  return { tag, version: match[1], prerelease: match[1].includes("-") };
}

/** The build of the workflow's run `runNumber`. */
export function releaseBuild(runNumber) {
  const run = Number(runNumber);
  if (!Number.isSafeInteger(run) || run < 1) throw new Error(`not a run number: ${runNumber}`);
  return BUILD_BASE + run;
}

/** `{ version, build }` from a release's title (`Gooko 0.1.1 (203)`); undefined for another title. */
export function titleRelease(title) {
  const match = /^Gooko (\S+) \((\d+)\)$/.exec(title ?? "");
  return match ? { version: match[1], build: Number(match[2]) } : undefined;
}

/** Throws unless `build` is above the build of every release but a draft of `tag`'s own (a broken-off run's). */
export function checkBuildAbove(build, releases, tag) {
  for (const release of releases) {
    if (release.tagName === tag && release.isDraft) continue;
    const other = titleRelease(release.name);
    if (other && other.build >= build) {
      throw new Error(`build ${build} is not above ${release.tagName}'s (${other.build}): raise BUILD_BASE in scripts/desktop-release.mjs`);
    }
  }
}

/**
 * Whether the release becomes the one the Stable feed (`releases/latest`) serves: never a prerelease, and a release
 * only when it is newer than the latest one (a fix for an older line stays where it is). `latestTitle` is the latest
 * release's title, undefined when there is none.
 */
export function makesLatest(release, latestTitle) {
  const parsed = parseVersion(release.version);
  if (!parsed) throw new Error(`not a version: ${release.version}`);
  if (parsed.pre.length) return false;
  if (latestTitle === undefined) return true;
  const latest = titleRelease(latestTitle);
  const order = latest && compareReleases(release, latest);
  if (order === undefined) throw new Error(`the latest release's title is not "Gooko <version> (<build>)": ${latestTitle}`);
  return order === 1;
}

/**
 * The arguments of `gh release create` (a draft, on the pushed tag) and of the `gh release edit` that publishes it,
 * for scripts/desktop-publish.mjs. Prerelease and latest are always said outright: left out, GitHub would choose.
 */
export function releaseArgs({ tag, title, notesFile, files, prerelease, latest }) {
  const shared = ["--title", title, "--notes-file", notesFile, `--prerelease=${prerelease}`];
  return {
    // --verify-tag: never a tag made here, on the default branch.
    create: ["release", "create", tag, ...files, "--draft", "--verify-tag", ...shared],
    publish: ["release", "edit", tag, ...shared, "--draft=false", `--latest=${prerelease ? false : latest}`],
  };
}

const run =
  (command) =>
  (...args) =>
    execFileSync(command, args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const git = run("git");
const gh = run("gh");

/**
 * The migration files in `fix` (git ls-tree output) that neither `main` nor `base`, the release the fix's branch
 * started from, has as it is: main may have retired (squashed into BASELINE) the ones the release had. Any other one,
 * a new name at a version main retired too, is the fix's own.
 */
export function hotfixMigrations(fix, main, base = "") {
  const entries = (listing) => new Set(listing ? listing.split("\n").map((line) => line.split(" ").slice(2).join(" ")) : []);
  const known = new Set([...entries(main), ...entries(base)]);
  return [...entries(fix)].filter((entry) => !known.has(entry)).map((entry) => entry.split("\t")[1]);
}

/** Every release of `repo` (drafts too) with its tag, title and whether it is a draft. */
export function listReleases(repo, ghRun = gh) {
  return JSON.parse(ghRun("release", "list", "--repo", repo, "--limit", "1000", "--json", "tagName,name,isDraft"));
}

/**
 * The commit `tag` names on GitHub now (an annotated tag peeled), undefined when there is no such tag. The checkout's
 * own tag is what was pushed when the run started; the tag may have moved since.
 */
export function remoteTagCommit(repo, tag, ghRun = gh) {
  let ref;
  try {
    ref = JSON.parse(ghRun("api", `repos/${repo}/git/ref/tags/${tag}`));
  } catch (error) {
    if (/HTTP 404/.test(String(error?.stderr || error?.message || ""))) return undefined;
    throw error;
  }
  // No such tag but others that start with its name: GitHub answers with those, a list.
  if (Array.isArray(ref) || ref?.ref !== `refs/tags/${tag}`) return undefined;
  let object = ref.object;
  for (let depth = 0; object?.type === "tag" && depth < 5; depth += 1) object = JSON.parse(ghRun("api", `repos/${repo}/git/tags/${object.sha}`)).object;
  return object?.type === "commit" ? object.sha : undefined;
}

/**
 * The rolling release the Beta channel reads (`betaFeedUrl`, apps/desktop/electron/public-release.ts): a prerelease,
 * never the latest, whose one file is the latest.json of the newest release or beta published since it began. Its own
 * tag does not move: what it points at is the manifest.
 */
export const BETA_POINTER = "beta";
const BETA_POINTER_NOTES =
  "The Beta channel. Gooko reads the latest.json here to offer the newest release or beta to the Macs that chose betas. Install a beta from its own release page.";

/**
 * What the Beta channel points at now: undefined when there is no `beta` release yet, `{}` when it has no readable
 * manifest, else the manifest's version and build.
 */
export function betaPointer(repo, ghRun = gh) {
  let release;
  try {
    release = JSON.parse(ghRun("api", `repos/${repo}/releases/tags/${BETA_POINTER}`));
  } catch (error) {
    if (/HTTP 404/.test(String(error?.stderr || error?.message || ""))) return undefined;
    throw error;
  }
  const asset = release.assets?.find((file) => file.name === "latest.json");
  if (!asset) return {};
  // A download that fails is thrown: not knowing what it points at, a fix of an older line must not replace it.
  const text = ghRun("api", "-H", "Accept: application/octet-stream", `repos/${repo}/releases/assets/${asset.id}`);
  try {
    const manifest = JSON.parse(text);
    return typeof manifest.version === "string" && Number.isSafeInteger(manifest.build) ? { version: manifest.version, build: manifest.build } : {};
  } catch {
    return {};
  }
}

/**
 * The gh calls that point the Beta channel at `release` (its `manifest`, latest.json, published already), none when
 * it points at a newer one: a fix for an older line leaves it. `pointed`: betaPointer's answer. `head`: where the `beta`
 * tag starts when the release is made.
 */
export function betaPointerCalls({ release, pointed, manifest, head }) {
  if (pointed?.version !== undefined) {
    const order = compareReleases(release, pointed);
    if (order !== undefined && order <= 0) return [];
  }
  const upload = ["release", "upload", BETA_POINTER, manifest, "--clobber"];
  if (pointed) return [upload];
  // Made without its file, then given it: with a file, gh makes a draft first, which a failed upload would leave
  // behind where the next run cannot find it.
  return [
    ["release", "create", BETA_POINTER, "--title", "Gooko Beta", "--notes", BETA_POINTER_NOTES, "--prerelease", "--latest=false", "--target", head],
    upload,
  ];
}

/** Throws unless `tag` names `commit` on GitHub: what was built is what the tag is. */
export function checkRemoteTag(repo, tag, commit, ghRun = gh) {
  const now = remoteTagCommit(repo, tag, ghRun);
  if (now !== commit) {
    throw new Error(`${tag} on GitHub is ${now ? now.slice(0, 9) : "gone"}, not ${commit.slice(0, 9)}, the commit built: a moved tag is a new run`);
  }
}

/** The title of `repo`'s latest release, undefined when it has none. */
export function latestReleaseTitle(repo) {
  try {
    return gh("api", `repos/${repo}/releases/latest`, "--jq", ".name");
  } catch (error) {
    if (/HTTP 404/.test(String(error?.stderr ?? ""))) return undefined;
    throw error;
  }
}

/** The jobs of CI (.github/workflows/ci.yml) every run has. */
export const CI_JOBS = ["Plan", "Static checks", "Unit tests (1/2)", "Unit tests (2/2)", "E2E and model tests", "CI result"];
/** The steps of the macOS job that each output of CI's plan turns on (the job itself passes with them skipped). */
export const CI_PLANNED_STEPS = {
  macos_tests: [["macOS tests and desktop app", "macOS-only tests"]],
  desktop_app: [
    ["macOS tests and desktop app", "Package the desktop app"],
    ["macOS tests and desktop app", "Boot the packaged server"],
    ["macOS tests and desktop app", "Open the window"],
  ],
  ios: [["iOS tests", "Unit tests"]],
};

/**
 * How `head` passed CI, or an error. Its own "CI result" (any that failed stops it); else, its run not done yet, the
 * newest CI run of the pull request it was merged from, when:
 * - the pull request's head has the same tree as `head` (the same code, workflow included);
 * - the head is that pull request's alone (not also a backport's to another branch, whose run tested other code);
 * - main before the merge is in the head, so what the run tested (the head merged into its base then) is the head's own
 *   tree; and the pull request was not moved to another base after that run;
 * - it passed every job, and every step of the macOS and iOS jobs that this commit's changes call for (ciJobs: what
 *   CI's plan answers for the changes since a base). The changes are those since main was before the merge: `head`
 *   less the pull request's commits (a rebase merge copies them; fewer, as a squash makes, only reaches further back).
 */
export function ciPassed({ repo, head, gitRun, ghRun, ciJobs }) {
  const own = JSON.parse(
    ghRun("api", `repos/${repo}/commits/${head}/check-runs?check_name=${encodeURIComponent("CI result")}`, "--jq", "[.check_runs[] | {status, conclusion}]"),
  );
  const waiting = 'wait for its "CI result", then re-run this';
  if (own.some((run) => run.status === "completed" && run.conclusion !== "success")) throw new Error(`CI failed on ${head.slice(0, 9)}: ${waiting}`);
  if (own.some((run) => run.conclusion === "success")) return "its own CI result";
  const tree = gitRun("rev-parse", `${head}^{tree}`);
  const pulls = JSON.parse(ghRun("api", `repos/${repo}/commits/${head}/pulls`, "--jq", "[.[] | select(.merged_at != null) | {number, head: .head.sha}]"));
  const why = [];
  for (const pull of pulls) {
    if (ghRun("api", `repos/${repo}/git/commits/${pull.head}`, "--jq", ".tree.sha") !== tree) {
      why.push(`#${pull.number} was tested with other code`);
      continue;
    }
    const commits = Number(ghRun("api", `repos/${repo}/pulls/${pull.number}`, "--jq", ".commits"));
    let before;
    try {
      before = gitRun("rev-parse", "--verify", `${head}~${commits}^{commit}`);
    } catch {
      why.push(`#${pull.number}: main before it is not in this checkout`);
      continue;
    }
    const sharing = JSON.parse(ghRun("api", `repos/${repo}/commits/${pull.head}/pulls`, "--jq", "[.[].number]")).filter((n) => n !== pull.number);
    if (sharing.length) {
      why.push(`#${pull.number}'s head is ${sharing.map((n) => `#${n}`).join(", ")}'s too`);
      continue;
    }
    if (Number(ghRun("api", `repos/${repo}/compare/${before}...${pull.head}`, "--jq", ".behind_by")) !== 0) {
      why.push(`#${pull.number} did not have main as it was before the merge`);
      continue;
    }
    // (A pull request's runs say which it is only while it is open: after the merge, its head says it, above.)
    const runs = JSON.parse(
      ghRun(
        "api",
        `repos/${repo}/actions/runs?head_sha=${pull.head}&event=pull_request`,
        "--jq",
        '[.workflow_runs[] | select(.path == ".github/workflows/ci.yml") | {id, created_at}]',
      ),
    );
    const run = runs.sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    if (!run) {
      why.push(`#${pull.number} has no CI run`);
      continue;
    }
    const moved = JSON.parse(
      ghRun("api", `repos/${repo}/issues/${pull.number}/events?per_page=100`, "--jq", '[.[] | select(.event == "base_ref_changed") | .created_at]'),
    );
    if (moved.some((at) => at > run.created_at)) {
      why.push(`#${pull.number} was moved to another base after its run ${run.id}`);
      continue;
    }
    const needed = ciJobs(before);
    // The newest attempt of each job, with its steps.
    const jobs = new Map(
      JSON.parse(
        ghRun(
          "api",
          `repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`,
          "--jq",
          "[.jobs[] | [.name, {conclusion, steps: [.steps[] | [.name, .conclusion]]}]]",
        ),
      ),
    );
    const step = (job, name) => jobs.get(job)?.steps.find(([stepName]) => stepName === name)?.[1];
    const short = [
      ...CI_JOBS.filter((job) => jobs.get(job)?.conclusion !== "success"),
      ...Object.entries(CI_PLANNED_STEPS)
        .filter(([output]) => needed[output])
        .flatMap(([, steps]) => steps.filter(([job, name]) => step(job, name) !== "success").map(([job, name]) => `${job}: ${name}`)),
    ];
    if (short.length) {
      why.push(`#${pull.number}'s run ${run.id} did not pass ${short.join(", ")}`);
      continue;
    }
    return `pull request #${pull.number}, run ${run.id}, the same tree`;
  }
  throw new Error(`CI has not passed on ${head.slice(0, 9)}${why.length ? ` (${why.join("; ")})` : ""}: ${waiting}`);
}

/** The checks before a release is built (see the top of this file); `ports` stand in for git, gh and the files in tests. */
export function plan(env, ports = {}) {
  const { git: gitRun = git, gh: ghRun = gh, notesFile = releaseNotesFile, ciJobs = ciJobsSince } = ports;
  const rehearsal = env.REHEARSAL === "1";
  const pkg = ports.pkg ?? JSON.parse(readFileSync(join(ROOT, "apps/desktop/package.json"), "utf8"));
  const name = env.TAG?.trim() || (rehearsal ? `v${pkg.version}` : "");
  const tag = releaseTag(name);
  if (!tag) throw new Error(`${name || "(no tag)"} is not a release tag: v1.2.3, or v1.2.3-beta.4 for a prerelease`);
  // Its core is the X.Y.Z the commit declares.
  try {
    desktopReleaseId(pkg, { GOOKO_VERSION: tag.version });
  } catch {
    throw new Error(`${tag.tag} is not a release of ${pkg.version}, the version apps/desktop/package.json declares at this commit`);
  }
  const build = releaseBuild(env.RUN_NUMBER);
  const notes = notesFile(tag.version);
  if (!notes && !rehearsal) throw new Error(`docs/releases/${tag.version}.md is missing: the release's notes (docs/releases/README.md)`);
  const repo = env.GITHUB_REPOSITORY;
  if (!repo) throw new Error("GITHUB_REPOSITORY is not set");
  const releases = listReleases(repo, ghRun);
  if (!rehearsal && releases.some((release) => release.tagName === tag.tag && !release.isDraft)) {
    throw new Error(`${tag.tag} is published already: a new release is a new tag`);
  }
  checkBuildAbove(build, releases, tag.tag);

  const head = gitRun("rev-parse", "HEAD");
  if (!rehearsal) {
    // What is published is the commit: nothing the install changed.
    const changed = gitRun("status", "--porcelain", "--untracked-files=no");
    if (changed) throw new Error(`the checkout has changes, so the build would not be ${head.slice(0, 9)}:\n${changed}`);
    let tagged = "";
    try {
      tagged = gitRun("rev-parse", "--verify", "--quiet", `refs/tags/${tag.tag}^{commit}`);
    } catch {}
    if (tagged !== head) throw new Error(`${tag.tag} is not the commit checked out`);
    checkRemoteTag(repo, tag.tag, head, ghRun);
    const branches = gitRun("branch", "-r", "--format=%(refname:short)", "--contains", head).split("\n");
    if (!branches.some((branch) => branch === "origin/main" || branch.startsWith("origin/release/"))) {
      throw new Error(`${tag.tag} (${head.slice(0, 9)}) is on neither main nor a release/ branch`);
    }
    // A fix on a release/ branch brings no migration of its own: the next release from main would not have it, and a
    // database that ran it could not go there (docs/releases/README.md, "Fixes of a release").
    if (!branches.includes("origin/main")) {
      // The release before this one on its branch (the one it started from, or an earlier fix of it): the newest
      // published one there, not a tag whose release was refused.
      const published = new Set(releases.filter((release) => !release.isDraft).map((release) => release.tagName));
      const base = gitRun("tag", "--merged", `${head}^`, "--list", "v[0-9]*")
        .split("\n")
        .map((name) => releaseTag(name))
        .filter((release) => release && published.has(release.tag))
        .sort((a, b) => compareReleases({ version: b.version, build: 0 }, { version: a.version, build: 0 }) ?? 0)[0]?.tag;
      const own = hotfixMigrations(
        gitRun("ls-tree", head, "src/migrations/"),
        gitRun("ls-tree", "origin/main", "src/migrations/"),
        base ? gitRun("ls-tree", base, "src/migrations/") : "",
      );
      if (own.length) {
        throw new Error(
          `${tag.tag} has migrations main lacks (${own.join(", ")}): a fix of a release changes no schema. Delete the tag (git push origin :refs/tags/${tag.tag}), or main's checks will hold it to them`,
        );
      }
    }
    console.log(`CI passed: ${ciPassed({ repo, head, gitRun, ghRun, ciJobs })}`);
  }

  const out = { tag: tag.tag, version: tag.version, build: String(build), prerelease: String(tag.prerelease) };
  console.log(`${rehearsal ? "Rehearsing" : "Releasing"} Gooko ${tag.version} (${build}) from ${head.slice(0, 9)}${tag.prerelease ? ", a prerelease" : ""}`);
  if (env.GITHUB_OUTPUT)
    appendFileSync(
      env.GITHUB_OUTPUT,
      Object.entries(out)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(""),
    );
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const command = process.argv[2];
  if (command !== "plan" && command !== "passed") {
    console.error("usage: node scripts/desktop-release.mjs plan     (TAG, RUN_NUMBER, REHEARSAL and GITHUB_REPOSITORY from the environment)");
    console.error("       node scripts/desktop-release.mjs passed   whether HEAD passed CI already (GITHUB_REPOSITORY): CI's own plan asks it for a push");
    process.exit(2);
  }
  try {
    if (command === "plan") plan(process.env);
    else {
      const head = git("rev-parse", "HEAD");
      console.log(`CI passed: ${ciPassed({ repo: process.env.GITHUB_REPOSITORY, head, gitRun: git, ghRun: gh, ciJobs: ciJobsSince })}`);
    }
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(1);
  }
}
