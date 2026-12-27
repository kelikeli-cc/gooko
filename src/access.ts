// Who may call what (docs/multi-user.md §4.3). Every request method says what it touches; the server checks that before
// running it. Someone else's conversation, schedule or device answers as if it did not exist.

import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { clientError, invalidParams } from "./client-errors.ts";
import { normalizeHostPath } from "./files/target.ts";
import { loadProjects, type Project } from "./projects.ts";
import type { RequestMethod, UserRole } from "./protocol.ts";
import { PERSONAL_MODEL_KEYS } from "./settings.ts";
import { type IdKind, methodSpec } from "./shared/methods.ts";
import type { Store } from "./store.ts";

export interface Principal {
  readonly userId: string;
  readonly role: UserRole;
}

/** The person a conversation belongs to; undefined when there is no such conversation. */
export const conversationOwner = (store: Store, id: string): string | undefined => store.conversation(id)?.userId;

export const ownsConversation = (store: Store, who: Principal, id: string): boolean => conversationOwner(store, id) === who.userId;

/** The real path of `path`, through its deepest folder that exists (the rest may not exist yet). */
const realPath = (path: string): string => {
  const full = resolve(path);
  try {
    return typeof realpathSync.native === "function" ? realpathSync.native(full) : realpathSync(full);
  } catch {
    const parent = dirname(full);
    return parent === full ? full : join(realPath(parent), basename(full));
  }
};

const normCase = (p: string): string => (process.platform === "darwin" ? p.toLowerCase() : p);

/** Folders of Gooko's home that hold one conversation's files: `<root>/<folder>/<conversation id>/…`. */
const CONVERSATION_FOLDERS = ["sessions", "scratch"];

/**
 * The person whose part of Gooko's home holds `path`: a conversation's folder, `users/<id>/…`, or a project's
 * `projects/<id>/…` ("" when that conversation, person or project is gone), the owner for the rest of the home but
 * `shared/`; undefined for any other path on the host.
 */
export function pathOwner(store: Store, homeRoot: string, path: string): string | undefined {
  // By the real path, as the read itself goes: a link inside one person's part cannot lead into another's.
  const inside = (folder: string) => {
    const base = realPath(resolve(homeRoot, folder));
    const target = realPath(path);
    const rel = relative(normCase(base), normCase(target));
    if (!rel || rel.startsWith("..") || rel.startsWith(sep)) return undefined;
    const prefix = base.endsWith(sep) ? base : `${base}${sep}`;
    return target.slice(prefix.length).split(sep)[0] ?? "";
  };
  for (const folder of CONVERSATION_FOLDERS) {
    const id = inside(folder);
    if (id !== undefined) return id ? (store.conversation(id)?.userId ?? "") : "";
  }
  const user = inside("users");
  if (user !== undefined) return user && store.accounts.user(user) ? user : "";
  const project = inside("projects");
  if (project !== undefined) return project ? (projectOwner(homeRoot, project) ?? "") : "";
  // The rest of Gooko's home (the server's keys, database, settings, logs) is the owner's; `shared/` is everyone's.
  const rel = relative(normCase(realPath(homeRoot)), normCase(realPath(path)));
  if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) return rel.split(sep)[0] === "shared" ? undefined : store.accounts.owner().id;
  return undefined;
}

interface ResolvedWorktreeCache {
  readonly homeRoot: string;
  readonly storeVersion: number;
  readonly projectsRef: readonly Project[];
  readonly roots: readonly { readonly dir: string; readonly userId: string }[];
}

const worktreeOwnerCache = new WeakMap<Store, ResolvedWorktreeCache>();

function resolvedWorktreeRoots(store: Store, homeRoot: string): readonly { readonly dir: string; readonly userId: string }[] {
  const projects = loadProjects({ root: homeRoot });
  const { version, entries } = store.sessionWorktreeOwners();
  const cached = worktreeOwnerCache.get(store);
  if (cached && cached.homeRoot === homeRoot && cached.storeVersion === version && cached.projectsRef === projects) {
    return cached.roots;
  }
  const seen = new Set<string>();
  const roots: { readonly dir: string; readonly userId: string }[] = [];
  const add = (rawDir: string, userId: string) => {
    const dir = realPath(rawDir);
    const key = `${userId}\0${dir}`;
    if (seen.has(key)) return;
    seen.add(key);
    roots.push({ dir, userId });
  };
  for (const project of projects) add(project.worktrees, project.userId);
  for (const entry of entries) add(entry.path, entry.userId);
  worktreeOwnerCache.set(store, { homeRoot, storeVersion: version, projectsRef: projects, roots });
  return roots;
}

