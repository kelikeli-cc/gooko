// Where a session's pull requests are looked for: its worktrees on a branch, and a PR its person chose that is checked
// out elsewhere in its repositories (a worktree its agent made with git, the repository's main checkout on that branch).
import { basename } from "node:path";
import type { Project } from "../projects.ts";
import type { PrInfo } from "../protocol.ts";
import type { ConversationRow } from "../store.ts";
import { sessionWorktreeList } from "./lifecycle.ts";

export interface PrFolder {
  readonly path: string;
  readonly name: string;
  readonly branch: string;
  readonly base?: string;
  readonly primary: boolean;
}

/** Where a chosen PR outside the session's folders is looked for (`PrFollowState.adopted`). */
export interface AdoptedFolder {
  readonly url: string;
  readonly path: string;
  readonly name: string;
  readonly branch: string;
  readonly base?: string;
}

/** A PR's address without what a browser adds (`/files`, `#discussion…`, a query): host, repository and number. */
const PR_ADDRESS = /^https?:\/\/([^/\s]+)\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/i;
const prKey = (url: string) => {
  const match = PR_ADDRESS.exec(url.trim());
  return (match ? `${match[1]}/${match[2]}/${match[3]}/${match[4]}` : url.trim()).toLowerCase();
};
export const samePr = (a: string, b: string) => prKey(a) === prKey(b);

/** The session's worktrees with a branch: each may have a PR of its own. */
export function sessionPrFolders(row: ConversationRow, project?: Project): PrFolder[] {
  return sessionWorktreeList(row, project).flatMap((ws) => {
    if (!ws.branch) return [];
    const primary = Boolean(ws.primary) || ws.path === row.cwd;
    const base = ws.base ?? (primary ? (row.base ?? project?.base) : undefined);
    return [{ path: ws.path, name: ws.name, branch: ws.branch, primary, ...(base ? { base } : {}) }];
  });
}

/**
 * The folders a session's PRs are looked for in: its own, then (while it is followed) those of PRs chosen outside them.
 * The first of those is the session's primary folder when it has none of its own: its PR is the session's badge.
 */
export function prFolders(
  row: ConversationRow,
  project: Project | undefined,
  state: { readonly on?: boolean; readonly adopted?: readonly AdoptedFolder[] },
): PrFolder[] {
  const own = sessionPrFolders(row, project);
  if (state.on !== true) return own;
  const adopted = (state.adopted ?? []).filter((one) => !own.some((folder) => folder.path === one.path && folder.branch === one.branch));
  return [...own, ...adopted.map(({ url: _url, ...folder }, index) => ({ ...folder, primary: !own.length && index === 0 }))];
}

/**
 * The session's folders, worktree or not, and those it was given to read: where a PR named for it may be checked out.
 * One that is not a Git repository has no checkouts (`worktreeBranches`).
 */
function sessionRepositories(row: ConversationRow): { readonly path: string; readonly name: string; readonly base?: string }[] {
  const own = row.workspaces.filter((ws) => ws.git && ws.path).map((ws) => ({ path: ws.path, name: ws.name, ...(ws.base ? { base: ws.base } : {}) }));
  const folders = own.length || !row.cwd ? own : [{ path: row.cwd, name: basename(row.cwd), ...(row.base ? { base: row.base } : {}) }];
  const extra = row.extraDirs.filter((dir) => !folders.some((folder) => folder.path === dir)).map((dir) => ({ path: dir, name: basename(dir) }));
  return [...folders, ...extra];
}

export interface CheckoutLookups {
  /** A PR by its address, for its branch (`fetchPrByUrl`). */
  readonly prByUrl: (url: string, env: NodeJS.ProcessEnv) => Promise<PrInfo | undefined>;
  /** The session's own lookup: the PR of a branch, asked from a folder of its repository (`fetchPrInfo`). */
  readonly find: (cwd: string, branch: string, base: string | undefined, env: NodeJS.ProcessEnv) => Promise<PrInfo | undefined>;
  /** The checkouts of a repository on a branch (`worktreeBranches`). */
  readonly checkouts: (repo: string) => Promise<readonly { readonly path: string; readonly branch: string }[]>;
}

/**
 * A PR named that none of the session's folders is on: its branch, from GitHub, checked out in one of the session's
 * repositories (the folder itself or another worktree of it). Only a checkout: there the session can fix and push, and
 * a fork's PR of the same branch name is not taken for its own. It counts only when the session's own lookup from
 * there finds this very PR, so it is a PR of that repository and its owner's. Undefined when it is none of theirs, is
 * not checked out or cannot be read; `closed` when it is merged or closed.
 */
export async function findPrCheckout(
  row: ConversationRow,
  url: string,
  folders: readonly PrFolder[],
  env: NodeJS.ProcessEnv,
  lookups: CheckoutLookups,
): Promise<{ readonly number: number; readonly folder?: AdoptedFolder; readonly closed?: { number: number; url: string; state: string } } | undefined> {
  // What a browser adds (`/files`, `#discussion…`) is not part of the address `gh` takes.
  const match = PR_ADDRESS.exec(url.trim());
  if (!match) return undefined;
  const address = `https://${match[1]}/${match[2]}/${match[3]}/pull/${match[4]}`;
  const info = await lookups.prByUrl(address, env).catch(() => undefined);
  if (!info?.headRef) return undefined;
  if (info.state !== "OPEN") return { number: info.number, closed: { number: info.number, url: info.url, state: info.state } };
  const branch = info.headRef;
  for (const repo of sessionRepositories(row)) {
    const there = (await lookups.checkouts(repo.path).catch(() => [])).find((one) => one.branch === branch)?.path;
    if (!there || folders.some((folder) => folder.path === there && folder.branch === branch)) continue;
    const found = await lookups.find(there, branch, repo.base, env).catch(() => undefined);
    if (found?.state !== "OPEN" || !samePr(found.url, url)) continue;
    return {
      number: found.number,
      folder: { url: found.url, path: there, name: basename(there) || repo.name, branch, ...(repo.base ? { base: repo.base } : {}) },
    };
  }
  return undefined;
}
