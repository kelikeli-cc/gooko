// What a session's Pi loads from its folders besides the working directory (which Pi reads itself): the AGENTS.md of
// its other worktrees and the skills of every attached folder. The bridge asks for it on every turn, so a worktree
// added mid-session counts from its next turn without restarting the Pi child. Also what a session may change in its
// own project.

import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { clientError } from "../client-errors.ts";
import { readInside, SKILL_DIRS } from "../project.ts";
import type { ConversationRow } from "../store.ts";

/** Shared budget for the other worktrees' instructions (Codex's `project_doc_max_bytes` default). */
export const WORKSPACE_INSTRUCTIONS_BUDGET = 32 * 1024;
const INSTRUCTION_FILES = ["AGENTS.override.md", "AGENTS.md", "CLAUDE.md"];

export interface WorkspaceContext {
  /** Instructions of the session's other worktrees, each under its own path (Pi renders the path with it). */
  readonly contextFiles: readonly { readonly path: string; readonly content: string }[];
  /** Instruction files left out over the budget: the agent is told to read them before changing that repository. */
  readonly omitted: readonly string[];
  /** Skill directories of the other worktrees and the reference folders. */
  readonly skillDirs: readonly string[];
}

const isDir = (path: string) => existsSync(path) && statSync(path).isDirectory();

export function workspaceContext(row: ConversationRow, budget = WORKSPACE_INSTRUCTIONS_BUDGET): WorkspaceContext {
  const worktrees = row.workspaces.filter((w) => w.worktree && w.path !== row.cwd && isDir(w.path)).map((w) => w.path);
  const worktreeSet = new Set(worktrees);
  const references = row.extraDirs.filter((d) => d !== row.cwd && !worktreeSet.has(d) && isDir(d));
  const contextFiles: { path: string; content: string }[] = [];
  const omitted: string[] = [];
  let left = budget;
  for (const dir of worktrees) {
    const file = INSTRUCTION_FILES.map((name) => join(dir, name)).find((path) => existsSync(path));
    if (!file) continue;
    // Larger than the whole budget: left out without reading it, the agent reads it when needed.
    const content = statSync(file).size > budget ? "" : readInside(dir, file, budget);
    if (content === undefined) continue;
    const size = content ? Buffer.byteLength(content, "utf8") : Number.POSITIVE_INFINITY;
    if (size > left) {
      omitted.push(file);
      continue;
    }
    left -= size;
    contextFiles.push({ path: file, content });
  }
  const skillDirs = [...worktrees, ...references].flatMap((dir) => SKILL_DIRS.map((sub) => join(dir, sub)).filter(isDir));
  return { contextFiles, omitted, skillDirs };
}

/** What a coding session may change in its own project with `save_project`: not its folders or git defaults. */
const SESSION_PROJECT_FIELDS = new Set([
  "project",
  "folder",
  "copy_files",
  "setup_script",
  "setup_from",
  "archive_script",
  "archive_from",
  "start_script",
  "env_set",
  "env_unset",
  "instructions",
]);

/** Points a session's `get_project` / `save_project` at its own project and refuses fields it may not change. */
export function scopeToOwnProject(row: ConversationRow, method: string, input: Record<string, unknown>): void {
  if (!row.project) throw clientError("This session does not belong to a project", "这个会话不属于任何项目");
  if (input.project !== undefined && input.project !== row.project)
    throw clientError("A session can only read and change its own project", "会话只能读写自己所在的项目");
  input.project = row.project;
  const refused = method === "save_project" ? Object.keys(input).filter((key) => !SESSION_PROJECT_FIELDS.has(key)) : [];
  if (refused.length)
    throw clientError(
      `A session cannot change these project settings: ${refused.join(", ")} (ask the assistant, or change them in the app)`,
      `会话里不能改这些项目设置：${refused.join(", ")}（让助手改，或在 App 里改）`,
    );
}
