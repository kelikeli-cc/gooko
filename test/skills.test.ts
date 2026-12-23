// Skill names: a new one follows Pi's rule (docs/skills.md), one already on disk that breaks it stays reachable.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { commitsSettled, ensureAssistantHome } from "../src/assistant.ts";
import type { GookoHome } from "../src/home.ts";
import { personGookoDir } from "../src/people.ts";
import type { Project } from "../src/projects.ts";
import { deleteSkill, disabledSkillFilePaths, getSkill, listSkills, saveSkill } from "../src/skills.ts";
import { TEST_USER, zhError } from "./helpers.ts";

function tempHome(): { home: GookoHome; assistantDir: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "gooko-skills-"));
  const home: GookoHome = { root, piDir: join(root, "pi"), sessionsDir: join(root, "sessions"), httpProxy: "" };
  mkdirSync(home.piDir, { recursive: true });
  const assistantDir = ensureAssistantHome(home, personGookoDir(home, TEST_USER));
  return { home, assistantDir, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const save = (home: GookoHome, assistantDir: string, name: string) =>
  saveSkill(home, assistantDir, { scope: "assistant", name, description: "Does one thing", body: "# Steps" });

test("a new skill's name follows Pi's rule: up to 64 characters, no leading, trailing or consecutive hyphens", async () => {
  const { home, assistantDir, cleanup } = tempHome();
  try {
    await commitsSettled();
    assert.equal(save(home, assistantDir, "a".repeat(64)).id, `assistant:${"a".repeat(64)}`);
    assert.equal(save(home, assistantDir, "pdf-tools-2").id, "assistant:pdf-tools-2");
    for (const bad of ["a".repeat(65), "pdf--tools", "pdf-", "-pdf", "PDF", "pdf_tools", ""]) {
      assert.throws(() => save(home, assistantDir, bad), zhError(/技能名称/), bad);
    }
    await commitsSettled();
  } finally {
    cleanup();
  }
});

test("a skill already on disk whose name breaks the rule can still be turned off, renamed and deleted", async () => {
  const { home, assistantDir, cleanup } = tempHome();
  try {
    await commitsSettled();
    for (const name of ["old--name", "older-"]) {
      mkdirSync(join(assistantDir, "skills", name), { recursive: true });
      writeFileSync(join(assistantDir, "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: Old\n---\n\n# Old\n`);
    }
    const ids = listSkills(home, assistantDir, [], []).map((s) => s.id);
    assert.ok(ids.includes("assistant:old--name") && ids.includes("assistant:older-"));
    assert.equal(disabledSkillFilePaths(home, assistantDir, [], ["assistant:old--name"]).length, 1);
    const renamed = saveSkill(home, assistantDir, {
      scope: "assistant",
      name: "old-name",
      description: "Old",
      body: "# Old",
      previousId: "assistant:old--name",
    });
    assert.equal(renamed.id, "assistant:old-name");
    assert.ok(!existsSync(join(assistantDir, "skills", "old--name")));
    deleteSkill(home, assistantDir, "assistant:older-");
    assert.ok(!existsSync(join(assistantDir, "skills", "older-")));
    await commitsSettled();
  } finally {
    cleanup();
  }
});

/** A SKILL.md put there by hand. */
const put = (dir: string, text: string) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), text);
};

test("a skill whose folder is called something else is turned off, edited in place and deleted like any other", async () => {
  const { home, assistantDir, cleanup } = tempHome();
  try {
    await commitsSettled();
    const skills = join(assistantDir, "skills");
    put(join(skills, "downloaded-2"), "---\nname: weekly-report\ndescription: Reports\nlicense: MIT\nmetadata:\n  version: '2'\n---\n\n# Report\n");
    mkdirSync(join(skills, "downloaded-2", "scripts"));
    const id = "assistant:weekly-report";
    assert.equal(disabledSkillFilePaths(home, assistantDir, [], [id]).length, 1);

    saveSkill(home, assistantDir, { scope: "assistant", name: "weekly-report", description: "Weekly reports", body: "# Report", previousId: id });
    const listed = listSkills(home, assistantDir, [], []).filter((s) => s.scope === "assistant");
    assert.deepEqual(
      listed.map((s) => [s.id, s.description, s.hasScripts]),
      [[id, "Weekly reports", true]],
    );
    // What the form has no field for stays in the file.
    const text = readFileSync(listed[0]!.filePath, "utf8");
    assert.match(text, /^license: MIT$/m);
    assert.match(text, /^ {2}version: '2'$/m);
    assert.equal(text.match(/^description:/gm)?.length, 1);

    deleteSkill(home, assistantDir, id);
    assert.ok(!listSkills(home, assistantDir, [], []).some((s) => s.id === id));
    assert.ok(existsSync(skills));
    await commitsSettled();
  } finally {
    cleanup();
  }
});

test("a skill Pi cannot load is listed with why, and saving it puts it right", async () => {
  const { home, assistantDir, cleanup } = tempHome();
  try {
    await commitsSettled();
    const skills = join(assistantDir, "skills");
    put(join(skills, "no-words"), "---\nname: no-words\n---\n\n# Steps\n");
    put(join(skills, "broken"), "---\nname: broken\ndescription: [oops\n---\n\n# Broken\n");
    const problems = () =>
      listSkills(home, assistantDir, [], [])
        .filter((s) => s.scope === "assistant")
        .map((s) => [s.name, s.problem, s.enabled]);
    assert.deepEqual(problems().sort(), [
      ["broken", "unreadable", false],
      ["no-words", "no-description", false],
    ]);
    const { body } = getSkill(home, assistantDir, [], [], "assistant:no-words");
    assert.equal(body, "# Steps");
    saveSkill(home, assistantDir, { scope: "assistant", name: "no-words", description: "Has words", body, previousId: "assistant:no-words" });
    deleteSkill(home, assistantDir, "assistant:broken");
    assert.deepEqual(problems(), [["no-words", undefined, true]]);
    await commitsSettled();
  } finally {
    cleanup();
  }
});

test("a project's skill of the same name replaces the person's own in its project only: neither is marked as unused", async () => {
  const { home, assistantDir, cleanup } = tempHome();
  try {
    await commitsSettled();
    const dir = join(home.root, "projects", "app");
    put(join(dir, "skills", "release"), "---\nname: release\ndescription: Release the app\n---\n\n# Release\n");
    writeFileSync(join(dir, "project.json"), "{}");
    save(home, assistantDir, "release");
    const project = { id: "app", title: "App" } as Project;
    const named = listSkills(home, assistantDir, [project], []).filter((s) => s.name === "release");
    assert.deepEqual(
      named.map((s) => [s.id, s.shadowedBy]),
      [
        ["assistant:release", undefined],
        ["project:app:release", undefined],
      ],
    );
    await commitsSettled();
  } finally {
    cleanup();
  }
});
