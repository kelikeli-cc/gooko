// Archiving a session: what stays, what goes to the trash, and the preview the apps show before it.
import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { conversationSessionDir, type GookoHome, toolEnv } from "../home.ts";
import { git } from "../projects/common.ts";
import {
  changedFiles,
  deleteLocalBranch,
  fetchPrInfo,
  folderScriptEnv,
  inspectWorktree,
  loadProjects,
  mergedPrCoversBranch,
  moveToTrash,
  processesIn,
  projectFolder,
  runArchiveScript,
  sweepTrash,
  TRASH_DAYS,
  toolPath,
} from "../projects.ts";
import type { SessionWorkspace } from "../protocol.ts";
import { reapConversationOrphans } from "../reaper.ts";
import { removeScratch } from "../scratch.ts";
import type { ConversationRow, Store } from "../store.ts";
import { whileClosing, withSessionFolders } from "./folders.ts";
import { removeEmptyDir, type SessionLifecycleContext, sessionPlace, sessionWorktreeList } from "./lifecycle.ts";

/** Who else uses a folder or something inside it: another open session or a project (someone else's, unnamed). */
export function findDirUser(home: GookoHome, store: Store, dir: string, except: string): string | undefined {
  const userId = store.conversation(except)?.userId;
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  const root = real(dir);
  const inside = (path: string) => Boolean(path) && (real(path) === root || real(path).startsWith(`${root}/`));
  const session = store
    .listActiveConversations()
    .find((c) => c.id !== except && (inside(c.cwd) || c.extraDirs.some(inside) || c.workspaces.some((w) => inside(w.path))));
  if (session) return session.userId === userId ? `task “${session.title}”` : "someone else’s task";
  const project = loadProjects(home).find((p) => p.folders.some((f) => inside(f.path)));
  if (!project) return undefined;
  return project.userId === userId ? `project “${project.title}”` : "someone else’s project";
}

function assertCanArchive(ctx: SessionLifecycleContext, id: string): ConversationRow {
  if (ctx.isDraining()) throw new Error("Gooko is restarting. Try again in a moment.");
  const row = ctx.store.conversation(id);
  if (row?.kind !== "session" || row.status === "archived") throw new Error(`Task not found: ${id}`);
  if (row.status === "preparing") throw new Error("This task is still setting up, so its folder can’t be put away yet");
  if (ctx.syncingSessions.has(id)) throw new Error("This task is syncing with the base branch, so its folder can’t be put away yet");
  if (ctx.archivingSessions.has(id)) throw new Error("This task’s folder is already being put away");
  return row;
}

export interface PutAwayOptions {
  /** Asked once nothing can be written in it any more: whether it may still go. */
  readonly still?: () => boolean;
  readonly deleteBranch?: boolean;
}

interface ArchiveSessionOptions extends PutAwayOptions {
  readonly onArchived?: (row: ConversationRow) => void;
}

/**
 * Hides a session and stops its process. Its worktrees are removed only when each has no uncommitted changes.
 * Returns what happened; `kept` when any worktree this session made stays on disk (and why, in `note`).
 */
export async function archiveSession(ctx: SessionLifecycleContext, id: string, options: ArchiveSessionOptions = {}): Promise<{ note: string; kept: boolean }> {
  assertCanArchive(ctx, id); // refused at once, not after what is at work on its folders
  // To the end of the cleanup, not only until it is marked archived: a message that has its folder made again waits.
  return withSessionFolders(id, () => archiveSessionUnlocked(ctx, id, options));
}

