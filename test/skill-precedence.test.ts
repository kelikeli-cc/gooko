// The skills a conversation's prompt lists on each turn (extensions/skill-precedence.ts): a person's own skill takes the
// place of a repository skill with the same name that is hidden from the model, and turned-off skills drop out.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { loadSkillsFromDir, type Skill } from "@earendil-works/pi-coding-agent";
import { HOST_AUTOMATION_SKILL, preferOwnOverHidden, refreshSkills, skillsByHand, skillsOff } from "../extensions/skill-precedence.ts";

const skill = (name: string, filePath: string, hidden = false) =>
  ({ name, description: name, filePath, baseDir: filePath, sourceInfo: {}, disableModelInvocation: hidden }) as unknown as Skill;

test("a person's own skill replaces a hidden repository skill of the same name, and only that", () => {
  const repo = [skill("ui-copy", "/repo/ui-copy", true), skill("lint", "/repo/lint"), skill("release", "/repo/release", true)];
  const own = [skill("ui-copy", "/me/ui-copy"), skill("lint", "/me/lint"), skill("notes", "/me/notes")];
  assert.deepEqual(
    preferOwnOverHidden(repo, own).map((s) => s.filePath),
    ["/me/ui-copy", "/repo/lint", "/repo/release"],
  );
});

