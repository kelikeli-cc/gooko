// What a session, or a routine scoped to a project, loads from its repository. Pi loads AGENTS.md / CLAUDE.md on its own (no project trust needed). Pi's
// trust-gated project resources are refused (`--no-approve`); the plain-text ones among them are passed back in
// explicitly, the executable ones stay out:
//   loaded:  skills (.agents/skills, .pi/skills, .claude/skills), prompt templates (.pi/prompts), .pi/APPEND_SYSTEM.md
//   refused: .pi/extensions (code in the Pi process), .pi/settings.json (can install packages), .pi/mcp.json (starts
//            commands), .pi/SYSTEM.md (would replace Gooko's prompt layers)
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";

export interface ProjectResources {
  /** Its directories with skills, and with prompt templates. */
  readonly skills: readonly string[];
  readonly prompts: readonly string[];
  /** Text to append to Gooko's system-prompt file (the repository's `.pi/APPEND_SYSTEM.md`). */
  readonly appendSystemPrompt?: string;
  /** For the session panel: what was loaded and what was refused. */
  readonly loaded: string[];
  readonly refused: string[];
}

export const SKILL_DIRS = [".agents/skills", ".pi/skills", ".claude/skills"];
const REFUSED = [".pi/extensions", ".pi/settings.json", ".pi/mcp.json", ".pi/SYSTEM.md"];

const isDir = (path: string) => existsSync(path) && statSync(path).isDirectory();

export function projectResources(cwd: string): ProjectResources {
  const skills: string[] = [];
  const loaded: string[] = [];
  const seen = new Set<string>();
  for (const dir of SKILL_DIRS.map((relative) => join(cwd, relative))) {
    if (!isDir(dir)) continue;
    const real = realpathSync(dir);
    if (seen.has(real)) continue;
    seen.add(real);
    skills.push(dir);
    loaded.push(dir);
  }
  const prompts = [join(cwd, ".pi", "prompts")].filter(isDir);
  loaded.push(...prompts);
  const appendPath = join(cwd, ".pi", "APPEND_SYSTEM.md");
  const appendSystemPrompt = readInside(cwd, appendPath, 64 * 1024);
  if (appendSystemPrompt) loaded.push(appendPath);
  const refused = REFUSED.map((relative) => join(cwd, relative)).filter((path) => existsSync(path));
  return { skills, prompts, appendSystemPrompt, loaded, refused };
}

/** A regular file inside the checkout (after symlinks) and not larger than `maxBytes`; otherwise undefined. */
export function readInside(root: string, path: string, maxBytes: number): string | undefined {
  if (!existsSync(path)) return undefined;
  const real = realpathSync(path);
  const base = realpathSync(root);
  if (!real.startsWith(base + sep)) return undefined;
  const stat = statSync(real);
  if (!stat.isFile() || stat.size > maxBytes) return undefined;
  return readFileSync(real, "utf8");
}
