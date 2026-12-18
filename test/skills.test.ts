// Skill names: a new one follows Pi's rule (docs/skills.md), one already on disk that breaks it stays reachable.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { commitsSettled, ensureAssistantHome } from "../src/assistant.ts";
import type { GookoHome } from "../src/home.ts";
import { personGookoDir } from "../src/people.ts";
import { deleteSkill, disabledSkillFilePaths, listSkills, saveSkill } from "../src/skills.ts";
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
