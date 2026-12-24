import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { gookoHome, prepareHome } from "../src/home.ts";
import {
  allocateSessionWorktrees,
  createWorktree,
  deleteLocalBranch,
  getProjectDetail,
  hasWarmWorktree,
  listBranchCommits,
  loadProjects,
  mergedPrCoversBranch,
  normalizePrData,
  PrepareQueue,
  parseGitHubSlug,
  projectCommitsSettled,
  refillWarmWorktree,
  sanitizeBranchName,
  saveProject,
  selectMatchingPr,
  sessionDiff,
  syncSessionBase,
  validateBranchPrefix,
  validateGitRef,
} from "../src/projects.ts";

import { extractLocalUrls, SessionRunner, stripAnsi } from "../src/sessions/runner.ts";
import { TEST_USER, zhError } from "./helpers.ts";

const tempDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function gitSync(cwd: string, args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-C", cwd, ...args], {
    encoding: "utf8",
  }).trim();
}

function initGitRepo(): string {
  const dir = makeTmp("gooko-wf-repo-");
  gitSync(dir, ["init", "-b", "main"]);
  writeFileSync(join(dir, ".gitignore"), ".prepared-marker\n");
  writeFileSync(join(dir, "README.md"), "# Demo\nline 2\n");
  writeFileSync(join(dir, "package-lock.json"), '{"lockfileVersion":3}\n');
  gitSync(dir, ["add", "-A"]);
  gitSync(dir, ["commit", "-m", "chore: initial commit"]);
  return dir;
}

