// What the apps ask about a coding session: starting and archiving it, its facts, diff, scripts, worktrees and PR.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { clientError } from "../client-errors.ts";
import { isLiveUserList, makeParamHelpers, parseFolderWorktrees, readTailLines, unknownRequest } from "../gooko/helpers.ts";
import type { GookoRequestContext, RequestCall } from "../gooko/requests.ts";
import { conversationSessionDir, toolEnv } from "../home.ts";
import { mainOf } from "../people.ts";
import { gitFacts, loadProjects, mergeSessionPr, PORT_SPAN, sessionDiff, sessionEnv, syncSessionBase, toolPath } from "../projects.ts";
import type { FileObject } from "../protocol.ts";
import { parseFileInputs } from "../server-parse.ts";
import type { MethodsIn } from "../shared/methods.ts";
import { realDay } from "../tasks/dialog.ts";
import { withAutomation } from "../tools.ts";
import { resolveSessionWorkspace, safeRealPath } from "./workspace.ts";

export async function handleSessionRequest(ctx: GookoRequestContext, method: MethodsIn<"sessions">, { params, key, client }: RequestCall): Promise<unknown> {
  const { str, bool, strings, need } = makeParamHelpers(params);
  switch (method) {
    case "create_session": {
      const fileIds = parseFileInputs(params.fileIds);
      if (params.fileIds !== undefined && !fileIds) throw clientError("Invalid file IDs", "无效的文件 ID");
      const files: FileObject[] | undefined = fileIds?.length ? ctx.store.files.resolveOwned(client.userId, fileIds) : undefined;
      const folderWorktrees = parseFolderWorktrees(params.folderWorktrees);
      const list = str("list");
      if (list && !isLiveUserList(client.userId, mainOf(client.userId), list, ctx.assistants()))
        throw clientError("This assistant no longer exists", "这个助手已不存在");
      const due = str("dueOn");
      if (due && !realDay(due)) throw new Error("dueOn must be a date, YYYY-MM-DD");
      const conversation = ctx.createSession({
        key,
        project: str("project") || undefined,
        title: str("title"),
        message: str("message")?.trim() || undefined,
        worktree: bool("worktree"),
        base: str("base") || undefined,
        branch: str("branch") || undefined,
        folderWorktrees: folderWorktrees?.length ? folderWorktrees : undefined,
        skipSetup: bool("skipSetup"),
        files: files?.length ? files : undefined,
        extraDirs: strings("extraDirs"),
        model: str("model") || undefined,
        thinking: str("thinking") || undefined,
        // Whose list its task goes on: their Gooko's, or the assistant they picked (one of theirs).
        ...(list ? { ownerConversation: list } : {}),
        origin: "owner",
        userId: client.userId,
        client,
      });
      // Opened by hand, it is a task like any other session.
      const opened = ctx.store.conversation(conversation);
      if (opened) {
        const task = ctx.tasks.forSession(opened);
        if (due) ctx.tasks.update(task.id, { dueOn: due });
      }
      return { conversation };
    }
    case "archive_session": {
      const archived = await ctx.archive(need("conversation"), { deleteBranch: bool("deleteBranch"), language: client.language });
      // Its task lets go of it at once (it is "to be resumed" from this answer on, not a moment later), unless it was
      // written in again while its folder was being cleaned up.
      if (ctx.store.conversation(need("conversation"))?.status === "archived") ctx.tasks.sessionGone(need("conversation"));
      return archived;
    }
    case "rename_session": {
      // A session's name is its own to change; Gooko's and an assistant's follow their names.
      const row = ctx.store.conversation(need("conversation"));
      if (row?.kind !== "session") throw clientError("Only sessions can be renamed", "只有会话能改名");
      const title = need("title").replace(/\s+/g, " ").trim().slice(0, 80);
      if (!title) throw clientError("The name cannot be empty", "名字不能为空");
      ctx.store.setTitle(row.id, title);
      ctx.tasks.renamedSession(row.id, title);
      ctx.host.listChanged();
      return {};
    }
    case "session_info": {
      const row = ctx.store.conversation(need("conversation"));
      if (row?.kind !== "session") throw clientError("Session not found", "找不到这个会话");
      const project = row.project ? loadProjects(ctx.home).find((p) => p.id === row.project) : undefined;
      const resolved = resolveSessionWorkspace(row, project, str("workspace"));
      const { workspaces, selectedWs, activePath, activeBranch, effectiveBase } = resolved;
      const git =
        row.status === "ready" && activePath && existsSync(activePath) && (selectedWs?.git || existsSync(join(activePath, ".git")))
          ? await gitFacts(activePath, effectiveBase, {
              pr: Boolean(activeBranch),
              commits: Boolean(activeBranch),
              env: { ...process.env, ...toolEnv(ctx.home) },
            })
          : undefined;
      // Only when a PR was looked for: a folder without a branch of its own says nothing of the session's PR (one its
      // person chose to follow may be checked out elsewhere, src/sessions/pr-folders.ts).
      if (git && activeBranch && (!selectedWs || selectedWs.primary || selectedWs.path === row.cwd)) ctx.updatePrCache(row.id, git.pr);
      const worktreeRepoReals = new Set(workspaces.filter((w) => w.worktree).map((w) => safeRealPath(w.repo)));
      const cwdReal = row.cwd ? safeRealPath(row.cwd) : "";
      const availableRepos = (project?.folders ?? [])
        .filter((f) => f.git && !worktreeRepoReals.has(safeRealPath(f.path)) && safeRealPath(f.path) !== cwdReal)
        .map((f) => ({ repo: f.path, name: f.name, ...(f.base ? { base: f.base } : {}) }));
      const logFile = join(conversationSessionDir(ctx.home, row.id), "prepare.log");
      const setupLog = readTailLines(logFile, 80);
      const hasStartScript = Boolean(project?.start && existsSync(project.start));
      const hasSetupScript = Boolean(project?.folders.some((f) => f.setupFile));
      return {
        cwd: activePath,
        primaryCwd: row.cwd,
        branch: activeBranch ?? null,
        base: effectiveBase,
        worktree: Boolean(selectedWs ? selectedWs.worktree : row.branch),
        extraDirs: row.extraDirs,
        workspaces,
        activeWorkspace: activePath,
        availableRepos,
        git,
        setupLog,
        setupProgress: ctx.buildSetupProgress(row, project, setupLog),
        runner: ctx.runner.status(row.id, hasStartScript),
        hasSetupScript,
        hasStartScript,
        ...(row.sessionDir ? { sessionDir: row.sessionDir } : {}),
        ...(ctx.store.sessionPort(row.id, PORT_SPAN) ? { port: ctx.store.sessionPort(row.id, PORT_SPAN), portSpan: PORT_SPAN } : {}),
        error: row.error,
        // For the PR shown: following is chosen one PR at a time.
        prFollow: ctx.prFollow.follows(row.id, git?.pr?.url),
      };
    }
    case "session_pr_follow": {
      const row = ctx.store.conversation(need("conversation"));
      if (row?.kind !== "session") throw clientError("Session not found", "找不到这个会话");
      // The PR shown beside the switch; a client that does not say (iOS, an older desktop app) shows the session's own.
      const badge = ctx.prSummary(row.id);
      const pr = str("pr")?.trim() || (badge?.state === "OPEN" ? badge.url : undefined);
      ctx.prFollow.setEnabled(row.id, params.enabled === true, pr);
      return { prFollow: ctx.prFollow.follows(row.id, pr) };
    }
    case "session_diff": {
      const row = ctx.store.conversation(need("conversation"));
      if (row?.kind !== "session") throw clientError("Session not found", "找不到这个会话");
      if (row.status !== "ready" || !row.cwd || !existsSync(row.cwd)) throw clientError("The session’s working folder isn’t ready yet", "会话工作目录尚未就绪");
      const project = row.project ? loadProjects(ctx.home).find((p) => p.id === row.project) : undefined;
      const scopeRaw = str("scope") ?? "working";
      if (scopeRaw !== "working" && scopeRaw !== "branch") throw clientError(`Invalid diff scope: ${scopeRaw}`, `无效的差异范围：${scopeRaw}`);
      const file = str("file") || undefined;
      const fileOnly = params.fileOnly === true;
      const { activePath, effectiveBase } = resolveSessionWorkspace(row, project, str("workspace"));
      if (!activePath || !existsSync(activePath)) throw clientError("The workspace folder does not exist", "工作区目录不存在");
      return await sessionDiff(activePath, effectiveBase, scopeRaw, file, fileOnly);
    }
    case "session_add_worktree": {
      const id = need("conversation");
      return await ctx.addSessionWorktree(id, {
        repo: need("repo"),
        base: str("base") || undefined,
        branch: str("branch") || undefined,
        runSetup: true,
      });
    }
    case "session_setup_action": {
      const id = need("conversation");
      const action = need("action");
      if (action !== "retry" && action !== "skip" && action !== "cancel") throw clientError(`Invalid action: ${action}`, `无效的操作：${action}`);
      return await ctx.handleSetupAction(id, action);
    }
    case "session_run_script": {
      const id = need("conversation");
      const action = need("action");
      const row = ctx.store.conversation(id);
      if (row?.kind !== "session" || row.status === "archived") throw clientError(`Session not found: ${id}`, `找不到这个会话：${id}`);
      if (row.status !== "ready" || !row.cwd || !existsSync(row.cwd))
        throw clientError("The session isn’t ready yet. Scripts can’t run yet.", "会话尚未就绪，暂时无法运行脚本");
      const project = row.project ? loadProjects(ctx.home).find((p) => p.id === row.project) : undefined;
      const configured = Boolean(project?.start && existsSync(project.start));
      if (action === "status") return { runner: ctx.runner.status(id, configured) };
      if (action === "stop") return { runner: await ctx.runner.stop(id, configured) };
      if (action === "start") {
        if (!project || !configured) throw clientError("This project doesn’t have a start script (start.sh) yet", "该项目尚未配置启动脚本（start.sh）");
        const place = sessionEnv(project, { workspaces: row.workspaces, sessionDir: row.sessionDir, port: ctx.store.sessionPort(id, PORT_SPAN) });
        const env = { ...process.env, ...toolEnv(ctx.home), ...place, PATH: withAutomation(await toolPath(row.cwd)) };
        if (ctx.isDraining() || ctx.isStopping()) throw clientError("Gooko is restarting. Try again in a moment.", "Gooko 正在重启，请稍后再试");
        if (ctx.store.conversation(id)?.status !== "ready") throw clientError("The session is archived or unavailable", "会话已归档或不可用");
        return { runner: ctx.runner.start(id, project, row.cwd, env) };
      }
      throw clientError(`Invalid script action: ${action}`, `无效的脚本操作：${action}`);
    }
    case "session_sync_base": {
      const id = need("conversation");
      const row = ctx.store.conversation(id);
      if (row?.kind !== "session" || row.status !== "ready") throw clientError("The session isn’t ready yet", "会话尚未就绪");
      const project = row.project ? loadProjects(ctx.home).find((p) => p.id === row.project) : undefined;
      const { activePath, activeBranch, effectiveBase } = resolveSessionWorkspace(row, project, str("workspace"));
      if (!activePath || !existsSync(activePath)) throw clientError("The workspace folder does not exist", "工作区目录不存在");
      if (!activeBranch)
        throw clientError("The workspace isn’t on its own branch, so it can’t sync with the base branch", "当前工作区不在独立分支上，无法同步基础分支");
      if (ctx.host.isBusy(id))
        throw clientError("The session is running. Stop it before syncing with the base branch.", "会话正在运行，先停止后再同步基础分支");
      if (ctx.archivingSessions.has(id))
        throw clientError("The session is being archived, so it can’t sync with the base branch", "会话正在归档，无法同步基础分支");
      if (ctx.syncingSessions.has(id)) throw clientError("Already syncing with the base branch. Please wait.", "正在同步基础分支，请稍候");
      if (!effectiveBase) throw clientError("No base branch configured", "未配置基础分支");
      const modeRaw = str("mode") ?? "rebase";
      if (modeRaw !== "rebase" && modeRaw !== "merge") throw clientError(`Invalid sync mode: ${modeRaw}`, `无效的同步方式：${modeRaw}`);
      ctx.syncingSessions.add(id);
      try {
        return await syncSessionBase(activePath, effectiveBase, modeRaw, { ...process.env, ...toolEnv(ctx.home) }, client.language);
      } finally {
        ctx.syncingSessions.delete(id);
      }
    }
    case "session_merge_pr": {
      const id = need("conversation");
      const row = ctx.store.conversation(id);
      if (row?.kind !== "session" || row.status !== "ready") throw clientError("The session isn’t ready yet", "会话尚未就绪");
      const project = row.project ? loadProjects(ctx.home).find((p) => p.id === row.project) : undefined;
      const { selectedWs, activePath, activeBranch, effectiveBase } = resolveSessionWorkspace(row, project, str("workspace"));
      if (!activePath || !existsSync(activePath)) throw clientError("The workspace folder does not exist", "工作区目录不存在");
      if (!activeBranch) throw clientError("The workspace is not on its own branch", "当前工作区不在独立分支上");
      const methodRaw = str("method") ?? "squash";
      if (methodRaw !== "squash" && methodRaw !== "merge" && methodRaw !== "rebase")
        throw clientError(`Invalid merge method: ${methodRaw}`, `无效的合并方式：${methodRaw}`);
      const deleteRemoteBranch = bool("deleteBranch") === true;
      const result = await mergeSessionPr(activePath, activeBranch, effectiveBase, methodRaw, deleteRemoteBranch, {
        ...process.env,
        ...toolEnv(ctx.home),
      });
      if (!selectedWs || selectedWs.primary || selectedWs.path === row.cwd) ctx.updatePrCache(id, result.pr);
      return result;
    }
    case "session_archive_preview": {
      const id = need("conversation");
      return await ctx.archivePreview(id, client.language);
    }
    default:
      return unknownRequest(method);
  }
}
