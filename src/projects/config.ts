// Project config loading, editing, script management, git history commits, and folder browsing.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { writeFileAtomic } from "../atomic-write.ts";
import { clientError } from "../client-errors.ts";
import { gitAvailable } from "../git-available.ts";
import type { GookoHome } from "../home.ts";
import type { ProjectDetail, ProjectFolderDetail, ProjectInfo, ProjectScriptDetail } from "../protocol.ts";
import { expandPath, loadPersonSettings, loadSettings } from "../settings.ts";
import {
  canonicalPath,
  folderKeyBase,
  isDir,
  isGit,
  isGitKnown,
  MAX_SCRIPT_BYTES,
  type Project,
  type ProjectFolder,
  type ProjectFolderInput,
  type ProjectInput,
  projectsRoot,
  RESERVED_ENV,
  resolveWithin,
  run,
  slugify,
  VALID_ENV_NAME,
  VALID_PROJECT_ID,
  validateBranchPrefix,
  validateGitRef,
} from "./common.ts";
import { normalizeCopyFiles } from "./copy-files.ts";
import { setDiskFact } from "./disk-facts.ts";
import { projectNotesMeta } from "./notes.ts";
import { defaultBase, hasWarmWorktree } from "./worktrees.ts";

type FolderScriptKind = "setup" | "archive";

/** One use of a script file: a folder's setup or archive, or a project's start script. */
interface ScriptUse {
  readonly project: string;
  readonly folder?: string;
  readonly kind: FolderScriptKind | "start";
}

/** Who else uses `file` (labels such as `Shop · web-app`), leaving out `self`. */
function sharedScriptUsers(projects: readonly Project[], file: string, self: ScriptUse): string[] {
  const target = canonicalPath(file);
  const users: string[] = [];
  const add = (label: string) => {
    if (!users.includes(label)) users.push(label);
  };
  const same = (f?: string) => Boolean(f) && canonicalPath(f!) === target;
  for (const project of projects) {
    if (same(project.start) && !(self.project === project.id && self.kind === "start")) add(project.title);
    for (const folder of project.folders) {
      const label = project.folders.length > 1 ? `${project.title} · ${folder.name}` : project.title;
      for (const kind of ["setup", "archive"] as const) {
        const ref = kind === "setup" ? folder.setupFile : folder.archiveFile;
        if (!same(ref)) continue;
        const isSelf =
          self.project === project.id && self.kind === kind && self.folder !== undefined && canonicalPath(self.folder) === canonicalPath(folder.path);
        if (!isSelf) add(label);
      }
    }
  }
  return users;
}

function readScriptContent(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

interface StoredFolderEntry {
  path: string;
  base?: string;
  worktree?: boolean;
  /** Script file names, relative to the project's config directory. */
  setup?: string;
  archive?: string;
  copyFiles?: string[];
}

const textOf = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

function parseStoredFolders(raw: Record<string, unknown>): StoredFolderEntry[] {
  const list: unknown[] = Array.isArray(raw.folders) ? raw.folders : [];
  const seen = new Set<string>();
  const out: StoredFolderEntry[] = [];
  for (const item of list) {
    const obj: Record<string, unknown> =
      typeof item === "string" ? { path: item } : item && typeof item === "object" && !Array.isArray(item) ? (item as Record<string, unknown>) : {};
    const rawPath = textOf(obj.path);
    if (!rawPath) continue;
    const expanded = expandPath(rawPath);
    const key = canonicalPath(expanded);
    if (seen.has(key)) continue;
    seen.add(key);
    const base = textOf(obj.base);
    const setup = textOf(obj.setup);
    const archive = textOf(obj.archive);
    const copyFiles = Array.isArray(obj.copyFiles) ? obj.copyFiles.filter((v): v is string => typeof v === "string" && v.trim().length > 0) : [];
    out.push({
      path: expanded,
      ...(base ? { base } : {}),
      ...(typeof obj.worktree === "boolean" ? { worktree: obj.worktree } : {}),
      ...(setup ? { setup } : {}),
      ...(archive ? { archive } : {}),
      ...(copyFiles.length ? { copyFiles } : {}),
    });
  }
  return out;
}

/** `name`, or `name` with -2, -3... before the extension when a file of that name already exists. */
function freeScriptName(projectDir: string, name: string): string {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 1; ; n += 1) {
    const candidate = n === 1 ? name : `${stem}-${n}${ext}`;
    if (!existsSync(join(projectDir, candidate))) return candidate;
  }
}