/**
 * The people a host path outside Gooko's home belongs to: whose worktrees hold it (a project's worktree folder, a
 * session's own worktree), by the real path. A repo itself is on the shared Mac: everyone's (docs/multi-user.md §0.1).
 */
export function hostPathOwners(store: Store, homeRoot: string, path: string): Set<string> {
  const target = realPath(path);
  const owners = new Set<string>();
  for (const { dir, userId } of resolvedWorktreeRoots(store, homeRoot)) {
    const rel = relative(dir, target);
    if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) owners.add(userId);
  }
  return owners;
}

/** Whose a path is: its part of Gooko's home, else its worktrees; undefined for the rest of the host. */
export function pathOwners(store: Store, homeRoot: string, path: string): ReadonlySet<string> | undefined {
  const owner = pathOwner(store, homeRoot, path);
  if (owner !== undefined) return new Set([owner]);
  const owners = hostPathOwners(store, homeRoot, path);
  return owners.size ? owners : undefined;
}

/** Whether this person may read the file at `path`: anything on the host but someone else's part. */
export function mayReadPath(store: Store, homeRoot: string, userId: string, path: string): boolean {
  // As the read resolves it: `file://…` (any case) and `~/…` name the same file as its absolute path.
  return pathOwners(store, homeRoot, normalizeHostPath(path) ?? path)?.has(userId) ?? true;
}

/**
 * Throws unless every extra folder (a project id or a folder) is the person's or no one's: the same check for the
 * apps (`authorize`) and for an agent opening a session (`create_session`'s `extra_dirs`).
 */
export function assertOwnExtraDirs(store: Store, homeRoot: string, userId: string, dirs: unknown): void {
  for (const dir of Array.isArray(dirs) ? dirs : []) {
    if (typeof dir !== "string") throw invalidParams("Each extra folder must be a path or a project id");
    const project = projectOwner(homeRoot, dir);
    const owners = project !== undefined ? new Set([project]) : pathOwners(store, homeRoot, dir);
    if (owners && !owners.has(userId)) throw clientError(`Extra folder does not exist: ${dir}`, `附加目录不存在：${dir}`, "not_found");
  }
}

const onlyAdmin = () => clientError("Only the admin can change this setting", "只有管理员可以修改这项设置", "forbidden");

/** What anyone may change with `settings.update`: their profile and their own model defaults. The rest is the admin's. */
const PERSONAL_SETTINGS: ReadonlySet<string> = new Set([
  "userContext",
  "replyLanguage",
  "routinesPaused",
  "quietHours",
  "aiTimeSensitive",
  "autoFollowPrs",
  "push",
  ...PERSONAL_MODEL_KEYS,
]);

/**
 * Throws unless `who` may call `method` with `params`. The table (src/shared/methods.ts) says who may call it and what
 * each id names; an id that is missing, has the wrong form or is someone else's stops here.
 */
export function authorize(store: Store, homeRoot: string, who: Principal, method: RequestMethod, params: Readonly<Record<string, unknown>>): void {
  const { access, ids = {} } = methodSpec(method);
  if (access === "owner" && who.role !== "owner") throw onlyAdmin();
  for (const [key, kind] of Object.entries(ids)) {
    const optional = key.endsWith("?");
    const name = optional ? key.slice(0, -1) : key;
    const value = params[name];
    if (value !== undefined && value !== null && value !== "") assertOwn(store, homeRoot, who, kind, name, value);
    else if (!optional) throw invalidParams(`${name} is required`);
  }
  // What hangs on more than an id.
  if (who.role === "owner") return;
  switch (method) {
    case "mcp.save":
    case "mcp.delete":
    case "mcp.import": {
      // Shared MCP servers are the owner's to add, change and remove (anyone turns one off for themselves).
      // Only a save can be scopes-only (which conversations of theirs use a shared server); a delete or import never is.
      const ownScopes = method === "mcp.save" && params.scopesOnly === true;
      const toShared = params.layer === "shared" || params.previousLayer === "shared"; // moved out of the shared ones: a change to them too
      if (toShared && !ownScopes) throw clientError("Only the admin can change shared integrations", "只有管理员可以修改共享集成", "forbidden");
      return;
    }
    case "settings.update":
      if (Object.keys(params).some((key) => !PERSONAL_SETTINGS.has(key))) throw onlyAdmin();
      return;
    default:
      return;
  }
}

