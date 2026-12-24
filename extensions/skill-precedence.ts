// The skills a conversation's prompt lists, worked out again on every turn from the list Pi loaded at start (Pi hands
// each turn a fresh copy of it). The skills Gooko keeps are read from disk again, so one saved or edited since start
// counts from the next turn; the ones the person turned off in Settings drop out, whichever folder they came from, and
// the next one of that name is used. Of one name the nearest to the work is used: a repository's, then its project's in
// Gooko, the person's own, the shared and the built-in one. When the repository's is hidden from the model
// (`disable-model-invocation`), the next takes its place.
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadSkillsFromDir, type Skill } from "@earendil-works/pi-coding-agent";

/** Gooko's built-in skill for the host browser and computer tools. */
export const HOST_AUTOMATION_SKILL = fileURLToPath(new URL("../skills/host-automation/SKILL.md", import.meta.url));

const builtIn = (name: string) => fileURLToPath(new URL(`../skills/${name}/SKILL.md`, import.meta.url));

/**
 * Built-in skills written for tools a kind of conversation does not have: a session keeps no profile, memory or
 * routines (`save_user_context`, `save_schedule`), and one without a project has no project tools either
 * (`get_project`, `update_project`, `note_project`); a routine run saves no routine and sets up no project
 * (`save_project`, `update_project`). Listing them there costs prompt and sends the model after tools it cannot call.
 * A run keeps the two curator skills: the weekly check-up follows them, read-only (src/routines/builtins.ts).
 */
const NOT_FOR: Readonly<Record<string, readonly string[]>> = {
  session: ["profile-curator", "routine-recipes"].map(builtIn),
  run: ["routine-recipes", "project-setup"].map(builtIn),
};

const PROJECT_SKILLS: readonly string[] = ["project-curator", "project-setup"].map(builtIn);

/**
 * The skills turned off for this conversation: the person's (`disabled`), the host-automation skill when it has
 * neither the browser nor the computer tools (its role leaves both out, or cua-driver is not installed:
 * src/gooko/launch.ts), and the built-in ones its kind has no tools for.
 */
export function skillsOff(disabled: ReadonlySet<string>, env: NodeJS.ProcessEnv = process.env): ReadonlySet<string> {
  const more = [
    ...(env.GOOKO_BROWSER_ENABLED === "0" && env.GOOKO_COMPUTER_ENABLED === "0" ? [HOST_AUTOMATION_SKILL] : []),
    ...(NOT_FOR[env.GOOKO_KIND ?? ""] ?? []),
    ...(env.GOOKO_KIND === "session" && !env.GOOKO_PROJECT ? PROJECT_SKILLS : []),
  ];
  return more.length === 0 ? disabled : new Set([...disabled, ...more]);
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
  /** The skills of the conversation's project in Gooko (`GOOKO_PROJECT_SKILLS_DIR`). */
  readonly project?: string;
  /** The person's own skills (`GOOKO_ASSISTANT_SKILLS_DIR`). */
  readonly own?: string;
  /** Everyone's shared skills (`GOOKO_SHARED_SKILLS_DIR`). */
  readonly shared?: string;
  /** Gooko's built-in skills (`GOOKO_BUILTIN_SKILLS_DIR`). */
  readonly builtin?: string;
  /** The conversation's working directory: a repository's skills load from under it. */
  readonly cwd: string;
}

/** The folders Gooko tells a conversation's agent to read its skills from (src/gooko/launch.ts). */
export const skillDirs = (cwd: string, env: NodeJS.ProcessEnv = process.env): SkillDirs => ({
  project: env.GOOKO_PROJECT_SKILLS_DIR,
  own: env.GOOKO_ASSISTANT_SKILLS_DIR,
  shared: env.GOOKO_SHARED_SKILLS_DIR,
  builtin: env.GOOKO_BUILTIN_SKILLS_DIR,
  cwd,
});

const inside = (roots: readonly string[], path: string) => {
  const real = safeReal(path);
  return roots.some((root) => real === root || real.startsWith(`${root}/`));
};

/** The skills `on` lets through, the folders in `dirs` read again, by where they came from. */
function readAgain(loaded: readonly Skill[], dirs: SkillDirs, on: (skill: Skill) => boolean) {
  const managed = [dirs.project, dirs.own, dirs.shared, dirs.builtin].filter((dir): dir is string => Boolean(dir)).map(safeReal);
  const freshByName = new Map<string, Skill>();
  for (const [dir, source] of [
    [dirs.project, "project"],
    [dirs.own, "assistant"],
    [dirs.shared, "shared"],
    [dirs.builtin, "builtin"],
  ] as const) {
    if (!dir || !existsSync(dir)) continue;
    const found = loadSkillsFromDir({ dir, source }).skills.filter(on);
    for (const skill of found.sort((a, b) => a.name.localeCompare(b.name))) if (!freshByName.has(skill.name)) freshByName.set(skill.name, skill);
  }
  const others = loaded.filter((skill) => on(skill) && !inside(managed, skill.baseDir));
  const cwd = [safeReal(dirs.cwd)];
  return {
    repository: others.filter((skill) => inside(cwd, skill.baseDir)),
    fresh: [...freshByName.values()],
    rest: others.filter((skill) => !inside(cwd, skill.baseDir)),
  };
}

/** `skills` with the first of each name. */
function firstOfName(skills: readonly Skill[]): Skill[] {
  const names = new Set<string>();
  return skills.filter(({ name }) => !names.has(name) && names.add(name));
}

/**
 * The skills for this turn: `loaded` (what Pi loaded at start, plus what other handlers added) without the ones whose
 * `SKILL.md` is in `disabled` (compared resolved, so a path through a symlink such as macOS's `/var` matches), with the
 * folders in `dirs` read again. A repository's skill comes first, then the project's, the person's own, the shared and
 * the built-in ones, then whatever else was loaded, each name once.
 */
export function refreshSkills(loaded: readonly Skill[], dirs: SkillDirs, disabled: ReadonlySet<string>): Skill[] {
  const off = new Set([...disabled].map(safeReal));
  const { repository, fresh, rest } = readAgain(loaded, dirs, (skill) => !off.has(safeReal(skill.filePath)));
  return firstOfName([...preferOwnOverHidden(repository, fresh), ...fresh, ...rest]);
}

/**
 * The skills a person can call as `/skill:name`, in the same order: also those turned off and those hidden from the
 * model, which are there to be called by hand.
 */
export function skillsByHand(loaded: readonly Skill[], dirs: SkillDirs): Skill[] {
  const { repository, fresh, rest } = readAgain(loaded, dirs, () => true);
  return firstOfName([...repository, ...fresh, ...rest]);
}