interface ProjectsCacheEntry {
  readonly signature: string;
  readonly checkedAt: number;
  readonly projects: Project[];
}

const projectsCache = new Map<string, ProjectsCacheEntry>();
const PROJECTS_CACHE_TTL_MS = 30_000;

export function loadProjects(home: Pick<GookoHome, "root">): Project[] {
  const root = projectsRoot(home);
  if (!existsSync(root)) {
    projectsCache.delete(root);
    return [];
  }
  const settings = loadSettings(home);
  const ids = readdirSync(root).sort();
  const sigParts: string[] = [settings.worktreeRoot, settings.branchPrefix];
  for (const id of ids) {
    const file = join(root, id, "project.json");
    try {
      const st = statSync(file);
      sigParts.push(`${id}:${st.mtimeMs}:${st.size}`);
    } catch {
      // no project.json in this folder
    }
  }
  const signature = sigParts.join("\0");
  const now = Date.now();
  const cached = projectsCache.get(root);
  if (cached && cached.signature === signature && now - cached.checkedAt < PROJECTS_CACHE_TTL_MS) {
    return cached.projects;
  }
  const projects: Project[] = [];
  for (const id of ids) {
    const projectDir = join(root, id);
    const file = join(projectDir, "project.json");
    if (!existsSync(file)) continue;
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      const text = (key: string) => (typeof raw[key] === "string" && raw[key] ? (raw[key] as string) : undefined);
      const storedFolders = parseStoredFolders(raw);
      if (storedFolders.length === 0) throw new Error("folders is empty");
      // Asked every time the cached list expires: from memory, never waiting on the folder's volume.
      const forgetList = () => projectsCache.delete(root);
      const hasGit = storedFolders.some((f) => isGitKnown(f.path, forgetList));
      const projectWorktree = hasGit && raw.worktree !== false;
      const keys = new Set<string>();
      const folders: ProjectFolder[] = storedFolders.map((entry, idx) => {
        const git = isGitKnown(entry.path, forgetList);
        const primary = idx === 0;
        const defaultWorktree = git && (primary ? projectWorktree : entry.worktree === true);
        const name = basename(entry.path) || entry.path;
        const keyBase = folderKeyBase(name);
        let key = keyBase;
        for (let n = 2; keys.has(key); n += 1) key = `${keyBase}_${n}`;
        keys.add(key);
        return {
          path: entry.path,
          name,
          key,
          git,
          primary,
          ...(git && entry.base ? { base: entry.base } : {}),
          defaultWorktree,
          copyFiles: entry.copyFiles ?? [],
          ...(entry.setup ? { setupFile: resolve(projectDir, entry.setup) } : {}),
          ...(entry.archive ? { archiveFile: resolve(projectDir, entry.archive) } : {}),
        };
      });
      const primary = folders[0]!;
      const start = text("start");
      const env =
        raw.env && typeof raw.env === "object"
          ? Object.fromEntries(Object.entries(raw.env).filter((e): e is [string, string] => typeof e[1] === "string" && !RESERVED_ENV.test(e[0])))
          : {};
      const worktrees = text("worktrees") ? expandPath(text("worktrees")!) : undefined;
      if (worktrees && !isAbsolute(worktrees)) throw new Error(`worktrees must be an absolute path: ${worktrees}`);
      const userId = text("user");
      if (!userId) throw new Error("project.json has no user");
      projects.push({
        id,
        userId,
        title: text("title") ?? id,
        folders,
        repo: primary.path,
        git: primary.git,
        hasGit,
        worktree: projectWorktree,
        warmPool: primary.git && raw.warmPool === true,
        base: primary.base,
        worktrees: worktrees ?? join(settings.worktreeRoot, id),
        branchPrefix: text("branchPrefix") ?? settings.branchPrefix,
        ownBranchPrefix: text("branchPrefix"),
        start: start ? resolve(projectDir, start) : undefined,
        env,
        instructions: text("instructions"),
        prFollow: parsePrFollow(raw.prFollow),
      });
    } catch (error) {
      console.error(`project ${id}: ${String(error)}`);
    }
  }
  projectsCache.set(root, { signature, checkedAt: now, projects });
  return projects;
}

