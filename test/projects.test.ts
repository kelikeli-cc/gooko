import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  allocateSessionWorktrees,
  browse,
  changedFiles,
  commitProjectsHome,
  copyIgnoredFiles,
  createRepoWorktree,
  createWorktree,
  ensureProjectsGit,
  folderCopyPatterns,
  folderScriptEnv,
  getProjectDetail,
  isOwnedWorktree,
  listBranches,
  loadProjects,
  MAX_COPY_FILES,
  MAX_COPY_PATTERNS,
  mergeProjectEnv,
  moveToTrash,
  normalizeCopyFiles,
  previewCopyFiles,
  processesIn,
  projectCommitsSettled,
  runArchiveScript,
  saveProject,
  sessionEnv,
  sessionSlug,
  slugify,
  summarizeProjectChanges,
  sweepTrash,
  TRASH_DIR,
  worktreeBranches,
  worktreeIncludePatterns,
} from "../src/projects.ts";
import { git, repoWithUpstream, scratch, TEST_USER, testHome, zhError } from "./helpers.ts";

test("slugify keeps ASCII words and falls back for Chinese", () => {
  assert.equal(slugify("Fix the Token list!"), "fix-the-token-list");
  assert.equal(slugify("修一下列表"), "session");
});

test("a session set up again keeps the branch words it was made with, whatever its title is by now", () => {
  assert.equal(sessionSlug({ id: "app-offline-maps-ok-1234-0a1b2c", project: "app" }), "offline-maps-ok-1234");
  assert.equal(sessionSlug({ id: "chat-task-0725-0a1b2c", project: null }), "task-0725");
});

test("a project named in Chinese takes its id from its folder, and never reads as a session", async () => {
  const root = scratch("projects-named");
  const home = testHome(root);
  const folder = (name: string) => {
    mkdirSync(join(root, name));
    return join(root, name);
  };
  assert.equal(await saveProject(home, { userId: TEST_USER, path: folder("todo-app"), title: "待办事项应用" }), "todo-app");
  assert.equal(await saveProject(home, { userId: TEST_USER, path: folder("待办"), title: "待办事项" }), "project");
});

test("multi-folder projects deduplicate within a project, allow sharing across projects, and refuse reserved env vars", async () => {
  const root = scratch("projects");
  const home = testHome(root);
  const repo = repoWithUpstream(root);
  const docs = join(root, "docs");
  mkdirSync(docs);
  const id = await saveProject(home, { userId: TEST_USER, folders: [repo, repo, docs], title: "App Suite" });
  const [project] = loadProjects(home);
  assert.equal(project?.id, id);
  assert.equal(project?.git, true);
  assert.equal(project?.hasGit, true);
  assert.equal(project?.worktree, true);
  assert.equal(project?.base, "upstream/main");
  assert.equal(project?.folders.length, 2);
  assert.equal(project?.folders[0]?.primary, true);
  assert.equal(project?.folders[0]?.defaultWorktree, true);
  assert.equal(project?.folders[1]?.primary, false);
  assert.equal(project?.folders[1]?.git, false);
  assert.equal(project?.folders[1]?.defaultWorktree, false);

  // Sharing folders across multiple logical projects is allowed.
  const id2 = await saveProject(home, { userId: TEST_USER, folders: [repo, docs], title: "App Suite Alt" });
  assert.notEqual(id2, id);
  assert.equal(loadProjects(home).length, 2);

  await assert.rejects(saveProject(home, { userId: TEST_USER, id, env: { HTTPS_PROXY: "x" } }), /HTTPS_PROXY/);
  await saveProject(home, { userId: TEST_USER, id, env: { FOO: "bar" } });
  assert.deepEqual(loadProjects(home).find((p) => p.id === id)?.env, { FOO: "bar" });
});

test("browse lists folders and marks git repositories", () => {
  const root = scratch("browse");
  mkdirSync(join(root, "plain"));
  repoWithUpstream(root);
  const { folders } = browse(testHome(scratch("home")), root);
  assert.ok(folders.some((f) => f.name === "repo" && f.git));
  assert.ok(folders.some((f) => f.name === "plain" && !f.git));
});

