// Whether a commit passed CI already, by its own run or by that of the pull request it was merged from. A release's tag
// needs it (scripts/desktop-release.mjs), and CI's own plan asks it for a push, to leave out macOS jobs that ran:
//
//   node scripts/ci-passed.mjs   whether HEAD passed, for GITHUB_REPOSITORY; exit code 1 when it did not, or nobody can say
//
// Only Node's own modules, here and in what it imports: CI's plan installs nothing.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ciJobsSince } from "./verify-changed.mjs";

/** The jobs of CI (.github/workflows/ci.yml) every run has. */
export const CI_JOBS = ["Plan", "Static checks", "Unit tests (1/2)", "Unit tests (2/2)", "E2E and model tests", "Linux server package", "CI result"];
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const run =
    (bin) =>
    (...args) =>
      execFileSync(bin, args, { encoding: "utf8" }).trim();
  const git = run("git");
  try {
    const head = git("rev-parse", "HEAD");
    console.log(`CI passed: ${ciPassed({ repo: process.env.GITHUB_REPOSITORY, head, gitRun: git, ghRun: run("gh"), ciJobs: ciJobsSince })}`);
  } catch (error) {
    console.log(`Not passed before: ${error.message}`);
    process.exit(1);
  }
}