/** Throws unless `value` has the form of an id of this kind and names something of `who`'s. */
function assertOwn(store: Store, homeRoot: string, who: Principal, kind: IdKind, name: string, value: unknown): void {
  if (kind === "handler") return;
  if (kind === "folders" || kind === "files") {
    if (!Array.isArray(value)) throw invalidParams(`${name} must be a list`);
    if (kind === "folders") {
      assertOwnExtraDirs(store, homeRoot, who.userId, value);
      return;
    }
    for (const file of value as readonly ({ readonly id?: unknown } | null)[]) {
      if (typeof file?.id !== "string") throw invalidParams(`${name} must be a list of { id }`);
      if (!store.files.owners(file.id).includes(who.userId)) throw clientError("File not found", "找不到这个文件", "not_found");
    }
    return;
  }
  if (kind === "run") {
    if (typeof value !== "number") throw invalidParams(`${name} must be a number`);
    const run = store.getScheduleRun(value);
    if (!run || store.scheduleOwner(run.scheduleId) !== who.userId) throw clientError("Run record not found", "找不到这条运行记录", "not_found");
    return;
  }
  if (typeof value !== "string") throw invalidParams(`${name} must be a string`);
  switch (kind) {
    case "conversation":
      if (!ownsConversation(store, who, value)) throw clientError("Conversation not found", "找不到这个对话", "not_found");
      return;
    case "project":
    case "projectOrRemoved": {
      const owner = projectOwner(homeRoot, value);
      if (owner !== who.userId && !(kind === "projectOrRemoved" && owner === undefined)) throw clientError("Project not found", "找不到这个项目", "not_found");
      return;
    }
    case "schedule":
    case "scheduleOrNew": {
      const owner = store.scheduleOwner(value);
      if (owner !== who.userId && !(kind === "scheduleOrNew" && owner === undefined))
        throw clientError("Scheduled task not found", "找不到这个定时任务", "not_found");
      return;
    }
    case "device":
      if (store.listDevices(who.userId).every((d) => d.id !== value))
        throw clientError("Device not found, or it has already been removed", "找不到这台设备，或设备已被移除", "not_found");
      return;
  }
}

/** The list a `self` method returns, cut down to the caller's own (lists are built for the whole server). */
export function scopeResult(store: Store, who: Principal, method: RequestMethod, result: unknown, readProfile: (userId: string) => string = () => ""): unknown {
  if (!result || typeof result !== "object") return result;
  const value = result as Record<string, unknown>;
  const mine = (id: unknown) => typeof id === "string" && ownsConversation(store, who, id);
  const own = <T extends { readonly userId: string }>(items: unknown) => (items as T[]).filter((item) => item.userId === who.userId);
  const next: Record<string, unknown> = { ...value };
  if (Array.isArray(value.assistants)) next.assistants = own(value.assistants);
  if (Array.isArray(value.schedules)) next.schedules = (value.schedules as { id: string }[]).filter((s) => store.scheduleOwner(s.id) === who.userId);
  if (Array.isArray(value.devices)) next.devices = own(value.devices);
  // The settings snapshot carries the owner's profile; everyone sees their own.
  if (method === "settings.get" || method === "settings.update") next.userContext = readProfile(who.userId);
  if (method === "conversations.search") {
    if (Array.isArray(value.conversations)) next.conversations = (value.conversations as { id: string }[]).filter((c) => mine(c.id));
    if (Array.isArray(value.entities)) next.entities = (value.entities as { conversationId: string }[]).filter((e) => mine(e.conversationId));
    if (Array.isArray(value.messages)) next.messages = (value.messages as { conversationId: string }[]).filter((m) => mine(m.conversationId));
  }
  return next;
}

/** The person a project belongs to (`user` in its project.json); undefined when there is no such project. */
export function projectOwner(homeRoot: string, id: string): string | undefined {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) return undefined;
  try {
    const raw = JSON.parse(readFileSync(join(homeRoot, "projects", id, "project.json"), "utf8")) as { user?: unknown };
    return typeof raw.user === "string" ? raw.user : undefined;
  } catch {
    return undefined;
  }
}