test("worktrees: one session folder per session, one branch name across repos, the next name when taken", async () => {
  const root = scratch("worktree");
  const home = testHome(root);
  const repo = repoWithUpstream(root);
  const other = repoWithUpstream(scratch("worktree-other"));
  await saveProject(home, { userId: TEST_USER, path: repo, branchPrefix: "me/" });
  const project = { ...loadProjects(home)[0]!, worktrees: join(root, "wt") };
  const alloc = (slug: string, branchName?: string) =>
    allocateSessionWorktrees({ root: project.worktrees, slug, branchPrefix: "me/", branchName, repos: [repo, other] });
  const [la, lb] = await Promise.all([alloc("task"), alloc("task")]);
  assert.deepEqual([la.branch, lb.branch].sort(), ["me/task", "me/task-2"]);
  assert.notEqual(la.dir, lb.dir);
  // Each repository's worktree sits in the session folder under the repository's own name.
  assert.deepEqual(la.paths, [join(la.dir, "repo"), join(la.dir, "repo-2")]);
  assert.ok(existsSync(join(project.worktrees, ".metadata_never_index")));

  const a = await createWorktree(project, { path: la.paths[0]!, branch: la.branch }, process.env);
  const b = await createWorktree(project, { path: lb.paths[0]!, branch: lb.branch }, process.env);
  assert.equal(git(a.path, "rev-parse", "--abbrev-ref", "HEAD"), a.branch);
  assert.equal(git(b.path, "rev-parse", "--abbrev-ref", "HEAD"), b.branch);
  // A branch name taken in any of the repositories is skipped for all of them.
  git(other, "branch", "me/next");
  assert.equal((await alloc("next")).branch, "me/next-2");
  // A custom branch is used as given and must be free.
  assert.equal((await alloc("x", "feat/custom")).branch, "feat/custom");
  await assert.rejects(alloc("y", "me/task"), zhError(/分支已存在/));
  // A branch that exists already is refused, never deleted by the cleanup of the failed attempt.
  git(repo, "branch", "keep-me");
  const lz = await alloc("z");
  await assert.rejects(createRepoWorktree({ repo, path: lz.paths[0]!, branch: "keep-me" }, process.env), zhError(/分支已存在/));
  assert.equal(git(repo, "rev-parse", "--verify", "--quiet", "refs/heads/keep-me").length > 0, true);

  assert.equal(await isOwnedWorktree(repo, a.path, a.branch), true);
  assert.equal(await isOwnedWorktree(repo, repo, "main"), false);
  assert.equal(await changedFiles(a.path), 0);
  // Untracked files count even when the repository hides them from status.
  git(a.path, "config", "status.showUntrackedFiles", "no");
  writeFileSync(join(a.path, "new.txt"), "x");
  assert.equal(await changedFiles(a.path), 1);
  const branches = await listBranches(repo);
  assert.ok(branches.branches.includes("me/task"));
});

test("worktreeBranches: the repository and its worktrees on a branch, a detached or removed one left out", async () => {
  const root = scratch("worktree-branches");
  const repo = repoWithUpstream(root);
  const branch = join(root, "wt", "prize");
  const detached = join(root, "wt", "detached");
  git(repo, "worktree", "add", "-q", "-b", "alice/prize", branch);
  git(repo, "worktree", "add", "-q", "--detach", detached);
  const found = (await worktreeBranches(repo)).map((one) => ({ path: realpathSync(one.path), branch: one.branch }));
  assert.deepEqual(found, [
    { path: realpathSync(repo), branch: git(repo, "branch", "--show-current") },
    { path: realpathSync(branch), branch: "alice/prize" },
  ]);
  // Not a repository: none, not an error.
  assert.deepEqual(await worktreeBranches(join(root, "nowhere")), []);
  // Its folder removed without git knowing (prunable): no longer a checkout.
  rmSync(branch, { recursive: true, force: true });
  assert.deepEqual(
    (await worktreeBranches(repo)).map((one) => one.branch),
    [git(repo, "branch", "--show-current")],
  );
});

