// Archiving a session: what stays, what goes to the trash, and the preview the apps show before it.
import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { type ClientLanguage, clientError, localizer } from "../client-errors.ts";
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
  processesInMany,
  projectFolder,
  runArchiveScript,
  sweepTrash,
  TRASH_DAYS,
  toolPath,
} from "../projects.ts";
import type { SessionArchivePreview, SessionArchiveWorktreePreview, SessionWorkspace } from "../protocol.ts";
import { reapConversationOrphans } from "../reaper.ts";
import { personLanguage } from "../reply-language.ts";
import { removeScratch } from "../scratch.ts";
import type { ConversationRow, Store } from "../store.ts";
import { whileClosing, withSessionFolders } from "./folders.ts";
import { removeEmptyDir, type SessionLifecycleContext, sessionPlace, sessionWorktreeList } from "./lifecycle.ts";

/** Who else uses a folder or something inside it: another open session or a project (someone else's, unnamed), in `except`'s person's language. */
export function findDirUser(home: GookoHome, store: Store, dir: string, except: string, language?: ClientLanguage): string | undefined {
  const userId = store.conversation(except)?.userId;
  const say = localizer(language ?? (userId ? personLanguage(home, store, userId) : undefined));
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
  if (session)
    return session.userId === userId ? say(`session “${session.title}”`, `会话「${session.title}」`) : say("someone else’s session", "另一个人的会话");
  const project = loadProjects(home).find((p) => p.folders.some((f) => inside(f.path)));
  if (!project) return undefined;
  return project.userId === userId ? say(`project “${project.title}”`, `项目「${project.title}」`) : say("someone else’s project", "另一个人的项目");
}

function assertCanArchive(ctx: SessionLifecycleContext, id: string): ConversationRow {
  if (ctx.isDraining()) throw clientError("Gooko is restarting. Try again in a moment.", "Gooko 正在重启，请稍后再试");
  const row = ctx.store.conversation(id);
  if (row?.kind !== "session" || row.status === "archived") throw clientError(`Session not found: ${id}`, `找不到这个会话：${id}`);
  if (row.status === "preparing")
    throw clientError(
      "This session is still setting up. Cancel setup or wait for it to finish before archiving.",
      "会话仍在初始化，请先取消或等待初始化完成后再归档",
    );
  if (ctx.syncingSessions.has(id))
    throw clientError("This session is syncing with the base branch. Archive it after syncing finishes.", "会话正在同步基础分支，请等待同步完成后再归档");
  if (ctx.archivingSessions.has(id)) throw clientError("This session is already being archived. Please wait.", "会话正在归档中，请稍候");
  return row;
}

interface ArchiveSessionOptions {
  readonly deleteBranch?: boolean;
  readonly language?: ClientLanguage;
  readonly onArchived?: (row: ConversationRow) => void;
}

/**
 * Hides a session and stops its process. Its worktrees are removed only when each has no uncommitted changes.
 * Returns what happened; `kept` when any worktree this session made stays on disk (and why, in `note`).
 */
export async function archiveSession(
  ctx: SessionLifecycleContext,
  id: string,
  options: ArchiveSessionOptions = {},
): Promise<{ note: string; kept: boolean; scriptFailed?: boolean }> {
  assertCanArchive(ctx, id); // refused at once, not after what is at work on its folders
  // To the end of the cleanup, not only until it is marked archived: a message that has its folder made again waits.
  return withSessionFolders(id, () => archiveSessionUnlocked(ctx, id, options));
}