function parsePrFollow(raw: unknown): Project["prFollow"] {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const ignoredChecks = Array.isArray(obj.ignoredChecks)
    ? obj.ignoredChecks.filter((name): name is string => typeof name === "string" && name.trim() !== "").map((name) => name.trim())
    : [];
  const instructions = typeof obj.instructions === "string" && obj.instructions.trim() ? obj.instructions.trim().slice(0, 2000) : undefined;
  return { ignoredChecks, ...(instructions ? { instructions } : {}), ...(typeof obj.auto === "boolean" ? { auto: obj.auto } : {}) };
}

/** The project's source folder that `path` is (or the worktree of, given its repository path). */
export function projectFolder(project: Project | undefined, path: string): ProjectFolder | undefined {
  if (!project) return undefined;
  const real = canonicalPath(path);
  return project.folders.find((f) => canonicalPath(f.path) === real);
}

function scriptDetail(projects: readonly Project[], file: string | undefined, self: ScriptUse): ProjectScriptDetail {
  return file
    ? { content: readScriptContent(file), path: file, source: "file", sharedWith: sharedScriptUsers(projects, file, self) }
    : { content: "", source: "none", sharedWith: [] };
}

/** Every project as the app's project list shows it. */
export function projectInfos(home: GookoHome): ProjectInfo[] {
  return loadProjects(home).map((p) => ({
    id: p.id,
    userId: p.userId,
    title: p.title,
    path: p.repo,
    folders: p.folders,
    git: p.git,
    hasGit: p.hasGit,
    worktree: p.worktree,
    warmPool: p.warmPool,
    warmReady: p.warmPool ? hasWarmWorktree(p) : false,
    base: p.base,
    branchPrefix: p.ownBranchPrefix ?? "",
    startFile: p.start,
    env: p.env,
    instructions: p.instructions,
  }));
}

/** Full project details for the project settings page and Gooko's project tools. */
export function getProjectDetail(
  home: GookoHome,
  id: string,
  preloaded?: { readonly projects?: readonly Project[]; readonly settings?: ReturnType<typeof loadSettings> },
): ProjectDetail {
  if (!VALID_PROJECT_ID.test(id)) throw clientError(`Project not found: ${id}`, `找不到这个项目：${id}`, "not_found");
  const projects = preloaded?.projects ?? loadProjects(home);
  const project = projects.find((p) => p.id === id);
  if (!project) throw clientError(`Project not found: ${id}`, `找不到这个项目：${id}`, "not_found");
  const settings = preloaded?.settings ?? loadSettings(home);
  const folders: ProjectFolderDetail[] = project.folders.map((folder) => ({
    ...folder,
    scripts: {
      setup: scriptDetail(projects, folder.setupFile, { project: project.id, folder: folder.path, kind: "setup" }),
      archive: scriptDetail(projects, folder.archiveFile, { project: project.id, folder: folder.path, kind: "archive" }),
    },
  }));

  return {
    id: project.id,
    title: project.title,
    path: project.repo,
    folders,
    git: project.git,
    hasGit: project.hasGit,
    worktree: project.worktree,
    warmPool: project.warmPool,
    warmReady: project.warmPool ? hasWarmWorktree(project) : false,
    base: project.base,
    branchPrefix: project.ownBranchPrefix ?? "",
    worktrees: project.worktrees,
    env: project.env,
    instructions: project.instructions,
    scripts: { start: scriptDetail(projects, project.start, { project: project.id, kind: "start" }) },
    notes: projectNotesMeta(home, project.id),
    ...(project.prFollow.auto === undefined ? {} : { autoFollowPrs: project.prFollow.auto }),
    inherited: {
      branchPrefix: settings.branchPrefix,
      worktreeRoot: settings.worktreeRoot,
      autoFollowPrs: loadPersonSettings(home, project.userId).autoFollowPrs,
    },
  };
}