test("trash: only a folder the ledger recorded, with the same identity, is swept", async () => {
  const root = scratch("trash");
  const ledger = join(root, "server", "trash.json");
  const dir = join(root, "wt", "done");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "f.txt"), "x");
  const moved = moveToTrash(dir, ledger);
  assert.ok(moved.includes(`/${TRASH_DIR}/`) && existsSync(moved) && !existsSync(dir));
  const entries = JSON.parse(readFileSync(ledger, "utf8")) as { path: string; ino: number; at: number }[];
  assert.equal(entries[0]?.ino, statSync(moved).ino);
  // Not old enough: kept.
  sweepTrash(ledger);
  assert.ok(existsSync(moved));
  // Replaced by another folder of the same name, then aged: the replacement is not deleted. The original is parked
  // until the replacement exists, so the replacement cannot get its inode back (ext4 reuses a freed one at once).
  const parked = join(root, "parked");
  renameSync(moved, parked);
  mkdirSync(moved);
  rmSync(parked, { recursive: true });
  writeFileSync(ledger, JSON.stringify(entries.map((e) => ({ ...e, at: 0 }))));
  sweepTrash(ledger);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok(existsSync(moved));
  // Something never recorded in the trash folder is not touched either.
  const stray = join(root, "wt", TRASH_DIR, "stray");
  mkdirSync(stray);
  sweepTrash(ledger);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok(existsSync(stray));
  assert.ok(realpathSync(stray));
});

