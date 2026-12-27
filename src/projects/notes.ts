// Project-scoped durable notes (`~/.gooko/projects/<id>/memory/notes.md`): append-only, secret-filtered, and deduplicated.

import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { clientError } from "../client-errors.ts";
import type { GookoHome } from "../home.ts";
import type { ProjectNotesInfo } from "../protocol.ts";
import { noteKey, noteLines, SECRET_LIKE } from "../shared/memory-notes.ts";
import { projectsRoot, VALID_PROJECT_ID } from "./common.ts";

export const PROJECT_NOTES_TITLE = "# Project notes";
export const MAX_PROJECT_NOTE_CHARS = 300;

export function projectNotesPath(home: Pick<GookoHome, "root">, projectId: string): string {
  return join(projectsRoot(home), projectId, "memory", "notes.md");
}

function stripBulletAndDate(line: string): string {
  return line
    .trim()
    .replace(/^-\s+/, "")
    .replace(/^\d{4}-\d{2}-\d{2}\s+/, "")
    .trim();
}

export function projectNotesMeta(home: Pick<GookoHome, "root">, projectId: string): ProjectNotesInfo {
  if (!VALID_PROJECT_ID.test(projectId)) throw clientError(`Project not found: ${projectId}`, `找不到这个项目：${projectId}`, "not_found");
  const path = projectNotesPath(home, projectId);
  if (!existsSync(path)) return { path, count: 0 };
  try {
    const stat = statSync(path);
    const content = readFileSync(path, "utf8");
    return { path, count: noteLines(content).length, updatedAt: stat.mtimeMs };
  } catch {
    return { path, count: 0 };
  }
}

export interface AppendProjectNoteResult {
  readonly added: boolean;
  readonly duplicate: boolean;
  readonly path: string;
  readonly count: number;
  readonly line?: string;
}

/** Validates, deduplicates (by normalized `noteKey`), timestamps, and appends a single durable line to `notes.md`. */
export function appendProjectNote(
  home: Pick<GookoHome, "root">,
  projectId: string,
  rawNote: string,
  options?: { readonly today?: string },
): AppendProjectNoteResult {
  if (!VALID_PROJECT_ID.test(projectId)) {
    throw clientError(`Project not found: ${projectId}`, `找不到这个项目：${projectId}`, "not_found");
  }
  if (typeof rawNote !== "string") {
    throw clientError("Project note must be a string", "项目笔记必须是文本");
  }
  const trimmed = rawNote.trim();
  if (!trimmed) {
    throw clientError("Project note cannot be empty", "项目笔记不能为空");
  }
  if (/[\r\n]/.test(trimmed)) {
    throw clientError("Project note must be a single line", "项目笔记必须是单行");
  }
  if (trimmed.length > MAX_PROJECT_NOTE_CHARS) {
    throw clientError(`Project note can be at most ${MAX_PROJECT_NOTE_CHARS} characters`, `项目笔记最多 ${MAX_PROJECT_NOTE_CHARS} 字`);
  }
  if (SECRET_LIKE.some((pattern) => pattern.test(trimmed))) {
    throw clientError("Project notes cannot contain secrets or tokens", "项目笔记不能包含密钥或凭证");
  }
  const fact = stripBulletAndDate(trimmed);
  if (!fact) {
    throw clientError("Project note cannot be empty", "项目笔记不能为空");
  }
  const today = options?.today ?? new Date().toLocaleDateString("en-CA");
  const entry = `- ${today} ${fact}`;
  const path = projectNotesPath(home, projectId);
  const existing = existsSync(path) ? readFileSync(path, "utf8") : "";
  const existingNotes = noteLines(existing);
  const keys = new Set<string>();
  for (const line of existingNotes) {
    keys.add(noteKey(line));
    keys.add(noteKey(stripBulletAndDate(line)));
  }
  if (keys.has(noteKey(entry)) || keys.has(noteKey(fact))) {
    return { added: false, duplicate: true, path, count: existingNotes.length };
  }
  mkdirSync(dirname(path), { recursive: true });
  if (!existing.trim()) {
    writeFileSync(path, `${PROJECT_NOTES_TITLE}\n\n${entry}\n`);
  } else {
    const prefix = existing.endsWith("\n") ? "" : "\n";
    appendFileSync(path, `${prefix}${entry}\n`);
  }
  return { added: true, duplicate: false, path, count: existingNotes.length + 1, line: entry };
}
