// A person's assistants (~/.gooko/users/<user>/assistants/<slug>) and their own Gooko (~/.gooko/users/<user>/gooko):
// SOUL.md, AGENTS.md, memory/ and skills/, each a git repository so every change is versioned; and the person's
// USER.md (~/.gooko/users/<user>/USER.md). Paths come from src/people.ts.

import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { writeFileAtomic } from "./atomic-write.ts";
import { parseAvatarSpec, storedAvatar } from "./avatar-spec.ts";
import { clientError } from "./client-errors.ts";
import { gitAvailable } from "./git-available.ts";
import { readIdentity, renamedSoul } from "./gooko/identity.ts";
import type { GookoHome } from "./home.ts";
import { personAssistantsDir, personUserFile } from "./people.ts";
import type { AssistantInfo, AvatarSpec } from "./protocol.ts";
import { loadPersonSettings } from "./settings.ts";
import { isAssistantColor } from "./shared/assistant-color.ts";
import { assistantConversationId, parseAssistantConversationId } from "./shared/conversation-ids.ts";

const TEMPLATES = fileURLToPath(new URL("../templates/assistant/", import.meta.url));
export const MAX_USER_CONTEXT_CHARS = 20_000;
export const USER_CONTEXT_SOFT_LINES = 60;
export const USER_CONTEXT_SOFT_CHARS = 3_000;
export const MAX_SKILL_BYTES = 64 * 1024;
export const MAX_ASSISTANT_SOUL_CHARS = 20_000;
/** What an assistant's id may look like. Gooko makes one up for each new assistant (`newAssistantId`); it never changes and says nothing about the name. */
export const VALID_ASSISTANT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** Whether a person's own words are Chinese (their reply language), for the text Gooko seeds their homes with. */
export const prefersChinese = (home: Pick<GookoHome, "root">, userId: string): boolean =>
  /chinese|中文/i.test(loadPersonSettings(home, userId).replyLanguage ?? "");

export const assistantDir = (home: Pick<GookoHome, "root">, userId: string, slug: string) => join(personAssistantsDir(home, userId), slug);
export { assistantConversationId, parseAssistantConversationId };
export const assistantSlugFromId = (conversationId: string): string | undefined => parseAssistantConversationId(conversationId)?.slug;
export const sharedDir = (home: GookoHome) => join(home.root, "shared");
export const userFile = (home: Pick<GookoHome, "root">, userId: string) => personUserFile(home, userId);

export interface SaveAssistantInput {
  readonly id?: string;
  readonly name: string;
  readonly description?: string;
  readonly soul?: string;
  /** Checked here (`parseAvatarSpec`); a picture already kept (`resolveAvatarInput`). Null: the initials. */
  readonly avatar?: AvatarSpec | null;
  /** A name in `ASSISTANT_COLORS`. Null: the avatar's. */
  readonly color?: string | null;
  readonly model?: string;
  readonly thinking?: string;
  /** Whose assistant it is. */
  readonly userId: string;
}

interface StoredAssistantConfig {
  id: string;
  name: string;
  description: string;
  avatar?: AvatarSpec;
  color?: string;
  model?: string;
  thinking?: string;
  createdAt: number;
  updatedAt: number;
}

/** A new assistant's id: `a` and eight hex digits, like a person's `u…` (src/accounts.ts). */
function newAssistantId(home: Pick<GookoHome, "root">, userId: string): string {
  for (;;) {
    const id = `a${randomBytes(4).toString("hex")}`;
    if (!existsSync(assistantDir(home, userId, id))) return id;
  }
}

/** Names are how a person and the assistants call each other (`@Name`), so one person's assistants and their Gooko each have their own. */
function assertNameFree(home: Pick<GookoHome, "root">, userId: string, name: string, exceptId?: string): void {
  const wanted = name.toLowerCase();
  const taken =
    readIdentity(home, userId).name.toLowerCase() === wanted || assistantsOf(home, userId).some((a) => a.id !== exceptId && a.name.toLowerCase() === wanted);
  if (taken) throw clientError(`Another assistant is already called ${name}`, `已经有一位助手叫 ${name}`, "conflict");
}

