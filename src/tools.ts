// What every conversation gets besides its project: device and browser automation (agent-device for simulators,
// physical devices and desktop apps; agent-browser for web pages and Electron apps over CDP), the skills that explain
// them, and a folder for the evidence it captures (screenshots, recordings).
//
// Skill folders, in order: Gooko's own (this repository's skills/), agent-browser's bundled ones (they match the
// installed version), the owner's shared ones (~/.gooko/shared/skills) and, for a project's sessions, the project's
// (~/.gooko/projects/<id>/skills: where project-specific verification steps live, not in Gooko's code).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { conversationSessionDir, type GookoHome } from "./home.ts";

export const GOOKO_SKILLS = fileURLToPath(new URL("../skills/", import.meta.url));
/** agent-browser's bundled skills that apply to Gooko's work. */
const BROWSER_SKILLS = ["core", "electron", "dogfood"];

const isDir = (path: string) => existsSync(path) && statSync(path).isDirectory();

let found: { dirs: string[]; browserSkills: string[] } | undefined;

/** The folders of the automation CLIs (on the server's PATH, src/login-path.ts) and agent-browser's skills. */
function automation(): { dirs: string[]; browserSkills: string[] } {
  if (found) return found;
  const dirs: string[] = [];
  let browserSkills: string[] = [];
  for (const tool of ["agent-device", "agent-browser"]) {
    try {
      const path = execFileSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8", timeout: 5000 }).trim();
      if (!path) continue;
      dirs.push(dirname(path));
      if (tool === "agent-browser") {
        // Homebrew: bin/agent-browser -> ../Cellar/agent-browser/<v>/bin/agent-browser; the skills are in libexec.
        const data = join(dirname(dirname(realpathSync(path))), "libexec", "skill-data");
        browserSkills = BROWSER_SKILLS.map((name) => join(data, name)).filter(isDir);
      }
    } catch {}
  }
  found = { dirs: [...new Set(dirs)], browserSkills };
  return found;
}

/** Built-in skill roots (Gooko's own skills/ plus agent-browser's bundled skill dirs). */
export function builtinSkillDirs(): readonly { readonly dir: string; readonly label: string }[] {
  const out: { dir: string; label: string }[] = [];
  if (isDir(GOOKO_SKILLS)) out.push({ dir: GOOKO_SKILLS, label: "Gooko" });
  for (const dir of automation().browserSkills) out.push({ dir, label: "agent-browser" });
  return out;
}

export const projectSkillsDir = (home: Pick<GookoHome, "root">, projectId: string): string => join(home.root, "projects", projectId, "skills");

/** `--skill` arguments of a conversation, first the ones used when names clash (extensions/skill-precedence.ts): its project's, the person's own, the shared and the built-in ones. */
export function skillArgs(home: GookoHome, gookoDir: string, projectId?: string): string[] {
  const dirs = [
    ...(projectId ? [projectSkillsDir(home, projectId)] : []),
    join(gookoDir, "skills"),
    join(home.root, "shared", "skills"),
    GOOKO_SKILLS,
    ...automation().browserSkills,
  ];
  return dirs.filter(isDir).flatMap((dir) => ["--skill", dir]);
}

/** PATH with the automation CLIs added after the conversation's own tool versions. */
export function withAutomation(path: string): string {
  const parts = path.split(":");
  return [...parts, ...automation().dirs.filter((dir) => !parts.includes(dir))].join(":");
}

/** Where a conversation saves screenshots and recordings (GOOKO_EVIDENCE_DIR). */
export function evidenceDir(home: GookoHome, conversationId: string): string {
  const dir = join(conversationSessionDir(home, conversationId), "evidence");
  mkdirSync(dir, { recursive: true });
  return dir;
}
