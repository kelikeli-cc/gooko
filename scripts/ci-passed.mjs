// Whether a commit passed CI already, by its own run or by that of the pull request it was merged from: a release's tag
// needs it (scripts/desktop-release.mjs). What needs a Mac is not asked here: the release runs it on its own Mac.

/**
 * How `head` passed CI, or an error. Its own "CI result" (any that failed stops it); else, its run not done yet, the
 * newest CI run of the pull request it was merged from, when:
 * - the pull request's head has the same tree as `head` (the same code, workflow included);
 * - the head is that pull request's alone (not also a backport's to another branch, whose run tested other code);
 * - main before the merge is in the head, so what the run tested (the head merged into its base then) is the head's own
 *   tree; and the pull request was not moved to another base after that run;
 * - it passed.
 */
export function ciPassed({ repo, head, gitRun, ghRun }) {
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
        '[.workflow_runs[] | select(.path == ".github/workflows/ci.yml") | {id, created_at, conclusion}]',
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
    if (run.conclusion !== "success") {
      why.push(`#${pull.number}'s run ${run.id} did not pass`);
      continue;
    }
    return `pull request #${pull.number}, run ${run.id}, the same tree`;
  }
  throw new Error(`CI has not passed on ${head.slice(0, 9)}${why.length ? ` (${why.join("; ")})` : ""}: ${waiting}`);
}