test("each turn: the repository's skill first, then the person's own and shared ones read again, then built-in; turned-off ones out, by hand the repository's hidden ones too", () => {
  const root = mkdtempSync(join(tmpdir(), "gooko-turn-skills-"));
  try {
    const write = (dir: string, name: string, hidden = false) => {
      mkdirSync(join(dir, name), { recursive: true });
      writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name}\n${hidden ? "disable-model-invocation: true\n" : ""}---\nDo it.\n`);
      return join(dir, name, "SKILL.md");
    };
    const repo = join(root, "repo");
    const own = join(root, "me", "skills");
    const shared = join(root, "shared", "skills");
    const builtin = join(root, "builtin");
    write(join(repo, ".agents", "skills"), "lint");
    write(join(repo, ".agents", "skills"), "ui-copy", true);
    write(own, "lint");
    write(own, "ui-copy");
    write(own, "notes");
    write(shared, "brief");
    write(builtin, "device-testing");
    const offBuiltin = write(builtin, "browser");
    // What Pi loaded at start, in its order: the repository's, the person's, built-in, shared.
    const loaded = [join(repo, ".agents", "skills"), own, builtin].flatMap((dir) => loadSkillsFromDir({ dir, source: "path" }).skills);
    const atStart = loaded.filter((s, i) => loaded.findIndex((t) => t.name === s.name) === i);
    // Saved since start: Pi has not loaded it, the next turn lists it.
    const later = write(own, "triage");
    const byHand = skillsByHand(atStart, { own, shared, cwd: repo }).map((s) => `${s.name}@${s.filePath.slice(root.length + 1).split("/")[0]}`);
    assert.deepEqual(byHand.slice(0, 4), ["lint@repo", "ui-copy@repo", "notes@me", "triage@me"], "one hidden from the model is there to be called by hand");
    const turn = (disabled: string[]) =>
      refreshSkills(atStart, { own, shared, cwd: repo }, new Set(disabled)).map((s) => `${s.name}@${s.filePath.slice(root.length + 1).split("/")[0]}`);
    assert.deepEqual(turn([]), ["lint@repo", "ui-copy@me", "notes@me", "triage@me", "brief@shared", "browser@builtin", "device-testing@builtin"]);
    assert.deepEqual(turn([later, offBuiltin, join(shared, "brief", "SKILL.md")]), ["lint@repo", "ui-copy@me", "notes@me", "device-testing@builtin"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("in its project, a project's skill is used before the person's own, shared and built-in ones; off, the next one is", () => {
  const root = mkdtempSync(join(tmpdir(), "gooko-skill-turn-"));
  try {
    const write = (layer: string, name: string) => {
      mkdirSync(join(root, layer, name), { recursive: true });
      writeFileSync(join(root, layer, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name}\n---\nDo it.\n`);
      return join(root, layer, name, "SKILL.md");
    };
    const dirs = {
      project: join(root, "project"),
      own: join(root, "own"),
      shared: join(root, "shared"),
      builtin: join(root, "builtin"),
      cwd: join(root, "repo"),
    };
    const review = write("project", "code-review");
    write("builtin", "code-review");
    write("project", "release");
    write("own", "release");
    write("shared", "release");
    // Pi loads one skill of a name, so at start the built-in one is not among them.
    const loaded = loadSkillsFromDir({ dir: dirs.project, source: "path" }).skills;
    const used = (off: string[], elsewhere = false) =>
      refreshSkills(elsewhere ? [] : loaded, { ...dirs, ...(elsewhere ? { project: undefined } : {}) }, new Set(off))
        .map((s) => `${s.name}@${s.filePath.slice(root.length + 1).split("/")[0]}`)
        .sort();
    assert.deepEqual(used([]), ["code-review@project", "release@project"]);
    assert.deepEqual(used([review]), ["code-review@builtin", "release@project"]);
    assert.deepEqual(used([], true), ["code-review@builtin", "release@own"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the built-in host-automation skill is left out only when the conversation has neither the browser nor the computer", () => {
  const builtin = loadSkillsFromDir({ dir: dirname(dirname(HOST_AUTOMATION_SKILL)), source: "path" }).skills;
  assert.ok(builtin.some((s) => s.name === "host-automation"));
  const names = (env: NodeJS.ProcessEnv) => refreshSkills(builtin, { cwd: "/nowhere" }, skillsOff(new Set(), env)).map((s) => s.name);
  assert.ok(names({ GOOKO_BROWSER_ENABLED: "1", GOOKO_COMPUTER_ENABLED: "0" }).includes("host-automation"));
  assert.ok(names({ GOOKO_BROWSER_ENABLED: "0", GOOKO_COMPUTER_ENABLED: "1" }).includes("host-automation"));
  assert.ok(names({}).includes("host-automation"));
  const off = names({ GOOKO_BROWSER_ENABLED: "0", GOOKO_COMPUTER_ENABLED: "0" });
  assert.ok(!off.includes("host-automation"));
  assert.ok(off.includes("device-testing"));
  // The person's own turned-off skills stay off too.
  const mine = new Set(["/me/notes/SKILL.md"]);
  assert.deepEqual([...skillsOff(mine, { GOOKO_BROWSER_ENABLED: "0", GOOKO_COMPUTER_ENABLED: "0" })], ["/me/notes/SKILL.md", HOST_AUTOMATION_SKILL]);
  assert.equal(skillsOff(mine, { GOOKO_BROWSER_ENABLED: "1" }), mine);
});

test("a built-in skill is listed only where the conversation has the tools it is written for", () => {
  const builtin = loadSkillsFromDir({ dir: dirname(dirname(HOST_AUTOMATION_SKILL)), source: "path" }).skills;
  const all = builtin.map((s) => s.name).sort();
  const names = (env: NodeJS.ProcessEnv) =>
    refreshSkills(builtin, { cwd: "/nowhere" }, skillsOff(new Set(), env))
      .map((s) => s.name)
      .sort();
  const without = (...gone: string[]) => all.filter((name) => !gone.includes(name));
  for (const gone of ["profile-curator", "routine-recipes", "project-curator", "project-setup"]) assert.ok(all.includes(gone), `${gone} is a built-in skill`);
  // Gooko keeps the profile; both Gooko and the other assistants keep memory, routines and projects.
  assert.deepEqual(names({ GOOKO_KIND: "main" }), all);
  assert.deepEqual(names({ GOOKO_KIND: "assistant" }), all);
  // A project session sets up and audits its own project (`update_project`), and keeps no profile or routines.
  assert.deepEqual(names({ GOOKO_KIND: "session", GOOKO_PROJECT: "app" }), without("profile-curator", "routine-recipes"));
  // A scratch or task session (no project) has no project tools either.
  assert.deepEqual(names({ GOOKO_KIND: "session" }), without("profile-curator", "routine-recipes", "project-curator", "project-setup"));
  // A routine run saves no routine and sets up no project; the weekly check-up follows the two curator skills.
  assert.deepEqual(names({ GOOKO_KIND: "run" }), without("routine-recipes", "project-setup"));
});
