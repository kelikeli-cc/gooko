// Unified Agent Skills management (agentskills.io specification) across assistant, shared, project, and built-in scopes.
// Discovery delegates to Pi's public loadSkillsFromDir so what Gooko shows matches what Pi loads.

import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { loadSkillsFromDir } from "@earendil-works/pi-coding-agent";
import { commitAssistantHome, commitSharedHome, MAX_SKILL_BYTES } from "./assistant.ts";
import { writeFileAtomic } from "./atomic-write.ts";
import { clientError } from "./client-errors.ts";
import { frontmatterString, otherFrontmatter, parseFrontmatter, readableFrontmatter } from "./frontmatter.ts";
import type { GookoHome } from "./home.ts";
import { commitProjectsHome, type Project } from "./projects.ts";
import type { SkillDetail, SkillInfo, SkillScope } from "./protocol.ts";
import { loadPersonSettings, savePersonSettings } from "./settings.ts";
import { builtinSkillDirs } from "./tools.ts";

/** A new skill's name, as Pi's docs/skills.md states it (the Agent Skills rule): at most 64 lowercase letters, digits and
 * hyphens, with no leading, trailing or consecutive hyphens. */
const VALID_SKILL_NAME = /^(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** The folder of a skill Pi does not load, as a single safe path segment. */
const EXISTING_SKILL_NAME = /^[a-z0-9][a-z0-9-]*$/;
const VALID_PROJECT_ID = /^[a-z0-9][a-z0-9-]*$/;

export interface SaveSkillInput {
  readonly scope: Exclude<SkillScope, "builtin">;
  readonly project?: string;
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly disableModelInvocation?: boolean;
  readonly previousId?: string;
}

export function makeSkillId(scope: SkillScope, name: string, project?: string): string {
  return scope === "project" ? `project:${project ?? ""}:${name}` : `${scope}:${name}`;
}

export function parseSkillId(id: string): { scope: SkillScope; project?: string; name: string } | undefined {
  const parts = id.split(":");
  if (parts[0] === "project" && parts.length === 3 && parts[1] && parts[2]) {
    return { scope: "project", project: parts[1], name: parts[2] };
  }
  if ((parts[0] === "assistant" || parts[0] === "shared" || parts[0] === "builtin") && parts.length === 2 && parts[1]) {
    return { scope: parts[0], name: parts[1] };
  }
  return undefined;
}

export function parseSkillMarkdown(raw: string): { name?: string; description: string; disableModelInvocation: boolean; body: string } {
  const { data, body } = parseFrontmatter(raw);
  const name = frontmatterString(data, "name") || undefined;
  const description = frontmatterString(data, "description");
  const rawDisable = data["disable-model-invocation"];
  const disableModelInvocation = rawDisable === true || (typeof rawDisable === "string" && rawDisable.trim().toLowerCase() === "true");
  return { name, description, disableModelInvocation, body };
}

const FORM_KEYS = ["name", "description", "disable-model-invocation"];

/** `before`: the file it replaces, whose other frontmatter (`license`, `metadata`…) is kept. */
export function serializeSkillMarkdown(input: { name: string; description: string; body: string; disableModelInvocation?: boolean }, before?: string): string {
  const lines = [`name: ${input.name}`, `description: ${JSON.stringify(input.description)}`];
  if (input.disableModelInvocation) lines.push("disable-model-invocation: true");
  const others = before === undefined ? "" : otherFrontmatter(before, FORM_KEYS);
  if (others) lines.push(others);
  return `---\n${lines.join("\n")}\n---\n\n${input.body}\n`;
}

function isDir(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function safeRealpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function scopeRootDir(home: GookoHome, assistantDir: string, scope: Exclude<SkillScope, "builtin">, project?: string): string {
  if (scope === "assistant") return join(assistantDir, "skills");
  if (scope === "shared") return join(home.root, "shared", "skills");
  if (!project || !VALID_PROJECT_ID.test(project) || !existsSync(join(home.root, "projects", project, "project.json"))) {
    throw clientError(`Project not found: ${project ?? ""}`, `找不到这个项目：${project ?? ""}`);
  }
  return join(home.root, "projects", project, "skills");
}

/**
 * The `SKILL.md` (or plain `.md`) of the skill of this name under `root`. Pi reads the name from the file, so a folder
 * put there by hand may be called something else, or lie deeper; a file Pi does not load (`SkillInfo.problem`) goes by
 * its folder.
 */
function skillFile(root: string, name: string): string | undefined {
  if (!isDir(root)) return undefined;
  const loaded = loadSkillsFromDir({ dir: root, source: "gooko" }).skills.find((skill) => skill.name === name);
  if (loaded) return loaded.filePath;
  const unread = join(root, name, "SKILL.md");
  return EXISTING_SKILL_NAME.test(name) && existsSync(unread) ? unread : undefined;
}

/** What goes when a skill is deleted or moved: its folder, or the file alone when it has none of its own. */
const skillPath = (root: string, file: string) => (basename(file) === "SKILL.md" && dirname(file) !== root ? dirname(file) : file);

/** Why Pi left this `SKILL.md` out. */
function skillProblem(file: string): NonNullable<SkillInfo["problem"]> {
  try {
    return readableFrontmatter(readFileSync(file, "utf8")) ? "no-description" : "unreadable";
  } catch {
    return "unreadable";
  }
}

function collectFromDir(
  dir: string,
  scope: SkillScope,
  disabled: ReadonlySet<string>,
  options: { project?: string; sourceLabel?: string; editable: boolean },
): SkillInfo[] {
  if (!isDir(dir)) return [];
  const { skills: loaded, diagnostics } = loadSkillsFromDir({ dir, source: scope });
  const out: SkillInfo[] = [];
  const read = new Set(loaded.map((skill) => skill.filePath));
  // A SKILL.md Pi leaves out: listed with why, so it can be put right or deleted.
  for (const path of new Set(diagnostics.flatMap((d) => (d.path && basename(d.path) === "SKILL.md" && !read.has(d.path) ? [d.path] : [])))) {
    const name = basename(dirname(path));
    if (!EXISTING_SKILL_NAME.test(name) || loaded.some((skill) => skill.name === name)) continue;
    out.push({
      id: makeSkillId(scope, name, options.project),
      name,
      description: "",
      scope,
      ...(options.project ? { project: options.project } : {}),
      ...(options.sourceLabel ? { sourceLabel: options.sourceLabel } : {}),
      enabled: false,
      editable: options.editable,
      disableModelInvocation: false,
      hasScripts: isDir(join(dirname(path), "scripts")),
      hasReferences: isDir(join(dirname(path), "references")) || isDir(join(dirname(path), "assets")),
      filePath: safeRealpath(path),
      problem: skillProblem(path),
    });
  }
  for (const skill of loaded) {
    const id = makeSkillId(scope, skill.name, options.project);
    const baseDir = skill.baseDir;
    out.push({
      id,
      name: skill.name,
      description: skill.description,
      scope,
      ...(options.project ? { project: options.project } : {}),
      ...(options.sourceLabel ? { sourceLabel: options.sourceLabel } : {}),
      enabled: !disabled.has(id),
      editable: options.editable,
      disableModelInvocation: Boolean(skill.disableModelInvocation),
      hasScripts: isDir(join(baseDir, "scripts")),
      hasReferences: isDir(join(baseDir, "references")) || isDir(join(baseDir, "assets")),
      filePath: safeRealpath(skill.filePath),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Lists all Gooko-managed and built-in skills in deterministic priority order, annotating shadowed duplicates. Shared
 * skills are everyone's to use and the owner's to edit (`sharedEditable`).
 */
export function listSkills(
  home: GookoHome,
  assistantDir: string,
  projects: readonly Project[],
  disabledSkills: readonly string[],
  sharedEditable = true,
): SkillInfo[] {
  const disabled = new Set(disabledSkills);
  const all: SkillInfo[] = [
    ...collectFromDir(join(assistantDir, "skills"), "assistant", disabled, { editable: true }),
    ...collectFromDir(join(home.root, "shared", "skills"), "shared", disabled, { editable: sharedEditable }),
    ...projects.flatMap((p) =>
      collectFromDir(join(home.root, "projects", p.id, "skills"), "project", disabled, {
        project: p.id,
        sourceLabel: p.title,
        editable: true,
      }),
    ),
    ...builtinSkillDirs().flatMap(({ dir, label }) => collectFromDir(dir, "builtin", disabled, { sourceLabel: label, editable: false })),
  ];

  // Skills of one name where both apply: the person's own first, then the shared one, then the built-in one; in its
  // project's sessions, a project's skill comes after all of them (extensions/skill-precedence.ts refreshSkills).
  const globalWinners = new Map<string, string>();
  const annotated = all.map((skill) => {
    if (!skill.enabled || skill.scope === "project") return skill;
    const winner = globalWinners.get(skill.name);
    if (!winner) {
      globalWinners.set(skill.name, skill.id);
      return skill;
    }
    return { ...skill, shadowedBy: winner };
  });
  return annotated.map((skill) => {
    const winner = skill.enabled && skill.scope === "project" ? globalWinners.get(skill.name) : undefined;
    return winner ? { ...skill, shadowedBy: winner } : skill;
  });
}

export function getSkill(
  home: GookoHome,
  assistantDir: string,
  projects: readonly Project[],
  disabledSkills: readonly string[],
  id: string,
  sharedEditable = true,
): SkillDetail {
  const found = listSkills(home, assistantDir, projects, disabledSkills, sharedEditable).find((s) => s.id === id);
  if (!found) throw clientError(`Skill not found: ${id}`, `找不到这个技能：${id}`);
  const raw = readFileSync(found.filePath, "utf8");
  const parsed = parseSkillMarkdown(raw);
  return { ...found, body: parsed.body };
}

function commitScope(home: GookoHome, assistantDir: string, scope: Exclude<SkillScope, "builtin">, message: string, project?: string): void {
  if (scope === "assistant") void commitAssistantHome(assistantDir, message);
  else if (scope === "shared") void commitSharedHome(home, `app: ${message}`);
  else void commitProjectsHome(home, `app: ${project ?? "project"} ${message}`);
}

/** Creates, updates, or moves/renames a skill in assistant, shared, or project scope. */
export function saveSkill(
  home: GookoHome,
  assistantDir: string,
  input: SaveSkillInput,
): { readonly id: string; readonly filePath: string; readonly existed: boolean } {
  const name = input.name.trim();
  if (!VALID_SKILL_NAME.test(name)) {
    throw clientError(
      "Skill names use 1–64 lowercase letters, digits, or single hyphens and can’t start or end with a hyphen",
      "技能名称只能使用 1–64 位小写字母、数字或单个连字符，且不能以连字符开头或结尾",
    );
  }
  const description = input.description.trim();
  if (!description || description.length > 1024)
    throw clientError("The skill description cannot be empty or longer than 1024 characters", "技能说明不能为空且最多 1024 字");
  const body = input.body.replace(/\r\n/g, "\n").trim();
  if (!body) throw clientError("The skill body cannot be empty", "技能正文不能为空");

  const root = scopeRootDir(home, assistantDir, input.scope, input.project);
  const skillDir = join(root, name);
  const file = join(skillDir, "SKILL.md");
  const nextId = makeSkillId(input.scope, name, input.project);
  const existed = skillFile(root, name) !== undefined;

  // The skill being edited: here under its old name, in another scope, or in a folder of another name.
  const previousId = input.previousId ?? (existed ? nextId : undefined);
  let prev: { scope: Exclude<SkillScope, "builtin">; project?: string; name: string; root: string; file: string } | undefined;
  if (previousId) {
    const parsedPrev = parseSkillId(previousId);
    if (!parsedPrev) throw clientError(`Skill not found: ${previousId}`, `找不到这个技能：${previousId}`);
    if (parsedPrev.scope === "builtin") throw clientError("Built-in skills can’t be renamed or moved", "内置技能无法重命名或移动");
    const prevRoot = scopeRootDir(home, assistantDir, parsedPrev.scope, parsedPrev.project);
    const prevFile = skillFile(prevRoot, parsedPrev.name);
    if (!prevFile && !EXISTING_SKILL_NAME.test(parsedPrev.name)) throw clientError(`Skill not found: ${previousId}`, `找不到这个技能：${previousId}`);
    if (existed && previousId !== nextId) throw clientError(`A skill named “${name}” already exists here`, `这里已有名为「${name}」的技能`);
    if (prevFile) prev = { scope: parsedPrev.scope, project: parsedPrev.project, name: parsedPrev.name, root: prevRoot, file: prevFile };
  }

  const markdown = serializeSkillMarkdown(
    { name, description, body, disableModelInvocation: Boolean(input.disableModelInvocation) },
    prev && readFileSync(prev.file, "utf8"),
  );
  if (Buffer.byteLength(markdown, "utf8") > MAX_SKILL_BYTES) {
    throw clientError("The skill cannot be larger than 64 KB", "技能内容不能超过 64 KB");
  }

  let movedFromPrev = false;
  if (prev && prev.file !== file) {
    const from = skillPath(prev.root, prev.file);
    const to = from === prev.file ? file : skillDir;
    mkdirSync(dirname(to), { recursive: true });
    try {
      renameSync(from, to);
    } catch {
      cpSync(from, to, { recursive: true });
      rmSync(from, { recursive: true, force: true });
    }
    movedFromPrev = true;
  }

  writeFileAtomic(file, markdown);
  commitScope(home, assistantDir, input.scope, `${existed ? "update" : "create"} skill ${name}`, input.project);

  if (movedFromPrev && prev && (prev.scope !== input.scope || prev.project !== input.project)) {
    commitScope(home, assistantDir, prev.scope, `delete skill ${prev.name}`, prev.project);
  }

  return { id: nextId, filePath: safeRealpath(file), existed };
}

export function deleteSkill(home: GookoHome, assistantDir: string, id: string): void {
  const parsed = parseSkillId(id);
  if (!parsed) throw clientError(`Skill not found: ${id}`, `找不到这个技能：${id}`);
  if (parsed.scope === "builtin") throw clientError("Built-in skills can’t be deleted. Turn them off instead.", "内置技能无法删除，改为关闭即可");
  const root = scopeRootDir(home, assistantDir, parsed.scope, parsed.project);
  const file = skillFile(root, parsed.name);
  if (!file) throw clientError(`Skill not found: ${id}`, `找不到这个技能：${id}`);
  rmSync(skillPath(root, file), { recursive: true, force: true });
  commitScope(home, assistantDir, parsed.scope, `delete skill ${parsed.name}`, parsed.project);
}

/** Resolves disabled skill ids to canonical SKILL.md paths so the Pi bridge can filter them out cleanly. */
export function disabledSkillFilePaths(home: GookoHome, assistantDir: string, projects: readonly Project[], disabledSkills: readonly string[]): string[] {
  if (disabledSkills.length === 0) return [];
  const projectIds = new Set(projects.map((p) => p.id));
  const out = new Set<string>();
  const builtinNames = new Set<string>();
  for (const id of disabledSkills) {
    const parsed = parseSkillId(id);
    if (!parsed) continue;
    if (parsed.scope === "builtin") {
      builtinNames.add(parsed.name);
      continue;
    }
    let file: string | undefined;
    if (parsed.scope === "assistant") file = skillFile(join(assistantDir, "skills"), parsed.name);
    else if (parsed.scope === "shared") file = skillFile(join(home.root, "shared", "skills"), parsed.name);
    else if (parsed.scope === "project" && parsed.project && projectIds.has(parsed.project)) {
      file = skillFile(join(home.root, "projects", parsed.project, "skills"), parsed.name);
    }
    if (file) out.add(safeRealpath(file));
  }
  if (builtinNames.size > 0) {
    const empty = new Set<string>();
    for (const { dir } of builtinSkillDirs()) {
      for (const skill of collectFromDir(dir, "builtin", empty, { editable: false })) {
        if (builtinNames.has(skill.name)) out.add(skill.filePath);
      }
    }
  }
  return [...out];
}

/**
 * A skill was moved or renamed (`to`), or is gone: whoever had turned it off has the new one off, and nothing is left
 * of the old. `userIds`: everyone who can have it (a shared skill: everyone on the host).
 */
export function carrySkillChoices(home: Pick<GookoHome, "root">, userIds: readonly string[], from: string, to?: string): void {
  for (const userId of userIds) {
    const { disabledSkills } = loadPersonSettings(home, userId);
    if (!disabledSkills.includes(from)) continue;
    const others = disabledSkills.filter((id) => id !== from);
    savePersonSettings(home, userId, { disabledSkills: to ? [...new Set([...others, to])] : others });
  }
}