afterEach(async () => {
  await projectCommitsSettled();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("session workflow & git/PR helpers", () => {
  it("shows a changed file's lines also when git is set up to colour diffs or to show them with another tool", async () => {
    const repo = initGitRepo();
    writeFileSync(join(repo, "README.md"), "# Demo\nline two\n");
    gitSync(repo, ["config", "color.ui", "always"]);
    gitSync(repo, ["config", "diff.external", "echo"]);
    assert.match((await sessionDiff(repo, undefined, "working")).patch ?? "", /^@@ .*\n # Demo\n-line 2\n\+line two$/m);
  });

  it("sanitizes custom branch names and applies branchPrefix only to bare names", () => {
    assert.equal(sanitizeBranchName("", "alice/"), undefined);
    assert.equal(sanitizeBranchName("   ", "alice/"), undefined);
    assert.equal(sanitizeBranchName("fix-pr-view", "alice/"), "alice/fix-pr-view");
    assert.equal(sanitizeBranchName("feat/custom-branch", "alice/"), "feat/custom-branch");
    assert.equal(sanitizeBranchName("/leading-slash/", "alice/"), "alice/leading-slash");
    for (const bad of ["has space", "a..b", "bad@{1}", "-flag", ".hidden", "a/.hidden", "--exec=id", "origin/--upload-pack=id", "end.", "foo.lock", "@"]) {
      assert.throws(() => sanitizeBranchName(bad, "alice/"));
      assert.throws(() => validateGitRef(bad));
    }
    assert.throws(() => validateBranchPrefix("-bad/"));
    assert.throws(() => validateBranchPrefix(".bad/"));
    assert.throws(() => validateBranchPrefix("ok/-bad/"));
    assert.equal(validateBranchPrefix("me/"), "me/");
    assert.equal(validateBranchPrefix(""), "");
  });

  it("force-deletes a branch only when its merged PR's head is the branch's last commit", () => {
    assert.equal(mergedPrCoversBranch({ state: "MERGED", headSha: "a1" }, "a1"), true);
    assert.equal(mergedPrCoversBranch({ state: "MERGED", headSha: "a1" }, "b2"), false);
    assert.equal(mergedPrCoversBranch({ state: "MERGED" }, "a1"), false);
    assert.equal(mergedPrCoversBranch({ state: "OPEN", headSha: "a1" }, "a1"), false);
    assert.equal(mergedPrCoversBranch(undefined, "a1"), false);
  });

  it("parses GitHub owner/repo slugs from SSH and HTTPS remotes", () => {
    assert.deepEqual(parseGitHubSlug("git@github.com:org/repo.git"), { owner: "org", repo: "repo", slug: "org/repo" });
    assert.deepEqual(parseGitHubSlug("https://github.com/org/repo.git"), { owner: "org", repo: "repo", slug: "org/repo" });
    assert.deepEqual(parseGitHubSlug("https://user@github.com/org/repo.git" /* guard: example */), { owner: "org", repo: "repo", slug: "org/repo" });
    assert.deepEqual(parseGitHubSlug("https://github.com/org/repo/"), { owner: "org", repo: "repo", slug: "org/repo" });
    assert.deepEqual(parseGitHubSlug("ssh://git@github.com/org/repo"), { owner: "org", repo: "repo", slug: "org/repo" });
    assert.equal(parseGitHubSlug("https://gitlab.com/org/repo.git"), undefined);
  });

  it("normalizes PR checks across CheckRun and StatusContext and selects fork-matching PRs", () => {
    const picked = selectMatchingPr(
      [
        { number: 10, url: "https://github.com/org/repo/pull/10", state: "CLOSED", headRepositoryOwner: { login: "alice" } },
        { number: 11, url: "https://github.com/org/repo/pull/11", state: "MERGED", headRepositoryOwner: { login: "bob" } },
        { number: 12, url: "https://github.com/org/repo/pull/12", state: "OPEN", headRepositoryOwner: { login: "Alice" } },
      ],
      "alice",
    );
    assert.equal(picked?.number, 12);

    // Must never fall back to another contributor's fork PR when originOwner is known.
    const foreignOnly = selectMatchingPr(
      [{ number: 99, url: "https://github.com/org/repo/pull/99", state: "OPEN", headRepositoryOwner: { login: "stranger" } }],
      "alice",
    );
    assert.equal(foreignOnly, undefined);

    const info = normalizePrData({
      number: 42,
      url: "https://github.com/org/repo/pull/42",
      title: "feat: improve session flow",
      state: "OPEN",
      isDraft: false,
      mergeable: "MERGEABLE",
      reviewDecision: "APPROVED",
      comments: [{}, {}],
      author: { login: "octo" },
      headRefOid: "abc123",
      additions: 12,
      deletions: 3,
      statusCheckRollup: [
        { __typename: "CheckRun", name: "typecheck", status: "COMPLETED", conclusion: "SUCCESS" },
        { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://ci.example/1" },
        { __typename: "StatusContext", context: "deploy-preview", state: "PENDING", targetUrl: "https://ci.example/2" },
      ],
    });
    assert.ok(info);
    assert.equal(info.number, 42);
    assert.equal(info.commentCount, 2);
    assert.equal(info.author, "octo");
    assert.equal(info.headSha, "abc123");
    assert.equal(info.additions, 12);
    assert.equal(info.deletions, 3);
    assert.equal(info.reviewDecision, "APPROVED");
    assert.deepEqual(info.checks, {
      total: 3,
      passed: 1,
      failed: 1,
      pending: 1,
      items: [
        { name: "typecheck", status: "pass" },
        { name: "lint", status: "fail", url: "https://ci.example/1" },
        { name: "deploy-preview", status: "pending", url: "https://ci.example/2" },
      ],
    });

    // Duplicate CheckRuns for the same check (earlier failed run + newer passing re-run) must keep only the latest run,
    // regardless of order in statusCheckRollup.
    const deduped = normalizePrData({
      number: 43,
      url: "https://github.com/org/repo/pull/43",
      state: "OPEN",
      statusCheckRollup: [
        {
          __typename: "CheckRun",
          workflowName: "Security",
          name: "Dependency scan PR gate",
          status: "COMPLETED",
          conclusion: "SUCCESS",
          startedAt: "2026-11-27T10:02:00Z",
          completedAt: "2026-11-27T10:04:00Z",
          detailsUrl: "https://ci.example/run-2",
        },
        {
          __typename: "CheckRun",
          workflowName: "Security",
          name: "Dependency scan PR gate",
          status: "COMPLETED",
          conclusion: "FAILURE",
          startedAt: "2026-11-27T10:00:00Z",
          completedAt: "2026-11-27T10:05:00Z",
          detailsUrl: "https://ci.example/run-1",
        },
        {
          __typename: "CheckRun",
          workflowName: "CI",
          name: "build",
          status: "COMPLETED",
          conclusion: "FAILURE",
          startedAt: "2026-11-27T10:00:00Z",
          completedAt: "2026-11-27T10:03:00Z",
        },
        {
          __typename: "CheckRun",
          workflowName: "CI",
          name: "build",
          status: "QUEUED",
          startedAt: "0001-01-01T00:00:00Z",
        },
        {
          __typename: "CheckRun",
          workflowName: "CI",
          name: "unit-tests",
          status: "COMPLETED",
          conclusion: "FAILURE",
          startedAt: "2026-11-27T10:00:00Z",
          completedAt: "2026-11-27T10:01:00Z",
        },
        {
          __typename: "CheckRun",
          workflowName: "CI",
          name: "unit-tests",
          status: "IN_PROGRESS",
          conclusion: "",
          startedAt: "2026-11-27T10:06:00Z",
        },
        {
          __typename: "StatusContext",
          context: "ci/build",
          state: "FAILURE",
          startedAt: "2026-11-27T10:00:00Z",
        },
        {
          __typename: "StatusContext",
          context: "ci/build",
          state: "SUCCESS",
          startedAt: "2026-11-27T10:04:00Z",
        },
      ],
    });
    assert.ok(deduped);
    assert.deepEqual(deduped.checks, {
      total: 4,
      passed: 2,
      failed: 0,
      pending: 2,
      items: [
        { name: "Dependency scan PR gate", status: "pass", url: "https://ci.example/run-2" },
        { name: "build", status: "pending" },
        { name: "unit-tests", status: "pending" },
        { name: "ci/build", status: "pass" },
      ],
    });
  });

  it("runs PrepareQueue in parallel across distinct repos and cancels queued/running jobs", async () => {
    const homeDir = makeTmp("gooko-pq-home-");
    const home = gookoHome({ GOOKO_HOME: homeDir });
    prepareHome(home);
    const repoA = initGitRepo();
    const repoB = initGitRepo();
    const idA = await saveProject(home, { userId: TEST_USER, path: repoA, setupScript: "#!/bin/bash\nsleep 0.25\necho A" });
    const idB = await saveProject(home, { userId: TEST_USER, path: repoB, setupScript: "#!/bin/bash\nsleep 0.25\necho B" });
    const job = (id: string, repo: string) => {
      const project = loadProjects(home).find((p) => p.id === id)!;
      return { script: project.folders[0]!.setupFile!, cwd: repo, repo, env: process.env };
    };

    const queue = new PrepareQueue();
    const logDir = makeTmp("gooko-pq-logs-");
    const t0 = Date.now();
    await Promise.all([
      queue.run(job(idA, repoA), join(logDir, "a.log"), { jobId: "job-a" }),
      queue.run(job(idB, repoB), join(logDir, "b.log"), { jobId: "job-b" }),
    ]);
    const elapsed = Date.now() - t0;
    // Two 250ms jobs on distinct repos finish concurrently well under 480ms.
    assert.ok(elapsed < 480, `expected parallel prepare across repos, took ${elapsed}ms`);

    // Cancelling an unknown id must NOT poison a later retry using that id.
    assert.equal(queue.cancel("never-queued"), false);
    await queue.run(job(idB, repoB), join(logDir, "retry-ok.log"), { jobId: "never-queued" });

    // Cancelling a queued job rejects immediately without waiting for the slow blocker to finish.
    const slowId = await saveProject(home, { userId: TEST_USER, id: idA, setupScript: "#!/bin/bash\nsleep 10" });
    const slowPromise = queue.run(job(slowId, repoA), join(logDir, "slow.log"), { jobId: "job-slow" });
    const queuedPromise = queue.run(job(slowId, repoA), join(logDir, "queued.log"), { jobId: "job-queued" });
    const cancelStart = Date.now();
    assert.equal(queue.cancel("job-queued"), true);
    await assert.rejects(queuedPromise, zhError(/已取消初始化/));
    assert.ok(Date.now() - cancelStart < 500, "queued cancel should reject immediately");

    setTimeout(() => queue.cancel("job-slow"), 40);
    await assert.rejects(slowPromise, zhError(/已取消初始化/));
    await queue.close();
  });

  it("manages start.sh processes via SessionRunner, extracts URLs, and stops cleanly", async () => {
    const homeDir = makeTmp("gooko-run-home-");
    const home = gookoHome({ GOOKO_HOME: homeDir });
    prepareHome(home);
    const repo = initGitRepo();
    const id = await saveProject(home, {
      userId: TEST_USER,
      path: repo,
      startScript: "#!/bin/bash\necho -e '\\033[32mReady at http://127.0.0.1:4123/app\\033[0m'\nsleep 30\n",
    });
    const project = loadProjects(home).find((p) => p.id === id)!;
    assert.ok(project.start && existsSync(project.start));
    assert.equal(getProjectDetail(home, id).scripts.start.source, "file");

    const runner = new SessionRunner();
    const started = runner.start(home, "sess-run", project, repo, process.env);
    assert.equal(started.status, "running");
    await new Promise((r) => setTimeout(r, 200));
    const live = runner.status("sess-run", true);
    assert.equal(live.status, "running");
    assert.ok(live.urls.includes("http://127.0.0.1:4123/app"));
    assert.equal(stripAnsi("\u001b[32mhi\u001b[0m"), "hi");
    assert.deepEqual(extractLocalUrls("listening on `http://0.0.0.0:3000/` and http://[::]:5173?foo=1"), [
      "http://localhost:3000/",
      "http://localhost:5173?foo=1",
    ]);

    const stopped = await runner.stop("sess-run", true);
    assert.equal(stopped.status, "stopped");
  });

  it("keeps separate partial lines for stdout and stderr and does not retain truncated preview URLs", async () => {
    const home = gookoHome({ GOOKO_HOME: makeTmp("gooko-run-home-") });
    prepareHome(home);
    const repo = initGitRepo();
    const release = join(repo, "finish-url");
    const id = await saveProject(home, {
      userId: TEST_USER,
      path: repo,
      startScript: [
        "#!/bin/bash",
        "printf 'Ready at http://localhost:41'",
        "while [ ! -e stderr-ready ]; do sleep 0.02; done",
        "printf 'booting\n' >&2",
        "while [ ! -e finish-url ]; do sleep 0.02; done",
        "printf '23/app\n'",
      ].join("\n"),
    });
    const project = loadProjects(home).find((p) => p.id === id)!;
    const runner = new SessionRunner();
    const waitFor = async (predicate: () => boolean) => {
      const deadline = Date.now() + 3000;
      while (!predicate()) {
        assert.ok(Date.now() < deadline, "timed out waiting for runner output");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };

    try {
      runner.start(home, "sess-run", project, repo, process.env);
      await waitFor(() => runner.status("sess-run", true).log.includes("http://localhost:41"));
      writeFileSync(join(repo, "stderr-ready"), "");
      await waitFor(() => runner.status("sess-run", true).log.includes("booting"));
      writeFileSync(release, "");
      await waitFor(() => runner.status("sess-run", true).status === "exited");
      const ended = runner.status("sess-run", true);
      assert.deepEqual(ended.urls, ["http://localhost:4123/app"]);
      assert.equal(ended.log, "booting\nReady at http://localhost:4123/app");
    } finally {
      await runner.stop("sess-run");
    }
  });

  it("computes working and branch diffs, commit history, base sync, and warm worktree claim", async () => {
    const homeDir = makeTmp("gooko-git-home-");
    const home = gookoHome({ GOOKO_HOME: homeDir });
    prepareHome(home);
    const repo = initGitRepo();
    const worktrees = makeTmp("gooko-git-wt-");
    const id = await saveProject(home, {
      userId: TEST_USER,
      path: repo,
      base: "main",
      warmPool: true,
      setupScript: "#!/bin/bash\necho prepared > .prepared-marker\n",
    });
    // Point worktrees to temp dir for isolated testing.
    const projFile = join(home.root, "projects", id, "project.json");
    const raw = JSON.parse(execFileSync("cat", [projFile], { encoding: "utf8" })) as Record<string, unknown>;
    raw.worktrees = worktrees;
    writeFileSync(projFile, `${JSON.stringify(raw, null, 2)}\n`);

    const project = loadProjects(home).find((p) => p.id === id)!;
    assert.equal(project.warmPool, true);
    assert.equal(hasWarmWorktree(project), false);

    // Pre-warm one worktree slot and claim it instantly.
    const queue = new PrepareQueue();
    const filled = await refillWarmWorktree(project, queue, process.env);
    assert.equal(filled, true);
    assert.equal(hasWarmWorktree(project), true);

    const layout = await allocateSessionWorktrees({
      root: worktrees,
      slug: "demo",
      branchPrefix: project.branchPrefix,
      branchName: "feat-diff",
      repos: [repo],
    });
    const wt = await createWorktree(project, { path: layout.paths[0]!, branch: layout.branch }, process.env);
    assert.equal(wt.warmed, true);
    assert.equal(wt.needsSetup, false);
    assert.ok(wt.branch.endsWith("feat-diff"));
    assert.ok(existsSync(join(wt.path, ".prepared-marker")));
    assert.equal(hasWarmWorktree(project), false);

    // Commit a change on the session branch and inspect branch commits + branch diff.
    writeFileSync(join(wt.path, "README.md"), "# Demo\nline 2\nline 3\n");
    gitSync(wt.path, ["add", "README.md"]);
    gitSync(wt.path, ["commit", "-m", "feat: add line 3"]);

    const commits = await listBranchCommits(wt.path, "main");
    assert.equal(commits.length, 1);
    assert.equal(commits[0]?.subject, "feat: add line 3");
    assert.equal(commits[0]?.added, 1);

    const branchDiff = await sessionDiff(wt.path, "main", "branch");
    assert.equal(branchDiff.files.length, 1);
    assert.equal(branchDiff.files[0]?.path, "README.md");
    assert.match(branchDiff.patch ?? "", /\+line 3/);

    // Make an untracked CJK file and an external symlink; verify CJK diff + line count + symlink safety.
    mkdirSync(join(wt.path, "src"), { recursive: true });
    writeFileSync(join(wt.path, "src/中文.ts"), "export const x = 1;\nexport const y = 2;\n");
    const secretFile = join(makeTmp("gooko-secret-"), "secret.txt");
    writeFileSync(secretFile, "TOP_SECRET_VALUE\n");
    symlinkSync(secretFile, join(wt.path, "src/leak-link"));
    const workingDiff = await sessionDiff(wt.path, "main", "working", "src/中文.ts");
    assert.equal(workingDiff.selectedFile, "src/中文.ts");
    assert.equal(workingDiff.files.find((f) => f.path === "src/中文.ts")?.added, 2);
    assert.match(workingDiff.patch ?? "", /\+export const x = 1;/);

    const linkDiff = await sessionDiff(wt.path, "main", "working", "src/leak-link");
    assert.ok(!(linkDiff.patch ?? "").includes("TOP_SECRET_VALUE"), "untracked symlink must not leak target file contents");
    rmSync(join(wt.path, "src/leak-link"));

    // Verify renamed files in branch diff are parsed cleanly without `{old => new}` corruption.
    rmSync(join(wt.path, "src/中文.ts"));
    writeFileSync(join(wt.path, "src/old.ts"), "export const a = 1;\n");
    gitSync(wt.path, ["add", "src/old.ts"]);
    gitSync(wt.path, ["commit", "-m", "feat: add old"]);
    gitSync(wt.path, ["mv", "src/old.ts", "src/renamed.ts"]);
    gitSync(wt.path, ["commit", "-m", "refactor: rename file"]);
    const renamedBranchDiff = await sessionDiff(wt.path, "main", "branch", "src/renamed.ts");
    assert.ok(renamedBranchDiff.files.some((f) => f.path === "src/renamed.ts"));

    // Advance main and sync base via rebase.
    writeFileSync(join(repo, "OTHER.md"), "upstream change\n");
    gitSync(repo, ["add", "OTHER.md"]);
    gitSync(repo, ["commit", "-m", "docs: add OTHER"]);
    const synced = await syncSessionBase(wt.path, "main", "rebase", process.env);
    assert.equal(synced.ok, true);
    assert.ok(existsSync(join(wt.path, "OTHER.md")));

    // Remove worktree then verify deleteLocalBranch cleans up the branch with structured outcome.
    rmSync(wt.path, { recursive: true, force: true });
    gitSync(repo, ["worktree", "prune"]);
    assert.equal(await deleteLocalBranch(repo, wt.branch, true), "deleted");
    assert.equal(await deleteLocalBranch(repo, wt.branch, true), "missing");
    await queue.close();
  });
});