/**
 * Writes `content` to the script file `holder[field]` names (inside the projects root), creating `defaultName` when
 * there is none. "" removes the reference and returns the file, which the caller deletes once the new config is
 * saved and nothing uses it any more.
 */
function saveScriptFile<K extends string>(
  root: string,
  projectDir: string,
  holder: Partial<Record<K, unknown>>,
  field: K,
  content: string,
  defaultName: string,
): string | undefined {
  const existingRef = typeof holder[field] === "string" && holder[field] ? resolve(projectDir, holder[field] as string) : undefined;

  if (!content.trim()) {
    delete holder[field];
    return existingRef ? resolveWithin(root, existingRef) : undefined;
  }

  if (Buffer.byteLength(content, "utf8") > MAX_SCRIPT_BYTES) {
    throw clientError("The script cannot be larger than 256 KB", "脚本内容不能超过 256 KB");
  }

  if (existingRef) {
    const safe = resolveWithin(root, existingRef);
    if (!safe) {
      throw clientError(
        `The script is outside the project’s settings folder and can’t be edited in the app: ${existingRef}`,
        `脚本文件不在项目配置目录内，无法在应用里修改：${existingRef}`,
      );
    }
    let mode: number | undefined;
    try {
      mode = statSync(safe).mode & 0o777;
    } catch {
      mode = 0o755;
    }
    writeFileAtomic(safe, content, mode);
    return undefined;
  }

  const name = freeScriptName(projectDir, defaultName);
  writeFileAtomic(join(projectDir, name), content, 0o755);
  holder[field] = name;
  return undefined;
}

async function normalizeProjectFolders(
  inputs: readonly (string | ProjectFolderInput)[],
  existingByReal: ReadonlyMap<string, StoredFolderEntry>,
  env?: NodeJS.ProcessEnv,
): Promise<StoredFolderEntry[]> {
  const seen = new Set<string>();
  const resolved: { path: string; base?: string; worktree?: boolean }[] = [];
  for (const item of inputs) {
    const rawPath = typeof item === "string" ? item.trim() : item?.path?.trim();
    const expanded = rawPath ? expandPath(rawPath) : "";
    if (!expanded || !isAbsolute(expanded) || !isDir(expanded)) {
      throw rawPath
        ? clientError(`Folder does not exist: ${rawPath}`, `文件夹不存在：${rawPath}`, "not_found")
        : clientError("Choose an existing folder on the computer running Gooko", "请选择运行 Gooko 的电脑上已有的文件夹");
    }
    const real = realpathSync(expanded);
    if (seen.has(real)) continue;
    seen.add(real);
    const prev = existingByReal.get(real);
    const explicitBase = typeof item === "string" ? undefined : item.base;
    const explicitWorktree = typeof item === "string" ? undefined : item.worktree;
    let base: string | undefined;
    if (explicitBase !== undefined) {
      base = explicitBase.trim() ? validateGitRef(explicitBase, "base") : undefined;
    } else if (prev?.base) {
      base = prev.base;
    }
    const worktree = explicitWorktree !== undefined ? explicitWorktree : prev?.worktree;
    resolved.push({ path: real, base, worktree });
  }
  if (resolved.length === 0) throw clientError("Add at least one source folder", "请至少添加一个源文件夹");
  const out: StoredFolderEntry[] = [];
  for (let i = 0; i < resolved.length; i += 1) {
    const item = resolved[i]!;
    const prev = existingByReal.get(item.path);
    const git = isGit(item.path);
    // Just read for this save: what the project list is built from next knows it too.
    setDiskFact(`git:${item.path}`, git);
    if (git && !existingByReal.has(item.path) && !gitAvailable())
      throw clientError(
        "Git isn’t installed on the computer running Gooko, so a Git folder can’t be added yet. Install Apple’s command line tools there (xcode-select --install), then try again.",
        "运行 Gooko 的电脑还没装 Git，暂时不能添加 Git 文件夹。先在那里安装 Apple 命令行工具（xcode-select --install）再试。",
        "not_configured",
      );
    let base = git ? item.base : undefined;
    if (git && base === undefined && !existingByReal.has(item.path)) {
      base = await defaultBase(item.path, env);
    }
    out.push({
      path: item.path,
      ...(base ? { base } : {}),
      ...(i > 0 && git && item.worktree === true ? { worktree: true } : {}),
      // Scripts and copyFiles belong to the folder: they follow it when folders are reordered.
      ...(prev?.setup ? { setup: prev.setup } : {}),
      ...(prev?.archive ? { archive: prev.archive } : {}),
      ...(prev?.copyFiles?.length ? { copyFiles: prev.copyFiles } : {}),
    });
  }
  return out;
}