function defaultSpecialistSoul(name: string, description: string): string {
  const focus = description.trim() || "Focus on the work you are given.";
  return `# ${name}\n\n${focus}\n\n- Lead with the answer; be brief and direct, no pleasantries.\n- Stay within your own area; keep what you learn for the long term in your memory/.\n`;
}

function defaultSpecialistAgents(name: string): string {
  return [
    `# ${name}`,
    "",
    "This directory is your isolated, git-versioned home.",
    "",
    "- Keep private domain notes in `memory/` (one topic per Markdown file, `# Title` on line 1, updated in place); never duplicate `<gooko-person>` (`USER.md`) or store secrets.",
    "- Note only what will make you act better later: preferences and corrections, lasting decisions, stable facts, pitfalls, where to find things. Not how far a task has got or choices for a single ticket or PR, snapshots that will change, or what can be looked up again. Search `memory/` before writing; one fact lives in one place. A line ending in `[#812]` came from that message (`read_history`).",
    "- Put reusable workflows in shared skills (`save_skill`), not in `SOUL.md` or `AGENTS.md`; confirm with your person before overwriting or deleting an existing skill or routine.",
    "- Focus on your assigned domain; hand off cross-domain work via `send_to_assistant` (`<gooko-assistants>`).",
    "",
  ].join("\n");
}

/** One assistant of a person, from `users/<user>/assistants/<slug>/assistant.json`. */
export function readAssistant(home: Pick<GookoHome, "root">, userId: string, id: string): AssistantInfo | undefined {
  if (!VALID_ASSISTANT_ID.test(id)) return undefined;
  const dir = assistantDir(home, userId, id);
  const configPath = join(dir, "assistant.json");
  if (!existsSync(configPath)) return undefined;
  try {
    const raw = JSON.parse(readFileSync(configPath, "utf8")) as Partial<StoredAssistantConfig>;
    const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id;
    const soulPath = join(dir, "SOUL.md");
    const soul = existsSync(soulPath) ? readFileSync(soulPath, "utf8") : "";
    const createdAt = typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now();
    const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt;
    const avatar = storedAvatar(raw as { avatar?: unknown; art?: unknown }, "assistant");
    return {
      id,
      conversationId: assistantConversationId(userId, id),
      userId,
      name,
      description: typeof raw.description === "string" ? raw.description : "",
      soul,
      ...(avatar ? { avatar } : {}),
      ...(isAssistantColor(raw.color) ? { color: raw.color } : {}),
      ...(typeof raw.model === "string" && raw.model.trim() ? { model: raw.model.trim() } : {}),
      ...(typeof raw.thinking === "string" && raw.thinking.trim() ? { thinking: raw.thinking.trim() } : {}),
      createdAt,
      updatedAt,
    };
  } catch {
    return undefined;
  }
}

/** One person's assistants (not their own Gooko). */
function assistantsOf(home: Pick<GookoHome, "root">, userId: string): AssistantInfo[] {
  const root = personAssistantsDir(home, userId);
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((entry) => (entry.startsWith(".") ? [] : (readAssistant(home, userId, entry) ?? [])));
}

