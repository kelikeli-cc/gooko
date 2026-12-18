import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commitAssistantHome, commitHomePaths, ensureAssistantHome, readAssistant, saveAssistant } from "../src/assistant.ts";
import { gitAvailable, setGitAvailableForTests } from "../src/git-available.ts";
import { ensureProjectsGit, saveProject } from "../src/projects/config.ts";
import { scratch, TEST_USER, testHome, zhError } from "./helpers.ts";

test("git is found here (the tests' Mac has it)", () => {
  setGitAvailableForTests(undefined);
  assert.equal(gitAvailable(), true);
});

test("without git Gooko runs unversioned and says why a git folder cannot be added", async () => {
  setGitAvailableForTests(false);
  try {
    const home = testHome(scratch("no-git"));
    const dir = ensureAssistantHome(home, join(home.root, "assistant"));
    assert.ok(existsSync(join(dir, "SOUL.md")));
    assert.ok(!existsSync(join(dir, ".git")));
    await commitAssistantHome(dir, "nothing to version");
    await commitHomePaths(dir, ["SOUL.md"], "nothing to version");
    const made = saveAssistant(home, { userId: TEST_USER, name: "Notes", description: "Notes" });
    assert.ok(!existsSync(join(made.dir, ".git")));
    assert.ok(readAssistant(home, TEST_USER, made.assistant.id));
    assert.ok(!existsSync(join(ensureProjectsGit(home), ".git")));
    const repo = join(home.root, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    await assert.rejects(saveProject(home, { userId: TEST_USER, path: repo }), zhError(/还没装 Git/));
    const plain = join(home.root, "notes");
    mkdirSync(plain);
    assert.ok(await saveProject(home, { userId: TEST_USER, path: plain }));
  } finally {
    setGitAvailableForTests(undefined);
  }
});
