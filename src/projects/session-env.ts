// The variables a session's scripts and its Pi see: where each source folder is in this session, the session's own
// folder, and the ports it may listen on.
import type { SessionWorkspace } from "../protocol.ts";
import { canonicalPath, type Project, type ProjectFolder } from "./common.ts";

/** Ports per session, from `GOOKO_PORT`. */
export const PORT_SPAN = 10;

export interface SessionPlace {
  readonly workspaces: readonly SessionWorkspace[];
  readonly sessionDir?: string | null;
  readonly port?: number | null;
}

/** The workspace of a project folder in a session, by repository path (keys can change when folders are reordered). */
function folderWorkspace(folder: ProjectFolder, workspaces: readonly SessionWorkspace[]): SessionWorkspace | undefined {
  const real = canonicalPath(folder.path);
  return workspaces.find((w) => canonicalPath(w.repo) === real);
}

/** `GOOKO_DIR_<KEY>` per project folder (its worktree in this session, else its main checkout), `GOOKO_SESSION_DIR`, `GOOKO_PORT`. */
export function sessionEnv(project: Project | undefined, place: SessionPlace): Record<string, string> {
  const env: Record<string, string> = {};
  for (const folder of project?.folders ?? []) {
    const ws = folderWorkspace(folder, place.workspaces);
    env[`GOOKO_DIR_${folder.key}`] = ws?.worktree ? ws.path : folder.path;
  }
  if (place.sessionDir) env.GOOKO_SESSION_DIR = place.sessionDir;
  if (place.port) env.GOOKO_PORT = String(place.port);
  return env;
}

/**
 * The server's environment (`base`) under the project's variables, as a Pi turn sees them: Gooko's own (Pi home,
 * proxy, `GOOKO_*`) are names a project cannot set, and PATH stays the one the caller worked out for the folder.
 */
export function withProjectEnv(project: Pick<Project, "env">, base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...base, ...project.env, ...(base.PATH ? { PATH: base.PATH } : {}) };
}

/** The environment of a folder's setup or archive script running in `worktree`. */
export function folderScriptEnv(project: Project, folder: ProjectFolder, worktree: string, place: SessionPlace, base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...withProjectEnv(project, base), ...sessionEnv(project, place), GOOKO_MAIN_CHECKOUT: folder.path, GOOKO_WORKTREE: worktree };
}