/** Everyone's assistants (not their own Gooko), oldest first; callers keep the ones of the person they serve. */
export function listAssistants(home: GookoHome): AssistantInfo[] {
  const users = join(home.root, "users");
  if (!existsSync(users)) return [];
  return readdirSync(users)
    .flatMap((userId) => (userId.startsWith(".") ? [] : assistantsOf(home, userId)))
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

/**
 * Creates an assistant (no `id`: Gooko makes one up) or changes the one `id` names, in its git-backed directory, and
 * returns its metadata. A new name reaches SOUL.md and AGENTS.md where the template wrote the old one.
 */
export function saveAssistant(
  home: GookoHome,
  input: SaveAssistantInput,
): { readonly assistant: AssistantInfo; readonly created: boolean; readonly dir: string } {
  const name = input.name.trim();
  if (!name || name.length > 60) throw clientError("The assistant name cannot be empty or longer than 60 characters", "助手名称不能为空且最多 60 字");
  const rawModel = input.model?.trim() || undefined;
  if (rawModel && !/^[^/\s]+\/\S+$/.test(rawModel)) throw clientError(`Use the format provider/model: ${rawModel}`, `模型格式应为 provider/model：${rawModel}`);
  const rawThinking = input.thinking?.trim() || undefined;

  const given = input.id?.trim().toLowerCase();
  const existing = given ? readAssistant(home, input.userId, given) : undefined;
  // An id is never chosen by whoever asks: one that names no assistant is a mistake, not a new assistant.
  if (given && !existing) throw clientError(`Assistant not found: ${given}`, `找不到这个助手：${given}`, "not_found");
  const id = existing?.id ?? newAssistantId(home, input.userId);
  const created = !existing;
  if (name.toLowerCase() !== existing?.name.toLowerCase()) assertNameFree(home, input.userId, name, existing?.id);
  const description = input.description !== undefined ? input.description.trim().slice(0, 240) : (existing?.description ?? "");
  const effectiveModel = input.model !== undefined ? rawModel : existing?.model;
  const effectiveThinking = input.thinking !== undefined ? rawThinking : existing?.thinking;
  const effectiveAvatar = input.avatar === undefined ? existing?.avatar : parseAvatarSpec(input.avatar, "assistant");
  if (input.color && !isAssistantColor(input.color)) throw clientError(`No such color: ${input.color}`, `没有这个颜色：${input.color}`, "invalid_params");
  const effectiveColor = input.color === undefined ? existing?.color : input.color;
  const renamed = existing && existing.name !== name ? { from: existing.name, to: name } : undefined;
  const soulText = input.soul !== undefined ? input.soul.replace(/\r\n/g, "\n") : (existing?.soul ?? defaultSpecialistSoul(name, description));
  const soulRaw = renamed ? renamedSoul(soulText, renamed.from, renamed.to) : soulText;
  if (soulRaw.length > MAX_ASSISTANT_SOUL_CHARS)
    throw clientError(`The personality description can be at most ${MAX_ASSISTANT_SOUL_CHARS} characters`, `性格说明最多 ${MAX_ASSISTANT_SOUL_CHARS} 字`);
  const soul = soulRaw.trim() ? `${soulRaw.trimEnd()}\n` : defaultSpecialistSoul(name, description);

  const now = Date.now();
  const config: StoredAssistantConfig = {
    id,
    name,
    description,
    ...(effectiveAvatar ? { avatar: effectiveAvatar } : {}),
    ...(effectiveColor ? { color: effectiveColor } : {}),
    ...(effectiveModel ? { model: effectiveModel } : {}),
    ...(effectiveThinking ? { thinking: effectiveThinking } : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  const dir = assistantDir(home, input.userId, id);
  mkdirSync(join(dir, "memory"), { recursive: true });
  writeFileAtomic(join(dir, "assistant.json"), `${JSON.stringify(config, null, 2)}\n`);
  writeFileAtomic(join(dir, "SOUL.md"), soul);
  const agentsFile = join(dir, "AGENTS.md");
  if (!existsSync(agentsFile)) writeFileSync(agentsFile, defaultSpecialistAgents(name));
  else if (renamed) {
    const agents = readFileSync(agentsFile, "utf8");
    const next = renamedSoul(agents, renamed.from, renamed.to);
    if (next !== agents) writeFileAtomic(agentsFile, next);
  }
  const ignoreFile = join(dir, ".gitignore");
  if (!existsSync(ignoreFile)) writeFileSync(ignoreFile, "*.tmp.*\n");
  if (!existsSync(join(dir, ".git")) && gitAvailable()) {
    git(dir, "init", "-q", "-b", "main");
  }
  void commitAssistantHome(dir, created ? `init specialist ${id}` : `update specialist ${id}`);
  return { assistant: readAssistant(home, input.userId, id)!, created, dir };
}

/** Deletes one of a person's assistants from disk. */
export function deleteAssistant(home: GookoHome, userId: string, id: string): boolean {
  if (!VALID_ASSISTANT_ID.test(id)) return false;
  const dir = assistantDir(home, userId, id);
  if (!existsSync(join(dir, "assistant.json"))) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}

export function readUserContext(home: Pick<GookoHome, "root">, userId: string): string {
  const file = userFile(home, userId);
  try {
    return existsSync(file) ? readFileSync(file, "utf8") : "";
  } catch {
    return "";
  }
}

export function ownerPromptBlock(home: GookoHome, userId: string): string | undefined {
  const text = readUserContext(home, userId).trim();
  return text ? `<person>\n${text}\n</person>` : undefined;
}

export function userContextSoftWarning(content: string): string | undefined {
  const trimmed = content.trim();
  if (!trimmed) return undefined;
  const lines = trimmed.split("\n").length;
  if (lines <= USER_CONTEXT_SOFT_LINES && trimmed.length <= USER_CONTEXT_SOFT_CHARS) return undefined;
  return `USER.md is now ${lines} lines (${trimmed.length} chars), above the recommended ${USER_CONTEXT_SOFT_LINES}-line / ${USER_CONTEXT_SOFT_CHARS}-char budget. Consider moving main-only details to memory/ so coding-session prompt caches stay lean.`;
}

export function saveUserContext(home: GookoHome, userId: string, content: string): string {
  if (content.length > MAX_USER_CONTEXT_CHARS)
    throw clientError(`The personal note can be at most ${MAX_USER_CONTEXT_CHARS} characters`, `个人资料最多 ${MAX_USER_CONTEXT_CHARS} 字`);
  const file = userFile(home, userId);
  writeFileAtomic(file, content);
  return content;
}

const git = (dir: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=Gooko", "-c", "user.email=gooko@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-C", dir, ...args],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );

/** Ensures `~/.gooko/shared` (the instance's skills, no personal data) is a git repository so every change is versioned. */
export function ensureSharedGit(home: GookoHome): string {
  const dir = sharedDir(home);
  mkdirSync(dir, { recursive: true });
  const ignoreFile = join(dir, ".gitignore");
  if (!existsSync(ignoreFile)) writeFileSync(ignoreFile, "*.tmp.*\n");
  // Without git (no command line tools yet) nothing is versioned; it starts once git is there.
  if (!existsSync(join(dir, ".git")) && gitAvailable()) {
    git(dir, "init", "-q", "-b", "main");
    void commitRepo(dir, "init: shared skills");
  }
  return dir;
}

/**
 * A Gooko home (`dir`) from the templates the first time; never overwrites what is there. `SOUL.md` is the Chinese
 * template for a person who writes Chinese, else the English one. (Built-in skills come from the repository's skills/.)
 */
export function ensureAssistantHome(home: GookoHome, dir: string, chinese = false): string {
  mkdirSync(join(dir, "memory"), { recursive: true });
  mkdirSync(join(dir, "skills"), { recursive: true });
  const templates = { "SOUL.md": chinese ? "SOUL.zh-CN.md" : "SOUL.md", "AGENTS.md": "AGENTS.md" };
  for (const [file, template] of Object.entries(templates)) {
    if (!existsSync(join(dir, file))) copyFileSync(join(TEMPLATES, template), join(dir, file));
  }
  ensureSharedGit(home);
  if (!existsSync(join(dir, ".git")) && gitAvailable()) {
    git(dir, "init", "-q", "-b", "main");
    void commitAssistantHome(dir, "init");
  }
  return dir;
}

/** Commits whatever changed in the home or shared profile. Quiet when nothing changed. */
/** Commits run one after another; shutdown waits for the last (`commitsSettled`). */
let commits: Promise<void> = Promise.resolve();
export const commitsSettled = () => commits;

export function commitAssistantHome(dir: string, message = "update"): Promise<void> {
  return commitRepo(dir, `gooko: ${message}`);
}

export function commitSharedHome(home: GookoHome, message = "update"): Promise<void> {
  ensureSharedGit(home);
  return commitRepo(sharedDir(home), message);
}

/** Commits exactly `paths` (relative to the home) after the commits before it; throws when git fails. */
export function commitHomePaths(dir: string, paths: readonly string[], message: string): Promise<void> {
  // No paths would mean the whole repository to git; no repository: nothing is versioned (no git on this Mac).
  if (paths.length === 0 || !existsSync(join(dir, ".git"))) return Promise.resolve();
  const done = commits.then(async () => {
    const run = gitRunner(dir);
    if (!(await run("status", "--porcelain", "--", ...paths)).trim()) return;
    await run("add", "--", ...paths);
    await run("commit", "-q", "-m", `gooko: ${message}`, "--only", "--", ...paths);
  });
  commits = done.catch(() => undefined);
  return done;
}

function commitRepo(dir: string, fullMessage: string): Promise<void> {
  commits = commits.then(() => commitNow(dir, fullMessage));
  return commits;
}

// Off the event loop, bounded, and without the owner's global signing or hooks (a pinentry prompt would hang it).
const gitRunner =
  (dir: string) =>
  (...args: string[]) =>
    promisify(execFile)(
      "git",
      ["-c", "user.name=Gooko", "-c", "user.email=gooko@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-C", dir, ...args],
      { timeout: 15_000 },
    ).then((r) => r.stdout);

async function commitNow(dir: string, fullMessage: string): Promise<void> {
  if (!existsSync(join(dir, ".git"))) return;
  const run = gitRunner(dir);
  try {
    if (!(await run("status", "--porcelain")).trim()) return;
    await run("add", "-A");
    await run("commit", "-q", "-m", fullMessage);
  } catch (error) {
    console.error(`committing ${dir} failed:`, error);
  }
}

/** The Markdown files under a home's memory/ (sorted, subfolders too), without dot files and symlinks (memory/ itself too). */
export function memoryFiles(dir: string): string[] {
  const root = join(dir, "memory");
  try {
    if (!lstatSync(root).isDirectory()) return [];
  } catch {
    return [];
  }
  const files: string[] = [];
  const walk = (path: string) => {
    const entries = (() => {
      try {
        return readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      } catch {
        return [];
      }
    })();
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const full = join(path, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith(".md")) files.push(full);
    }
  };
  walk(root);
  return files;
}

/** One line per memory file (title and path), at most `maxLines` lines and `maxChars` characters. */
export function memoryIndex(dir: string, maxLines = 120, maxChars = 6000): string {
  const files = memoryFiles(dir);
  if (files.length === 0) return "(no memories yet)";
  const lines: string[] = [];
  let size = 0;
  const headBuf = Buffer.allocUnsafe(512);
  const readFirstLine = (file: string): string => {
    let fd: number | undefined;
    try {
      fd = openSync(file, "r");
      const n = readSync(fd, headBuf, 0, headBuf.length, 0);
      return (
        headBuf
          .subarray(0, n)
          .toString("utf8")
          .split("\n")
          .find((line) => line.trim()) ?? ""
      );
    } catch {
      return "";
    } finally {
      if (fd !== undefined) {
        try {
          closeSync(fd);
        } catch {}
      }
    }
  };
  for (const file of files) {
    const first = readFirstLine(file);
    const line = `- ${relative(dir, file)} — ${first.replace(/^#+\s*/, "").slice(0, 120)}`;
    if (lines.length >= maxLines || size + line.length > maxChars) {
      lines.push(`- … ${files.length - lines.length} more files under memory/ (list them with ls)`);
      break;
    }
    lines.push(line);
    size += line.length + 1;
  }
  return lines.join("\n");
}
