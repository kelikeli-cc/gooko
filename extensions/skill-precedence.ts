// The skills a conversation's prompt lists, worked out again on every turn from the list Pi loaded at start (Pi hands
// each turn a fresh copy of it). The person's own and the shared skills are read from disk again, so one saved or
// edited since start counts from the next turn; the ones the person turned off in Settings drop out, whichever folder
// they came from. Pi keeps the first skill of a name it loads: a repository's before the person's, the person's before
// Gooko's built-in ones. When the repository's is hidden from the model (`disable-model-invocation`), the person's own
// takes its place.
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadSkillsFromDir, type Skill } from "@earendil-works/pi-coding-agent";

/** Gooko's built-in skill for the host browser and computer tools. */
export const HOST_AUTOMATION_SKILL = fileURLToPath(new URL("../skills/host-automation/SKILL.md", import.meta.url));

/**
 * The skills turned off for this conversation: the person's (`disabled`) plus the host-automation skill when it has
 * neither the browser nor the computer tools (its role leaves both out, or cua-driver is not installed: src/gooko/launch.ts).
 */
export function skillsOff(disabled: ReadonlySet<string>, env: NodeJS.ProcessEnv = process.env): ReadonlySet<string> {
  if (env.GOOKO_BROWSER_ENABLED !== "0" || env.GOOKO_COMPUTER_ENABLED !== "0") return disabled;
  return new Set([...disabled, HOST_AUTOMATION_SKILL]);
}

const safeReal = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** `skills` with each hidden skill that one of `own` names replaced by that own skill. */
export function preferOwnOverHidden(skills: readonly Skill[], own: readonly Skill[]): Skill[] {
  const byName = new Map(own.map((skill) => [skill.name, skill]));
  return skills.map((skill) => (skill.disableModelInvocation && byName.has(skill.name) ? byName.get(skill.name)! : skill));
}

export interface SkillDirs {
  /** The person's own skills (`GOOKO_ASSISTANT_SKILLS_DIR`). */
  readonly own?: string;
  /** Everyone's shared skills (`GOOKO_SHARED_SKILLS_DIR`). */
  readonly shared?: string;
  /** The conversation's working directory: a repository's skills load from under it. */
  readonly cwd: string;
}

/**
 * The skills for this turn: `loaded` (what Pi loaded at start, plus what other handlers added) without the ones whose
 * `SKILL.md` is in `disabled` (compared resolved, so a path through a symlink such as macOS's `/var` matches), with the
 * own and shared folders read again. A repository's skill comes first, the
 * person's own and shared ones next, the rest (built-in, the project's in Gooko) after them, each name once.
 */
export function refreshSkills(loaded: readonly Skill[], dirs: SkillDirs, disabled: ReadonlySet<string>): Skill[] {
  const off = new Set([...disabled].map(safeReal));
  const on = (skill: Skill) => !off.has(safeReal(skill.filePath));
  const managed = [dirs.own, dirs.shared].filter((dir): dir is string => Boolean(dir)).map(safeReal);
  const inside = (roots: readonly string[], path: string) => {
    const real = safeReal(path);
    return roots.some((root) => real === root || real.startsWith(`${root}/`));
  };
  const freshByName = new Map<string, Skill>();
  for (const [dir, source] of [
    [dirs.own, "assistant"],
    [dirs.shared, "shared"],
  ] as const) {
    if (!dir || !existsSync(dir)) continue;
    const found = loadSkillsFromDir({ dir, source }).skills.filter(on);
    for (const skill of found.sort((a, b) => a.name.localeCompare(b.name))) if (!freshByName.has(skill.name)) freshByName.set(skill.name, skill);
  }
  const fresh = [...freshByName.values()];
  const others = loaded.filter((skill) => on(skill) && !inside(managed, skill.baseDir));
  const cwd = safeReal(dirs.cwd);
  const repository = preferOwnOverHidden(
    others.filter((skill) => inside([cwd], skill.baseDir)),
    fresh,
  );
  const names = new Set(repository.map((skill) => skill.name));
  const out = [...repository];
  for (const skill of [...fresh, ...others.filter((s) => !inside([cwd], s.baseDir))]) {
    if (names.has(skill.name)) continue;
    names.add(skill.name);
    out.push(skill);
  }
  return out;
}