async function archiveSessionUnlocked(ctx: SessionLifecycleContext, id: string, options: ArchiveSessionOptions): Promise<{ note: string; kept: boolean }> {
  const row = assertCanArchive(ctx, id);
  ctx.archivingSessions.add(id);
  await whileClosing(id, async () => {
    try {
      // No new work is admitted from here; a run in progress keeps it open.
      if (!(await ctx.host.retire(id))) throw new Error("This task is running, so its folder can’t be put away");
      if (options.still && !options.still()) {
        ctx.host.unretire(id);
        throw new Error("It was taken up again");
      }
      // Mark archived synchronously right after retire so no concurrent command/runner can reopen this session while start.sh stops.
      ctx.setupTrackers.delete(id);
      ctx.prCache.delete(id);
      if (!ctx.store.archiveConversation(id)) throw new Error(`Task not found: ${id}`);
    } finally {
      ctx.archivingSessions.delete(id);
    }
  });
  const archivedRow = ctx.store.conversation(id) ?? row;
  ctx.host.listChanged();
  if (options.onArchived) {
    options.onArchived(archivedRow);
  } else {
    ctx.leases.releaseAll(id);
    ctx.computer.releaseConversation(id);
    if (archivedRow.followUp) {
      ctx.store.setFollowUp(id, false);
      ctx.wakeOwnerIfUnblocked(archivedRow.ownerConversation, id);
    }
  }
  // Stop any session-managed start.sh process group and its background commands (which the reaper may not recognize:
  // macOS hides a system binary's environment), then reap escaped background children (env cookie / port block).
  await ctx.runner.stop(id, false).catch(() => undefined);
  await ctx.jobs?.stopConversation(id).catch(() => undefined);
  ctx.runner.forget(id);
  await reapConversationOrphans(ctx.home, id, { port: archivedRow.port ?? undefined }).catch(() => undefined);
  // Its Pi child is gone (retire): the scratch files go whether or not a worktree stays.
  removeScratch(ctx.home, id);

  const project = archivedRow.project ? loadProjects(ctx.home).find((p) => p.id === archivedRow.project) : undefined;
  const worktrees = sessionWorktreeList(archivedRow, project);
  if (worktrees.length === 0) {
    const stays = Boolean(archivedRow.branch && archivedRow.cwd && existsSync(archivedRow.cwd));
    return {
      note: stays ? `Archived. The worktree didn’t match this session’s Git metadata, so it was kept at ${archivedRow.cwd}` : "Put away",
      kept: stays,
    };
  }

  let anyKept = false;
  const notes: string[] = [];
  const multi = worktrees.length > 1;
  const prefixOf = (ws: SessionWorkspace) => (multi ? `[${ws.name}] ` : "");

  for (const ws of worktrees) {
    const branch = ws.branch!;
    const pfx = prefixOf(ws);
    const wt = await inspectWorktree(ws.repo, ws.path, branch);
    if (!wt.owned) {
      const stays = Boolean(ws.path && existsSync(ws.path));
      if (stays) {
        anyKept = true;
        notes.push(pfx + `the worktree didn’t match this session’s Git metadata, so it was kept at ${ws.path}`);
      }
      continue;
    }
    if (wt.locked) {
      anyKept = true;
      notes.push(pfx + `the worktree is locked by Git and stays at ${ws.path}`);
      continue;
    }
    let changed: number;
    try {
      changed = await changedFiles(ws.path);
    } catch {
      anyKept = true;
      notes.push(pfx + `couldn’t check whether the worktree is clean, so it was kept at ${ws.path}`);
      continue;
    }
    if (changed) {
      anyKept = true;
      notes.push(pfx + `the worktree has ${changed === 1 ? "1 uncommitted change" : `${changed} uncommitted changes`}, so it was kept at ${ws.path}`);
      continue;
    }
    const user = findDirUser(ctx.home, ctx.store, ws.path, id);
    if (user) {
      anyKept = true;
      notes.push(pfx + `the worktree is still in use by ${user} and was kept at ${ws.path}`);
      continue;
    }

    // The folder's archive script runs before the process check: it is where dev servers and containers get stopped.
    let scriptWarning = "";
    const folder = projectFolder(project, ws.repo);
    if (project && folder?.archiveFile && existsSync(folder.archiveFile)) {
      const log = join(conversationSessionDir(ctx.home, id), "archive.log");
      try {
        const env = folderScriptEnv(project, folder, ws.path, sessionPlace(ctx, id), { ...process.env, ...toolEnv(ctx.home), PATH: await toolPath(ws.path) });
        await runArchiveScript(folder.archiveFile, ws.path, log, env);
      } catch {
        scriptWarning = `; the cleanup script failed, its log is at ${log}`;
      }
    }

    const pids = await processesIn(ws.path).catch(() => [-1]);
    if (pids[0] === -1) {
      anyKept = true;
      notes.push(pfx + `couldn’t verify whether any processes are running in the worktree, so it was kept at ${ws.path}` + scriptWarning);
      continue;
    }
    if (pids.length) {
      anyKept = true;
      const running = pids.slice(0, 5).join(", ");
      notes.push(pfx + `processes are still running in the worktree (PID ${running}), so it was kept at ${ws.path}` + scriptWarning);
      continue;
    }

    const lateUser = findDirUser(ctx.home, ctx.store, ws.path, id);
    if (lateUser) {
      anyKept = true;
      notes.push(pfx + `the worktree is still in use by ${lateUser} and was kept at ${ws.path}` + scriptWarning);
      continue;
    }

    let trash: string;
    try {
      // A session folder's worktrees go to the trash next to it, so the emptied session folder can go too.
      const sessionDir = archivedRow.sessionDir;
      const inSessionDir = Boolean(sessionDir && dirname(ws.path) === sessionDir);
      trash = moveToTrash(
        ws.path,
        ctx.trashLedger(),
        inSessionDir ? { parent: dirname(sessionDir!), name: `${basename(sessionDir!)}-${basename(ws.path)}` } : {},
      );
    } catch {
      anyKept = true;
      notes.push(pfx + `the worktree could not be moved and stays at ${ws.path}` + scriptWarning);
      continue;
    }
    await promisify(execFile)("git", ["-C", ws.repo, "worktree", "prune"], { timeout: 60_000 }).catch(() => undefined);

    let branchNote = `branch ${branch} kept`;
    if (options.deleteBranch) {
      // Never from the cached PR state: commits made after the merge would go with the branch.
      const freshPr = await fetchPrInfo(ws.repo, branch, ws.base, { ...process.env, ...toolEnv(ctx.home) }).catch(() => undefined);
      const tip = await git(ws.repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).catch(() => undefined);
      const outcome = await deleteLocalBranch(ws.repo, branch, mergedPrCoversBranch(freshPr, tip));
      branchNote =
        outcome === "deleted"
          ? `local branch ${branch} deleted`
          : outcome === "missing"
            ? `local branch ${branch} was already gone`
            : outcome === "checked_out"
              ? `branch ${branch} is checked out elsewhere and was kept`
              : outcome === "unmerged"
                ? `branch ${branch} is not merged and was kept`
                : `local branch ${branch} could not be deleted and was kept`;
    }
    notes.push(pfx + `the worktree moved to ${trash} (deleted after ${TRASH_DAYS} days; ${branchNote})` + scriptWarning);
  }

  removeEmptyDir(archivedRow.sessionDir);
  sweepTrash(ctx.trashLedger());
  const note = notes.length === 0 ? "Put away" : `Put away; ${notes.join("; ")}`;
  return {
    note,
    kept: anyKept,
  };
}
