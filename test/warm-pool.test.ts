import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorktree, hasWarmWorktree, loadProjects, PrepareQueue, refillWarmWorktree, saveProject, warmWorktreeStale } from "../src/projects.ts";
import { git, repoWithUpstream, scratch, TEST_USER, testHome } from "./helpers.ts";

async function warmProject(name: string, setupScript: string) {
  const root = scratch(name);
  const home = testHome(root);
  const repo = repoWithUpstream(root);
  const id = await saveProject(home, { userId: TEST_USER, path: repo, base: "upstream/main", warmPool: true, setupScript });
  const project = loadProjects(home).find((p) => p.id === id)!;
  // Something lands on the base, as a teammate's merge would.
  const land = (file: string, text: string) => {
    writeFileSync(join(repo, file), text);
    git(repo, "add", file);
    git(repo, "commit", "-qm", `change ${file}`);
    git(repo, "push", "-q", "upstream", "HEAD:main");
  };
  const slots = () => readdirSync(join(project.worktrees, ".gooko-warm")).filter((name) => name.startsWith("slot-"));
  return { project, repo, land, slots, queue: new PrepareQueue() };
}

test("a warm slot behind its base is claimed without setup unless what the setup installs from changed; then it is rebuilt", async () => {
  const w = await warmProject("warm-stale", "#!/bin/bash\necho ran >> .setup-runs\n");
  assert.equal(await refillWarmWorktree(w.project, w.queue, process.env), true);

  // Base moved in code only: the slot is still good, a claim takes it to the new commit without setup.
  w.land("README.md", "# new readme\n");
  assert.equal(await warmWorktreeStale(w.project, process.env), false);
  const first = await createWorktree(w.project, { path: join(w.project.worktrees, "s1", "repo"), branch: "alice/one" }, process.env);
  assert.deepEqual([first.warmed, first.needsSetup], [true, false]);
  assert.equal(readFileSync(join(first.path, "README.md"), "utf8"), "# new readme\n");
  assert.equal(readFileSync(join(first.path, ".setup-runs"), "utf8"), "ran\n");

  // Base moved in a dependency manifest: stale, rebuilt in place of the old slot, which stays claimable until then.
  assert.equal(await refillWarmWorktree(w.project, w.queue, process.env), true);
  const before = w.slots();
  w.land("package.json", '{"name":"x","version":"2.0.0"}\n');
  assert.equal(await warmWorktreeStale(w.project, process.env), true);
  assert.equal(hasWarmWorktree(w.project), true);
  assert.equal(await refillWarmWorktree(w.project, w.queue, process.env, undefined, { replace: true }), true);
  assert.equal(w.slots().length, 1);
  assert.notDeepEqual(w.slots(), before);
  assert.equal(await warmWorktreeStale(w.project, process.env), false);
  const second = await createWorktree(w.project, { path: join(w.project.worktrees, "s2", "repo"), branch: "alice/two" }, process.env);
  assert.deepEqual([second.warmed, second.needsSetup], [true, false]);
  assert.ok(existsSync(join(second.path, "package.json")));
});

test("a setup that reads the session's own variables is left for the session that claims the slot", async () => {
  const w = await warmProject("warm-session", '#!/bin/bash\ntest -n "$GOOKO_PORT" && echo "port $GOOKO_PORT" > .setup-port\n');
  assert.equal(await refillWarmWorktree(w.project, w.queue, process.env), true);
  const made = await createWorktree(w.project, { path: join(w.project.worktrees, "s1", "repo"), branch: "alice/one" }, process.env);
  assert.deepEqual([made.warmed, made.needsSetup], [true, true]);
  assert.equal(existsSync(join(made.path, ".setup-port")), false);
});

test("without a setup script a claimed slot needs nothing more", async () => {
  const w = await warmProject("warm-none", "");
  assert.equal(await refillWarmWorktree(w.project, w.queue, process.env), true);
  const made = await createWorktree(w.project, { path: join(w.project.worktrees, "s1", "repo"), branch: "alice/one" }, process.env);
  assert.deepEqual([made.warmed, made.needsSetup], [true, false]);
});