async function archiveSessionUnlocked(
  ctx: SessionLifecycleContext,
  id: string,
  options: ArchiveSessionOptions,
): Promise<{ note: string; kept: boolean; scriptFailed?: boolean }> {
  const row = assertCanArchive(ctx, id);
  ctx.archivingSessions.add(id);
  await whileClosing(id, async () => {
    try {
      // No new work is admitted from here; a run in progress keeps it open.
      if (!(await ctx.host.retire(id))) throw clientError("This session is currently running. Stop it before archiving.", "会话仍在运行中，请先停止后再归档");
      // Mark archived synchronously right after retire so no concurrent command/runner can reopen this session while start.sh stops.
      ctx.setupTrackers.delete(id);
      ctx.prCache.delete(id);
      if (!ctx.store.archiveConversation(id)) throw clientError(`Session not found: ${id}`, `找不到这个会话：${id}`);
    } finally {
      ctx.archivingSessions.delete(id);
    }
  });
  const archivedRow = ctx.store.conversation(id) ?? row;
  const archiveLang = options.language ?? personLanguage(ctx.home, ctx.store, archivedRow.userId);
  const say = localizer(archiveLang);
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
  await reapConversationOrphans(id, { port: archivedRow.port ?? undefined }).catch(() => undefined);
  // Its Pi child is gone (retire): the scratch files go whether or not a worktree stays.
  removeScratch(ctx.home, id);

  const project = archivedRow.project ? loadProjects(ctx.home).find((p) => p.id === archivedRow.project) : undefined;
  const worktrees = sessionWorktreeList(archivedRow, project);
  if (worktrees.length === 0) {
    const stays = Boolean(archivedRow.branch && archivedRow.cwd && existsSync(archivedRow.cwd));
    return {
      note: stays
        ? say(
            `Archived. The worktree didn’t match this session’s Git metadata, so it was kept at ${archivedRow.cwd}`,
            `已归档，worktree 与当前会话的 Git 记录不一致，未自动删除，已保留在 ${archivedRow.cwd}`,
          )
        : say("Archived", "已归档"),
      kept: stays,
    };
  }

  let anyKept = false;
  let scriptFailed = false;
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
        notes.push(
          pfx +
            say(
              `the worktree didn’t match this session’s Git metadata, so it was kept at ${ws.path}`,
              `worktree 与当前会话的 Git 记录不一致，未自动删除，已保留在 ${ws.path}`,
            ),
        );
      }
      continue;
    }
    if (wt.locked) {
      anyKept = true;
      notes.push(pfx + say(`the worktree is locked by Git and stays at ${ws.path}`, `worktree 被 Git 锁定，保留在 ${ws.path}`));
      continue;
    }
    let changed: number;
    try {
      changed = await changedFiles(ws.path);
    } catch {
      anyKept = true;
      notes.push(
        pfx + say(`couldn’t check whether the worktree is clean, so it was kept at ${ws.path}`, `无法确认 worktree 是否有未提交改动，已保留在 ${ws.path}`),
      );
      continue;
    }
    if (changed) {
      anyKept = true;
      notes.push(
        pfx +
          say(
            `the worktree has ${changed === 1 ? "1 uncommitted change" : `${changed} uncommitted changes`}, so it was kept at ${ws.path}`,
            `worktree 有 ${changed} 处未提交的改动，已保留在 ${ws.path}`,
          ),
      );
      continue;
    }
    const user = findDirUser(ctx.home, ctx.store, ws.path, id, archiveLang);
    if (user) {
      anyKept = true;
      notes.push(pfx + say(`the worktree is still in use by ${user} and was kept at ${ws.path}`, `worktree 仍被${user}占用，已保留在 ${ws.path}`));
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
        scriptFailed = true;
        scriptWarning = say(`; the archive script failed, its log is at ${log}`, `；归档脚本失败，日志在 ${log}`);
      }
    }

    const pids = await processesIn(ws.path).catch(() => [-1]);
    if (pids[0] === -1) {
      anyKept = true;
      notes.push(
        pfx +
          say(
            `couldn’t verify whether any processes are running in the worktree, so it was kept at ${ws.path}`,
            `无法确认 worktree 中是否仍有运行中的进程，已保留在 ${ws.path}`,
          ) +
          scriptWarning,
      );
      continue;
    }
    if (pids.length) {
      anyKept = true;
      const running = pids.slice(0, 5).join(", ");
      notes.push(
        pfx +
          say(
            `processes are still running in the worktree (PID ${running}), so it was kept at ${ws.path}`,
            `worktree 中仍有进程正在运行（PID ${running}），已保留在 ${ws.path}`,
          ) +
          scriptWarning,
      );
      continue;
    }

    const lateUser = findDirUser(ctx.home, ctx.store, ws.path, id, archiveLang);
    if (lateUser) {
      anyKept = true;
      notes.push(
        pfx +
          say(`the worktree is still in use by ${lateUser} and was kept at ${ws.path}`, `worktree 仍被${lateUser}占用，已保留在 ${ws.path}`) +
          scriptWarning,
      );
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
      notes.push(pfx + say(`the worktree could not be moved and stays at ${ws.path}`, `worktree 没能移走，留在 ${ws.path}`) + scriptWarning);
      continue;
    }
    await promisify(execFile)("git", ["-C", ws.repo, "worktree", "prune"], { timeout: 60_000 }).catch(() => undefined);

    let branchNote = say(`branch ${branch} kept`, `分支 ${branch} 保留`);
    if (options.deleteBranch) {
      // Never from the cached PR state: commits made after the merge would go with the branch.
      const freshPr = await fetchPrInfo(ws.repo, branch, ws.base, { ...process.env, ...toolEnv(ctx.home) }).catch(() => undefined);
      const tip = await git(ws.repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).catch(() => undefined);
      const outcome = await deleteLocalBranch(ws.repo, branch, mergedPrCoversBranch(freshPr, tip));
      branchNote =
        outcome === "deleted"
          ? say(`local branch ${branch} deleted`, `本地分支 ${branch} 已删除`)
          : outcome === "missing"
            ? say(`local branch ${branch} was already gone`, `本地分支 ${branch} 已不存在`)
            : outcome === "checked_out"
              ? say(`branch ${branch} is checked out elsewhere and was kept`, `分支 ${branch} 仍被其他工作区检出，已保留`)
              : outcome === "unmerged"
                ? say(`branch ${branch} is not merged and was kept`, `分支 ${branch} 未合并无法安全删除，已保留`)
                : say(`local branch ${branch} could not be deleted and was kept`, `本地分支 ${branch} 删除失败，已保留`);
    }
    notes.push(
      pfx +
        say(
          `the worktree moved to ${trash} (deleted after ${TRASH_DAYS} days; ${branchNote})`,
          `worktree 移到了 ${trash}（${TRASH_DAYS} 天后删除；${branchNote}）`,
        ) +
        scriptWarning,
    );
  }

  removeEmptyDir(archivedRow.sessionDir);
  sweepTrash(ctx.trashLedger());
  const note = notes.length === 0 ? say("Archived", "已归档") : say(`Archived; ${notes.join("; ")}`, `已归档，${notes.join("；")}`);
  return {
    note,
    kept: anyKept,
    ...(scriptFailed ? { scriptFailed: true } : {}),
  };
}