test("a trashed worktree recorded before a restart is still deleted, though its volume has another number now", async () => {
  const root = scratch("trash-restart");
  const ledger = join(root, "home", "trash.json");
  const dir = join(root, "wt", "s1");
  mkdirSync(dir, { recursive: true });
  const moved = moveToTrash(dir, ledger);
  const { ino, dev } = statSync(moved);
  writeFileSync(ledger, JSON.stringify([{ path: moved, dev: dev + 4, ino, at: 0 }]));
  sweepTrash(ledger);
  for (let i = 0; i < 100 && existsSync(moved); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(!existsSync(moved));
});

test("project scripts: per-folder setup and archive, reuse across folders, shared files, outside-root refusal", async () => {
  const root = scratch("proj-scripts");
  const home = testHome(root);
  const repoA = repoWithUpstream(scratch("proj-a"));
  const repoB = repoWithUpstream(scratch("proj-b"));
  const lib = join(scratch("proj-lib"), "lib");
  mkdirSync(lib);
  const idA = await saveProject(home, { userId: TEST_USER, folders: [repoA, lib], title: "alpha" });
  const idB = await saveProject(home, { userId: TEST_USER, path: repoB, title: "beta" });

  // The Primary folder's script is setup.sh; another folder's gets its own name.
  await saveProject(home, { userId: TEST_USER, id: idA, setupScript: "#!/bin/bash\necho primary\n" });
  await saveProject(home, { userId: TEST_USER, id: idA, folder: lib, archiveScript: "#!/bin/bash\necho lib-archive\n" });
  let detailA = getProjectDetail(home, idA);
  assert.equal(detailA.folders[0]?.scripts.setup.path, join(home.root, "projects", idA, "setup.sh"));
  assert.equal(detailA.folders[1]?.scripts.archive.path, join(home.root, "projects", idA, "archive-lib.sh"));
  assert.equal(detailA.folders[1]?.scripts.setup.source, "none");

  // A folder can use another folder's script file: both report the other.
  await saveProject(home, { userId: TEST_USER, id: idA, folder: lib, setupFrom: repoA });
  detailA = getProjectDetail(home, idA);
  assert.equal(detailA.folders[1]?.scripts.setup.path, detailA.folders[0]?.scripts.setup.path);
  assert.deepEqual(detailA.folders[0]?.scripts.setup.sharedWith, ["alpha · lib"]);
  assert.deepEqual(detailA.folders[1]?.scripts.setup.sharedWith, ["alpha · repo"]);
  await assert.rejects(saveProject(home, { userId: TEST_USER, id: idA, folder: lib, archiveFrom: repoA }), zhError(/没有清理脚本/));
  await assert.rejects(saveProject(home, { userId: TEST_USER, id: idA, folder: "/nowhere", setupScript: "x" }), zhError(/没有这个源文件夹/));

  // Scripts follow their folder when the Primary changes.
  await saveProject(home, { userId: TEST_USER, id: idA, folders: [lib, repoA] });
  detailA = getProjectDetail(home, idA);
  assert.equal(detailA.folders[0]?.path, realpathSync(lib));
  assert.equal(detailA.folders[0]?.scripts.archive.path, join(home.root, "projects", idA, "archive-lib.sh"));
  // A new script never takes over an existing file name.
  await saveProject(home, { userId: TEST_USER, id: idA, archiveScript: "" });
  assert.equal(existsSync(join(home.root, "projects", idA, "archive-lib.sh")), false);
  writeFileSync(join(home.root, "projects", idA, "archive.sh"), "echo stray\n");
  await saveProject(home, { userId: TEST_USER, id: idA, archiveScript: "#!/bin/bash\necho lib\n" });
  await saveProject(home, { userId: TEST_USER, id: idA, folder: repoA, archiveScript: "#!/bin/bash\necho a\n" });
  detailA = getProjectDetail(home, idA);
  assert.equal(detailA.folders[0]?.scripts.archive.path, join(home.root, "projects", idA, "archive-2.sh"));
  assert.equal(detailA.folders[1]?.scripts.archive.path, join(home.root, "projects", idA, "archive-repo.sh"));

  // Project B references project A's setup.sh via relative path: both report sharedWith with the folder named.
  const fileB = join(home.root, "projects", idB, "project.json");
  const rawB = JSON.parse(readFileSync(fileB, "utf8")) as { folders: Record<string, unknown>[] };
  rawB.folders[0]!.setup = `../${idA}/setup.sh`;
  writeFileSync(fileB, `${JSON.stringify(rawB, null, 2)}\n`);
  assert.deepEqual(getProjectDetail(home, idB).folders[0]?.scripts.setup.sharedWith, ["alpha · lib", "alpha · repo"]);

  // Editing from B overwrites the shared file; clearing B keeps it for A.
  await saveProject(home, { userId: TEST_USER, id: idB, setupScript: "#!/bin/bash\necho shared-v2\n" });
  assert.equal(readFileSync(join(home.root, "projects", idA, "setup.sh"), "utf8"), "#!/bin/bash\necho shared-v2\n");
  await saveProject(home, { userId: TEST_USER, id: idB, setupScript: "" });
  assert.equal(existsSync(join(home.root, "projects", idA, "setup.sh")), true);
  assert.equal(getProjectDetail(home, idB).folders[0]?.scripts.setup.source, "none");
  // Clearing one of A's two users keeps the file; clearing the last deletes it.
  await saveProject(home, { userId: TEST_USER, id: idA, folder: lib, setupScript: "" });
  assert.equal(existsSync(join(home.root, "projects", idA, "setup.sh")), true);
  await saveProject(home, { userId: TEST_USER, id: idA, folder: repoA, setupScript: "" });
  assert.equal(existsSync(join(home.root, "projects", idA, "setup.sh")), false);

  // Script pointing outside ~/.gooko/projects is refused on edit.
  const outside = join(root, "outside.sh");
  writeFileSync(outside, "echo outside\n");
  const rawB2 = JSON.parse(readFileSync(fileB, "utf8")) as { folders: Record<string, unknown>[] };
  rawB2.folders[0]!.setup = outside;
  writeFileSync(fileB, `${JSON.stringify(rawB2, null, 2)}\n`);
  await assert.rejects(saveProject(home, { userId: TEST_USER, id: idB, setupScript: "echo hijack" }), zhError(/不在项目配置目录内/));
  // A save that fails part-way leaves the scripts it had cleared, and their references, alone.
  const rawB3 = JSON.parse(readFileSync(fileB, "utf8")) as { folders: Record<string, unknown>[] };
  delete rawB3.folders[0]!.setup;
  writeFileSync(fileB, `${JSON.stringify(rawB3, null, 2)}\n`);
  await saveProject(home, { userId: TEST_USER, id: idB, setupScript: "#!/bin/bash\necho b\n" });
  const rawB4 = JSON.parse(readFileSync(fileB, "utf8")) as { folders: Record<string, unknown>[] };
  rawB4.folders[0]!.archive = outside;
  writeFileSync(fileB, `${JSON.stringify(rawB4, null, 2)}\n`);
  await assert.rejects(saveProject(home, { userId: TEST_USER, id: idB, setupScript: "", archiveScript: "echo x" }), zhError(/不在项目配置目录内/));
  assert.equal(getProjectDetail(home, idB).folders[0]?.scripts.setup.content, "#!/bin/bash\necho b\n");

  // Oversized script (> 256 KB) is refused.
  await assert.rejects(saveProject(home, { userId: TEST_USER, id: idA, setupScript: "a".repeat(257 * 1024) }), /256 KB/);
});

test(".worktreeinclude: gitignore-style lines become copy patterns when a folder has no copyFiles", () => {
  assert.deepEqual(worktreeIncludePatterns("# local files\n.env\n/config/local.json\napps/web/.env.local\nsecrets/\n!keep.txt\n\n"), [
    "**/.env",
    "config/local.json",
    "apps/web/.env.local",
    "**/secrets/**",
  ]);
  const repo = repoWithUpstream(scratch("wt-include"));
  writeFileSync(join(repo, ".worktreeinclude"), ".env\n");
  assert.deepEqual(folderCopyPatterns({ path: repo, copyFiles: [] }), ["**/.env"]);
  assert.deepEqual(folderCopyPatterns({ path: repo, copyFiles: [".secret"] }), [".secret"]);
});

test("copyFiles: matches only git-ignored files, skips outside symlinks and existing targets, enforces caps", async () => {
  const root = scratch("copy-files");
  const repo = repoWithUpstream(scratch("copy-repo"));
  writeFileSync(join(repo, ".gitignore"), ".env*\n*.secret\nignored-dir/\n");
  writeFileSync(join(repo, "tracked.secret"), "tracked");
  git(repo, "add", ".gitignore");
  git(repo, "add", "-f", "tracked.secret");
  git(repo, "commit", "-q", "-m", "gitignore");

  // Ignored files: root, nested, non-ASCII + space, executable bit.
  writeFileSync(join(repo, ".env.local"), "SECRET=1\n", { mode: 0o600 });
  mkdirSync(join(repo, "apps/web"), { recursive: true });
  writeFileSync(join(repo, "apps/web/.env.local"), "WEB=2\n");
  mkdirSync(join(repo, "ignored-dir"), { recursive: true });
  writeFileSync(join(repo, "ignored-dir/中文 名字.secret"), "utf8\n");

  // Symlink pointing outside the repo must be skipped.
  const outside = join(root, "outside.secret");
  writeFileSync(outside, "nope");
  symlinkSync(outside, join(repo, "escape.secret"));

  // Preview matches only ignored regular files inside repo (not tracked.secret, not escape.secret).
  const preview = await previewCopyFiles(repo, [".env.local", "**/.env.local", "*.secret", "**/*.secret"]);
  assert.deepEqual(
    preview.files.map((f) => f.path),
    [".env.local", "apps/web/.env.local", "ignored-dir/中文 名字.secret"],
  );
  assert.equal(preview.overLimit, undefined);

  // Copy into worktree: existing file is preserved, missing ignored files are copied with mode.
  const worktree = scratch("copy-wt");
  writeFileSync(join(worktree, ".env.local"), "KEEP_EXISTING\n");
  const logFile = join(root, "prepare.log");
  const copied = await copyIgnoredFiles(repo, worktree, [".env.local", "**/.env.local", "**/*.secret"], logFile);
  assert.equal(copied, 2);
  assert.equal(readFileSync(join(worktree, ".env.local"), "utf8"), "KEEP_EXISTING\n");
  assert.equal(readFileSync(join(worktree, "apps/web/.env.local"), "utf8"), "WEB=2\n");
  assert.equal(readFileSync(join(worktree, "ignored-dir/中文 名字.secret"), "utf8"), "utf8\n");
  assert.equal(existsSync(join(worktree, "escape.secret")), false);
  assert.ok(readFileSync(logFile, "utf8").includes("skipped existing: .env.local"));

  // Invalid patterns and pattern count cap are rejected.
  assert.throws(() => normalizeCopyFiles(["/etc/passwd"]), zhError(/相对路径/));
  assert.throws(() => normalizeCopyFiles(["../secret"]), zhError(/无效/));
  assert.throws(() => normalizeCopyFiles(Array.from({ length: MAX_COPY_PATTERNS + 1 }, (_, i) => `f-${i}`)), zhError(/最多可添加/));

  // File count limit (> 200) aborts before copying a single file.
  mkdirSync(join(repo, "ignored-dir/many"), { recursive: true });
  for (let i = 0; i <= MAX_COPY_FILES; i += 1) {
    writeFileSync(join(repo, "ignored-dir/many", `f-${i}.secret`), "x");
  }
  const wtOver = scratch("copy-wt-over");
  await assert.rejects(copyIgnoredFiles(repo, wtOver, ["ignored-dir/many/*.secret"]), zhError(/超过上限/));
  assert.equal(existsSync(join(wtOver, "ignored-dir")), false);
});

test("archive script: receives the folder's env and cwd, reports nonzero exit and kills process group on timeout", async () => {
  const root = scratch("archive-script");
  const home = testHome(root);
  const repo = repoWithUpstream(scratch("archive-repo"));
  const id = await saveProject(home, { userId: TEST_USER, path: repo, env: { CUSTOM_TAG: "hello", TZ: "UTC", PATH: "/project/bin" } });
  const wt = scratch("archive-wt");
  const place = { workspaces: [{ repo, name: "repo", folder: "REPO", path: wt, git: true, worktree: true }], sessionDir: root, port: 42010 };
  // A variable the server has too is still the project's, as in its Pi turns; PATH stays the caller's.
  const env = folderScriptEnv(loadProjects(home)[0]!, loadProjects(home)[0]!.folders[0]!, wt, place, { TZ: "Asia/Shanghai", PATH: "/tools:/usr/bin" });
  assert.equal(env.TZ, "UTC");
  assert.equal(env.PATH, "/tools:/usr/bin");
  const envFor = () => {
    const project = loadProjects(home)[0]!;
    return { script: project.folders[0]!.archiveFile!, env: folderScriptEnv(project, project.folders[0]!, wt, place, process.env) };
  };

  // Success case
  await saveProject(home, {
    userId: TEST_USER,
    id,
    archiveScript: '#!/bin/bash\necho "main=$GOOKO_MAIN_CHECKOUT wt=$GOOKO_WORKTREE dir=$GOOKO_DIR_REPO port=$GOOKO_PORT tag=$CUSTOM_TAG cwd=$(pwd)"\n',
  });
  const okLog = join(root, "ok.log");
  let run = envFor();
  await runArchiveScript(run.script, wt, okLog, run.env, 5000);
  const okText = readFileSync(okLog, "utf8");
  assert.ok(okText.includes(`main=${realpathSync(repo)}`));
  assert.ok(okText.includes(`wt=${wt} dir=${wt} port=42010`));
  assert.ok(okText.includes("tag=hello"));
  assert.deepEqual(sessionEnv(loadProjects(home)[0], { ...place, workspaces: [] }), {
    GOOKO_DIR_REPO: realpathSync(repo),
    GOOKO_SESSION_DIR: root,
    GOOKO_PORT: "42010",
  });

  // Nonzero exit
  await saveProject(home, { userId: TEST_USER, id, archiveScript: "#!/bin/bash\necho failing >&2\nexit 7\n" });
  const failLog = join(root, "fail.log");
  run = envFor();
  await assert.rejects(runArchiveScript(run.script, wt, failLog, run.env, 5000), /exited with 7/);
  assert.ok(readFileSync(failLog, "utf8").includes("failing"));

  // Timeout kills process group
  await saveProject(home, { userId: TEST_USER, id, archiveScript: "#!/bin/bash\nsleep 30\n" });
  const timeoutLog = join(root, "timeout.log");
  run = envFor();
  await assert.rejects(runArchiveScript(run.script, wt, timeoutLog, run.env, 400), /timed out/);
});

test("mergeProjectEnv, summarizeProjectChanges, and projects git auto-commit history", async () => {
  assert.deepEqual(mergeProjectEnv({ A: "1", B: "2" }, { B: "20", C: "3" }, ["A"]), { B: "20", C: "3" });

  const root = scratch("proj-git");
  const home = testHome(root);
  const projectsDir = ensureProjectsGit(home);
  await projectCommitsSettled();
  assert.equal(existsSync(join(projectsDir, ".git")), true);
  assert.ok(readFileSync(join(projectsDir, ".gitignore"), "utf8").includes("*.tmp.*"));

  const repo = repoWithUpstream(scratch("proj-git-repo"));
  const id = await saveProject(home, { userId: TEST_USER, path: repo, title: "alpha" });
  await commitProjectsHome(home, `app: ${id} add project`);
  const before = getProjectDetail(home, id);

  // Temp files are ignored by git
  writeFileSync(join(projectsDir, id, "project.json.tmp.999"), "temp");
  await saveProject(home, { userId: TEST_USER, id, env: mergeProjectEnv(before.env, { FOO: "bar" }), instructions: "Run tests." });
  const after = getProjectDetail(home, id);
  const diff = summarizeProjectChanges(before, after);
  assert.deepEqual(diff.changed, ["env", "instructions"]);
  assert.ok(diff.summary.includes("+FOO"));

  await commitProjectsHome(home, `gooko: ${id} update env, instructions`);
  await projectCommitsSettled();
  const status = git(projectsDir, "status", "--porcelain");
  assert.equal(status, "");
  const log = git(projectsDir, "log", "--format=%s");
  assert.ok(log.includes(`app: ${id} add project`));
  assert.ok(log.includes(`gooko: ${id} update env, instructions`));
});

test("New project's folders leave out where session worktrees go; typing that path opens it", () => {
  const root = scratch("browse");
  const code = join(root, "Code");
  mkdirSync(join(code, "app"), { recursive: true });
  mkdirSync(join(code, "gooko-worktrees", "app"), { recursive: true });
  const home = testHome(root);
  writeFileSync(join(root, "settings.json"), `${JSON.stringify({ worktreeRoot: join(code, "gooko-worktrees"), browseRoots: [code] })}\n`);
  assert.deepEqual(
    browse(home).folders.map((f) => f.name),
    ["app"],
  );
  assert.deepEqual(
    browse(home, join(code, "gooko-worktrees")).folders.map((f) => f.name),
    ["app"],
  );
  assert.deepEqual(
    browse(home, code).folders.map((f) => f.name),
    ["app"],
  );
});

test("processes in a worktree leave out Gooko's own (its git and gh there), not a dev server left running", async (t) => {
  const dir = realpathSync(scratch("procs"));
  const own = spawn("sleep", ["30"], { cwd: dir, stdio: "ignore" });
  const left = spawn("sleep", ["30"], { cwd: dir, stdio: "ignore", detached: true });
  t.after(() => {
    own.kill();
    left.kill();
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(await processesIn(dir), [left.pid]);
});