/** Creates (no id) or updates a project's config; keys not given stay as they were. Returns its id. */
export async function saveProject(home: GookoHome, input: ProjectInput, env?: NodeJS.ProcessEnv): Promise<string> {
  // Validate pure fields up front before touching disk or reserving a new project directory.
  if (input.env !== undefined && Object.keys(input.env).length > 0) {
    const names = Object.keys(input.env);
    const invalid = names.filter((name) => !VALID_ENV_NAME.test(name));
    if (invalid.length)
      throw clientError(`Invalid environment variable names: ${invalid.join(", ")}`, `环境变量名不合法：${invalid.join("、")}`, "invalid_params");
    const reserved = names.filter((name) => RESERVED_ENV.test(name));
    if (reserved.length)
      throw clientError(
        `Gooko manages these environment variables; a project cannot set them: ${reserved.join(", ")}`,
        `这些环境变量由 Gooko 管理，项目里不能设置：${reserved.join("、")}`,
      );
  }
  const normalizedCopyFiles = input.copyFiles !== undefined ? normalizeCopyFiles(input.copyFiles) : undefined;
  for (const script of [input.setupScript, input.startScript, input.archiveScript]) {
    if (script?.trim() && Buffer.byteLength(script, "utf8") > MAX_SCRIPT_BYTES)
      throw clientError("The script cannot be larger than 256 KB", "脚本内容不能超过 256 KB");
  }

  const root = projectsRoot(home);
  let id = input.id;
  let createdDir = false;
  let raw: Record<string, unknown> = {};
  const folderInputs = input.folders ?? (input.path !== undefined ? [input.path] : undefined);
  let folders: StoredFolderEntry[];

  if (id) {
    if (!VALID_PROJECT_ID.test(id) || !existsSync(join(root, id, "project.json")))
      throw clientError(`Project not found: ${id}`, `找不到这个项目：${id}`, "not_found");
    raw = JSON.parse(readFileSync(join(root, id, "project.json"), "utf8")) as Record<string, unknown>;
    const existingFolders = parseStoredFolders(raw);
    const existingByReal = new Map(existingFolders.map((f) => [canonicalPath(f.path), f]));
    folders = folderInputs ? await normalizeProjectFolders(folderInputs, existingByReal, env) : existingFolders;
  } else {
    if (!folderInputs || folderInputs.length === 0) throw clientError("Add at least one source folder", "请至少添加一个源文件夹");
    folders = await normalizeProjectFolders(folderInputs, new Map(), env);
  }
  if (folders.length === 0) throw clientError("Add at least one source folder", "请至少添加一个源文件夹");
  if (input.base !== undefined) {
    const { base: _removed, ...rest } = folders[0]!;
    folders[0] = isGit(rest.path) && input.base.trim() ? { ...rest, base: validateGitRef(input.base, "base") } : rest;
  }
  const targetIndex = input.folder ? folders.findIndex((f) => canonicalPath(f.path) === canonicalPath(expandPath(input.folder!))) : 0;
  if (targetIndex < 0) throw clientError(`The project has no source folder ${input.folder}`, `项目里没有这个源文件夹：${input.folder}`, "not_found");
  const sourceFolder = (path: string) => {
    const found = folders.find((f) => canonicalPath(f.path) === canonicalPath(expandPath(path)));
    if (!found) throw clientError(`The project has no source folder ${path}`, `项目里没有这个源文件夹：${path}`, "not_found");
    return found;
  };

  if (!id) {
    // A name in Chinese has no letters for it: the folder's, then.
    const named = [input.title, basename(folders[0]!.path)].find((name) => /[a-z0-9]/i.test(name ?? ""));
    const slug = slugify(named ?? "project");
    mkdirSync(root, { recursive: true });
    for (let n = 1; ; n += 1) {
      id = n === 1 ? slug : `${slug}-${n}`;
      try {
        mkdirSync(join(root, id));
        createdDir = true;
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    raw = { title: input.title?.trim() || basename(folders[0]!.path) };
  }
  const projectDir = join(root, id);
  try {
    mkdirSync(projectDir, { recursive: true });

    for (const key of ["title", "worktree", "warmPool", "branchPrefix", "env", "instructions"] as const) {
      const value = input[key];
      if (value === undefined) continue;
      if (value === "" || (typeof value === "object" && Object.keys(value).length === 0)) {
        delete raw[key];
      } else if (key === "branchPrefix" && typeof value === "string") {
        const cleaned = validateBranchPrefix(value);
        if (cleaned) raw[key] = cleaned;
        else delete raw[key];
      } else {
        raw[key] = value;
      }
    }

    if (input.autoFollowPrs !== undefined) {
      const { auto: _auto, ...rules } = raw.prFollow && typeof raw.prFollow === "object" ? (raw.prFollow as Record<string, unknown>) : {};
      const prFollow = input.autoFollowPrs === null ? rules : { ...rules, auto: input.autoFollowPrs };
      if (Object.keys(prFollow).length) raw.prFollow = prFollow;
      else delete raw.prFollow;
    }

    const target = folders[targetIndex]!;
    if (normalizedCopyFiles !== undefined) {
      if (normalizedCopyFiles.length === 0) delete target.copyFiles;
      else target.copyFiles = normalizedCopyFiles;
    }
    for (const kind of ["setup", "archive"] as const) {
      const from = kind === "setup" ? input.setupFrom : input.archiveFrom;
      if (from === undefined) continue;
      const ref = sourceFolder(from)[kind];
      if (!ref)
        throw kind === "setup"
          ? clientError("That folder has no setup script", "那个文件夹没有初始化脚本")
          : clientError("That folder has no cleanup script", "那个文件夹没有清理脚本");
      target[kind] = ref;
    }

    // Script files no longer referenced here: deleted after the config is saved, if nothing else uses them.
    const released: string[] = [];
    const suffix = targetIndex === 0 ? "" : `-${slugify(basename(target.path))}`;
    if (input.setupScript !== undefined) {
      const file = saveScriptFile(root, projectDir, target, "setup", input.setupScript, `setup${suffix}.sh`);
      if (file) released.push(file);
    }
    if (input.archiveScript !== undefined) {
      const file = saveScriptFile(root, projectDir, target, "archive", input.archiveScript, `archive${suffix}.sh`);
      if (file) released.push(file);
    }
    if (input.startScript !== undefined) {
      const file = saveScriptFile(root, projectDir, raw, "start", input.startScript, "start.sh");
      if (file) released.push(file);
    }

    raw.folders = folders;
    raw.user ??= input.userId;
    writeFileAtomic(join(projectDir, "project.json"), `${JSON.stringify(raw, null, 2)}\n`);
    if (released.length) {
      const projects = loadProjects(home);
      for (const file of released) {
        if (!existsSync(file) || sharedScriptUsers(projects, file, { project: "", kind: "start" }).length > 0) continue;
        try {
          unlinkSync(file);
        } catch {}
      }
    }
    return id;
  } catch (error) {
    if (createdDir) {
      try {
        rmSync(projectDir, { recursive: true, force: true });
      } catch {}
    }
    throw error;
  }
}

/** Removes a project's config (its folder and worktrees stay). */
export function removeProjectConfig(home: GookoHome, id: string): void {
  const file = join(projectsRoot(home), id, "project.json");
  if (!VALID_PROJECT_ID.test(id) || !existsSync(file)) throw clientError(`Project not found: ${id}`, `找不到这个项目：${id}`, "not_found");
  renameSync(file, `${file}.removed`);
}

/** Merges partial env updates (`envSet` + `envUnset`) onto a project's existing env map. */
export function mergeProjectEnv(
  current: Readonly<Record<string, string>>,
  envSet?: Readonly<Record<string, string>>,
  envUnset?: readonly string[],
): Record<string, string> {
  const next: Record<string, string> = { ...current };
  for (const key of envUnset ?? []) delete next[key];
  for (const [key, value] of Object.entries(envSet ?? {})) next[key] = value;
  return next;
}

/** Summarizes which fields changed between two `ProjectDetail` snapshots (for Gooko's tool replies). */
export function summarizeProjectChanges(before: ProjectDetail, after: ProjectDetail): { changed: string[]; summary: string } {
  const changed: string[] = [];
  const notes: string[] = [];
  if (before.title !== after.title) {
    changed.push("title");
    notes.push(`title: ${before.title} -> ${after.title}`);
  }
  const folderSig = (d: ProjectDetail) => d.folders.map((f) => `${f.path}:${f.base ?? ""}:${f.defaultWorktree ? 1 : 0}`).join("|");
  if (folderSig(before) !== folderSig(after)) {
    changed.push("folders");
    notes.push(`folders: ${before.folders.length} -> ${after.folders.length} (primary: ${after.folders[0]?.name ?? after.path})`);
  }
  if (before.worktree !== after.worktree) {
    changed.push("worktree");
    notes.push(`worktree: ${before.worktree} -> ${after.worktree}`);
  }
  if (before.base !== after.base) {
    changed.push("base");
    notes.push(`base: ${before.base ?? "(none)"} -> ${after.base ?? "(none)"}`);
  }
  if (before.branchPrefix !== after.branchPrefix) {
    changed.push("branchPrefix");
    notes.push(`branchPrefix: ${before.branchPrefix || "(inherit)"} -> ${after.branchPrefix || "(inherit)"}`);
  }
  const beforeFolders = new Map(before.folders.map((f) => [f.path, f]));
  const lines = (text: string) => text.split("\n").length;
  for (const folder of after.folders) {
    const prev = beforeFolders.get(folder.path);
    const prevCopy = prev?.copyFiles ?? [];
    if (JSON.stringify(prevCopy) !== JSON.stringify(folder.copyFiles)) {
      if (!changed.includes("copyFiles")) changed.push("copyFiles");
      notes.push(`copyFiles [${folder.name}]: ${prevCopy.length} -> ${folder.copyFiles.length} patterns`);
    }
    for (const kind of ["setup", "archive"] as const) {
      const was = prev?.scripts[kind];
      const now = folder.scripts[kind];
      if ((was?.content ?? "") === now.content && (was?.path ?? "") === (now.path ?? "")) continue;
      const field = `${kind}Script`;
      if (!changed.includes(field)) changed.push(field);
      notes.push(now.content ? `${field} [${folder.name}] (${lines(now.content)} lines)` : `${field} [${folder.name}] removed`);
    }
  }
  if (JSON.stringify(before.env) !== JSON.stringify(after.env)) {
    changed.push("env");
    const added = Object.keys(after.env).filter((k) => !(k in before.env));
    const removed = Object.keys(before.env).filter((k) => !(k in after.env));
    const updated = Object.keys(after.env).filter((k) => k in before.env && before.env[k] !== after.env[k]);
    const parts = [
      added.length ? `+${added.join(",")}` : "",
      updated.length ? `~${updated.join(",")}` : "",
      removed.length ? `-${removed.join(",")}` : "",
    ].filter(Boolean);
    notes.push(`env: ${parts.join(" ") || "updated"}`);
  }
  if (before.scripts.start.content !== after.scripts.start.content) {
    changed.push("startScript");
    notes.push(after.scripts.start.content ? `startScript (${lines(after.scripts.start.content)} lines)` : "startScript removed");
  }
  if (before.warmPool !== after.warmPool) {
    changed.push("warmPool");
    notes.push(`warmPool: ${before.warmPool} -> ${after.warmPool}`);
  }
  if ((before.instructions ?? "") !== (after.instructions ?? "")) {
    changed.push("instructions");
    notes.push(after.instructions ? `instructions (${after.instructions.length} chars)` : "instructions cleared");
  }
  return { changed, summary: notes.length ? notes.join("; ") : "no changes" };
}

const PROJECTS_GIT_ARGS = ["-c", "user.name=Gooko", "-c", "user.email=gooko@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"];
let projectCommits: Promise<void> = Promise.resolve();
export const projectCommitsSettled = () => projectCommits;

/** Ensures `~/.gooko/projects` is a git repository with `.gitignore` ignoring atomic temp files. */
export function ensureProjectsGit(home: GookoHome): string {
  const root = projectsRoot(home);
  mkdirSync(root, { recursive: true });
  const ignoreFile = join(root, ".gitignore");
  if (!existsSync(ignoreFile)) writeFileSync(ignoreFile, "*.tmp.*\n");
  if (!existsSync(join(root, ".git")) && gitAvailable()) {
    try {
      execFileSync("git", [...PROJECTS_GIT_ARGS, "-C", root, "init", "-q", "-b", "main"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      void commitProjectsHome(home, "init: projects config history");
    } catch (error) {
      console.error(`initializing git in ${root} failed:`, error);
    }
  }
  return root;
}

/** Queues a serial git commit for `~/.gooko/projects`; quiet when nothing changed. */
export function commitProjectsHome(home: GookoHome, message: string): Promise<void> {
  const root = projectsRoot(home);
  if (!existsSync(join(root, ".git"))) ensureProjectsGit(home);
  projectCommits = projectCommits.then(() => commitProjectsNow(root, message));
  return projectCommits;
}

async function commitProjectsNow(root: string, message: string): Promise<void> {
  const runGit = (...args: string[]) => run("git", [...PROJECTS_GIT_ARGS, "-C", root, ...args], { timeout: 15_000 }).then((r) => r.stdout);
  try {
    if (!existsSync(join(root, ".git"))) return;
    if (!(await runGit("status", "--porcelain")).trim()) return;
    await runGit("add", "-A");
    await runGit("commit", "-q", "-m", message);
  } catch (error) {
    console.error(`committing ${root} failed:`, error);
  }
}

/**
 * Folders under `path` (or the browse roots) for "New project": git repositories marked, newest first. Where sessions'
 * worktrees go is left out of its parent's list (everyone's sessions, not projects); typing its path still opens it.
 */
export function browse(home: GookoHome, path?: string): { path?: string; folders: { path: string; name: string; git: boolean }[] } {
  const expanded = path?.trim() ? expandPath(path.trim()) : undefined;
  const settings = loadSettings(home);
  const roots = expanded ? [expanded] : settings.browseRoots;
  const hidden = canonicalPath(settings.worktreeRoot);
  const folders: { path: string; name: string; git: boolean; mtime: number }[] = [];
  for (const root of roots) {
    if (!isAbsolute(root) || !isDir(root)) continue;
    let names: string[];
    try {
      names = readdirSync(root);
    } catch (error) {
      if (expanded) throw error;
      continue;
    }
    for (const name of names) {
      if (name.startsWith(".")) continue;
      const full = join(root, name);
      if (canonicalPath(full) === hidden) continue;
      try {
        const stat = statSync(full);
        if (stat.isDirectory()) folders.push({ path: full, name, git: isGit(full), mtime: stat.mtimeMs });
      } catch {}
    }
  }
  folders.sort((a, b) => b.mtime - a.mtime);
  return { path: expanded, folders: folders.slice(0, 300).map(({ mtime: _m, ...folder }) => folder) };
}