export async function previewArchiveSession(ctx: SessionLifecycleContext, id: string, language?: ClientLanguage): Promise<SessionArchivePreview> {
  const row = ctx.store.conversation(id);
  if (row?.kind !== "session" || row.status === "archived") throw clientError(`Session not found: ${id}`, `找不到这个会话：${id}`);
  const project = row.project ? loadProjects(ctx.home).find((p) => p.id === row.project) : undefined;
  const runnerRunning = ctx.runner.isRunning(id);
  const candidates = sessionWorktreeList(row, project);
  // Ones archiving stops anyway: not left behind.
  const managedPgids = [ctx.runner.pgid(id), ctx.host.pgid(id), ...(ctx.jobs?.pgids(id) ?? [])].filter((n): n is number => typeof n === "number");

  const existing = candidates.filter((ws) => Boolean(ws.branch && ws.path && existsSync(ws.path)));
  const env = { ...process.env, ...toolEnv(ctx.home) };
  // Run ONE `lsof` pass across all worktrees and inspect every worktree in parallel instead of serial waves.
  const [pidsByDir, perWs] = await Promise.all([
    existing.length > 0
      ? processesInMany(
          existing.map((ws) => ws.path),
          managedPgids,
        )
          .then((map) => ({ ok: true as const, map }))
          .catch(() => ({ ok: false as const, map: new Map<string, number[]>() }))
      : Promise.resolve({ ok: true as const, map: new Map<string, number[]>() }),
    Promise.all(
      existing.map(async (ws) => {
        const wt = await inspectWorktree(ws.repo, ws.path, ws.branch!);
        if (!wt.owned) return undefined;
        const [dirtyRes, pr] = await Promise.all([
          changedFiles(ws.path).then(
            (n) => ({ ok: true as const, value: n }),
            () => ({ ok: false as const, value: 0 }),
          ),
          fetchPrInfo(ws.path, ws.branch!, ws.base, env).catch(() => undefined),
        ]);
        return { ws, wt, dirtyRes, pr };
      }),
    ),
  ]);
  const inspected: SessionArchiveWorktreePreview[] = [];
  for (const item of perWs) {
    if (!item) continue;
    const { ws, wt, dirtyRes, pr } = item;
    if (pr && ws.primary) ctx.updatePrCache(id, pr);
    const usedBy = findDirUser(ctx.home, ctx.store, ws.path, id, language);
    const prState = pr?.state ?? (ws.primary ? ctx.prCache.get(id)?.state : undefined);
    const checksClean = dirtyRes.ok && pidsByDir.ok;
    const externalProcs = (pidsByDir.map.get(ws.path) ?? []).length;
    inspected.push({
      name: ws.name,
      repo: ws.repo,
      path: ws.path,
      branch: ws.branch!,
      dirty: dirtyRes.value,
      locked: wt.locked,
      runningProcesses: externalProcs,
      ...(usedBy ? { usedBy } : {}),
      ...(prState ? { prState } : {}),
      clean: checksClean && dirtyRes.value === 0 && !wt.locked && !usedBy && externalProcs === 0,
    });
  }

  if (inspected.length === 0) {
    return {
      dirty: 0,
      runningProcesses: 0,
      ...(runnerRunning ? { runnerRunning: true } : {}),
      locked: false,
      worktree: false,
      worktreeCount: 0,
      branch: row.branch ?? undefined,
      prState: ctx.prCache.get(id)?.state,
      canDeleteBranch: false,
    };
  }

  const primary = inspected[0]!;
  return {
    dirty: inspected.reduce((sum, item) => sum + item.dirty, 0),
    runningProcesses: inspected.reduce((sum, item) => sum + item.runningProcesses, 0),
    ...(runnerRunning ? { runnerRunning: true } : {}),
    usedBy: inspected.find((item) => item.usedBy)?.usedBy,
    locked: inspected.some((item) => item.locked),
    worktree: true,
    worktreeCount: inspected.length,
    worktrees: inspected,
    branch:
      inspected.length === 1
        ? primary.branch
        : inspected
            .map((i) => i.branch)
            .filter(Boolean)
            .join(", "),
    prState: primary.prState,
    canDeleteBranch: inspected.every((item) => item.clean),
  };
}
