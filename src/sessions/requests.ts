// What the apps ask about a coding session: starting and archiving it, its facts, diff, scripts, worktrees and PR.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { clientError } from "../client-errors.ts";
import { restartingError } from "../command-refusals.ts";
import type { Answers, RequestCall } from "../gooko/answers.ts";
import { isLiveUserList, parseFolderWorktrees, prSummaryFromInfo, readTailLines } from "../gooko/helpers.ts";
import type { GookoRequestContext } from "../gooko/requests.ts";
import { conversationSessionDir, serverEnv } from "../home.ts";
import { mainOf } from "../people.ts";
import { gitFacts, loadProjects, mergeSessionPr, PORT_SPAN, sessionDiff, sessionEnv, syncSessionBase, toolPath } from "../projects.ts";
import type { FileObject } from "../protocol.ts";
import { parseFileInputs } from "../server-parse.ts";
import { prToneOf } from "../shared/pr-tone.ts";
import { sessionPrs } from "../tasks/cleanup.ts";
import { withAutomation } from "../tools.ts";
import { nextSteps } from "./next-steps.ts";
import { resolveSessionWorkspace, safeRealPath } from "./workspace.ts";

export function sessionAnswers(ctx: GookoRequestContext, { key, client }: RequestCall): Answers<"sessions"> {
  /** A task ready to run its project's start script, and whether there is one. */
  const scriptOf = (id: string) => {
    const row = ctx.store.conversation(id);
    if (row?.kind !== "session" || row.status === "archived") throw clientError(`Task not found: ${id}`, `找不到这个任务：${id}`, "not_found");
    if (row.status !== "ready" || !row.cwd || !existsSync(row.cwd))
      throw clientError("The task isn’t ready yet. Scripts can’t run yet.", "任务尚未就绪，暂时无法运行脚本", "conflict");
    const project = row.project ? loadProjects(ctx.home).find((p) => p.id === row.project) : undefined;
    return { id, row, project, configured: Boolean(project?.start && existsSync(project.start)) };
  };
  return {
    "sessions.create": ({ str, bool, strings, params }) => {
      const fileIds = parseFileInputs(params.fileIds);
      if (params.fileIds !== undefined && !fileIds) throw clientError("Invalid file IDs", "无效的文件 ID", "invalid_params");
      const files: FileObject[] | undefined = fileIds?.length ? ctx.store.files.resolveOwned(client.userId, fileIds) : undefined;
      const folderWorktrees = parseFolderWorktrees(params.folderWorktrees);
      const list = str("assistantConversationId");
      if (list && !isLiveUserList(client.userId, mainOf(client.userId), list, ctx.assistants()))
        throw clientError("This assistant no longer exists", "这个助手已不存在", "not_found");
      const conversation = ctx.createSession({
        key,
        project: str("projectId") || undefined,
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
      return { id: conversation };
    },
    "sessions.rename": ({ need }) => {
      // A session's name is its own to change; Gooko's and an assistant's follow their names.
      const row = ctx.store.conversation(need("id"));
      if (row?.kind !== "session") throw clientError("Only tasks can be renamed", "只有任务能改名");
      const title = need("title").replace(/\s+/g, " ").trim().slice(0, 80);
      if (!title) throw clientError("The name cannot be empty", "名字不能为空");
      ctx.tasks.update(row.id, { title });
      ctx.host.listChanged();
      return {};
    },
    "sessions.get": async ({ str, need }) => {
      const row = ctx.store.conversation(need("id"));
      if (row?.kind !== "session") throw clientError("Task not found", "找不到这个任务", "not_found");
      const project = row.project ? loadProjects(ctx.home).find((p) => p.id === row.project) : undefined;
      const resolved = resolveSessionWorkspace(row, project, str("workspace"));
      const { workspaces, selectedWs, activePath, activeBranch, effectiveBase } = resolved;
      const git =
        row.status === "ready" && activePath && existsSync(activePath) && (selectedWs?.git || existsSync(join(activePath, ".git")))
          ? await gitFacts(activePath, effectiveBase, {
              pr: Boolean(activeBranch),
              commits: Boolean(activeBranch),
              env: serverEnv(ctx.home),
            })
          : undefined;
      // Only when a PR was looked for: a folder without a branch of its own says nothing of the session's PR (one its
      // person chose to follow may be checked out elsewhere, src/sessions/pr-folders.ts).
      const own = !selectedWs || selectedWs.primary || selectedWs.path === row.cwd;
      if (git && activeBranch && own) ctx.updatePrCache(row.id, git.pr);
      const worktreeRepoReals = new Set(workspaces.filter((w) => w.worktree).map((w) => safeRealPath(w.repo)));
      const cwdReal = row.cwd ? safeRealPath(row.cwd) : "";
      const availableRepos = (project?.folders ?? [])
        .filter((f) => f.git && !worktreeRepoReals.has(safeRealPath(f.path)) && safeRealPath(f.path) !== cwdReal)
        .map((f) => ({ repo: f.path, name: f.name, ...(f.base ? { base: f.base } : {}) }));
      const logFile = join(conversationSessionDir(ctx.home, row.id), "prepare.log");
      const setupLog = readTailLines(logFile, 80);
      const hasStartScript = Boolean(project?.start && existsSync(project.start));
      const hasSetupScript = Boolean(project?.folders.some((f) => f.setupFile));
      const pr = git?.pr && { ...git.pr, tone: prToneOf(prSummaryFromInfo(git.pr)) };
      const task = ctx.tasks.get(row.id);
      const facts = {
        cwd: activePath,
        primaryCwd: row.cwd,
        base: effectiveBase,
        worktree: Boolean(selectedWs ? selectedWs.worktree : row.branch),
      };
      return {
        ...facts,
        branch: activeBranch ?? null,
        ...nextSteps(
          {
            ...facts,
            git,
            pr,
            // As its task goes by it: another pull request still followed is work that goes on.
            merged: (pr ? pr.tone === "merged" : own) && sessionPrs(ctx.store, row.id, ctx.prSummary(row.id)).merged,
            done: Boolean(task?.doneAt),
            ...(task?.status.reason === "ready" ? { ready: { line: task.status.line } } : {}),
          },
          client.language,
        ),
        extraDirs: row.extraDirs,
        workspaces,
        activeWorkspace: activePath,
        availableRepos,
        git: git && { ...git, pr },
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
    },
    "sessions.pr.setFollowed": ({ str, need, params }) => {
      const row = ctx.store.conversation(need("id"));
      if (row?.kind !== "session") throw clientError("Task not found", "找不到这个任务", "not_found");
      // The PR shown beside the switch; a client that does not say (iOS, an older desktop app) shows the session's own.
      const badge = ctx.prSummary(row.id);
      const pr = str("pr")?.trim() || (badge?.state === "OPEN" ? badge.url : undefined);
      ctx.prFollow.setEnabled(row.id, params.enabled === true, pr);
      return { prFollow: ctx.prFollow.follows(row.id, pr) };
    },
    "sessions.diff.get": async ({ str, need, params }) => {
      const row = ctx.store.conversation(need("id"));
      if (row?.kind !== "session") throw clientError("Task not found", "找不到这个任务", "not_found");
      if (row.status !== "ready" || !row.cwd || !existsSync(row.cwd))
        throw clientError("The task’s working folder isn’t ready yet", "任务的工作目录尚未就绪", "conflict");
      const project = row.project ? loadProjects(ctx.home).find((p) => p.id === row.project) : undefined;
      const scopeRaw = str("scope") ?? "working";
      if (scopeRaw !== "working" && scopeRaw !== "branch")
        throw clientError(`Invalid diff scope: ${scopeRaw}`, `无效的差异范围：${scopeRaw}`, "invalid_params");
      const file = str("file") || undefined;
      const fileOnly = params.fileOnly === true;
      const { activePath, effectiveBase } = resolveSessionWorkspace(row, project, str("workspace"));
      if (!activePath || !existsSync(activePath)) throw clientError("The workspace folder does not exist", "工作区目录不存在", "not_found");
      return await sessionDiff(activePath, effectiveBase, scopeRaw, file, fileOnly);
    },
    "sessions.worktrees.add": async ({ str, need }) => {
      const id = need("id");
      return await ctx.addSessionWorktree(id, {
        repo: need("repo"),
        base: str("base") || undefined,
        branch: str("branch") || undefined,
        runSetup: true,
      });
    },
    "sessions.setup.retry": ({ need }) => ctx.handleSetupAction(need("id"), "retry"),
    "sessions.setup.skip": ({ need }) => ctx.handleSetupAction(need("id"), "skip"),
    "sessions.setup.cancel": ({ need }) => ctx.handleSetupAction(need("id"), "cancel"),
    "sessions.script.get": ({ need }) => {
      const { id, configured } = scriptOf(need("id"));
      return { runner: ctx.runner.status(id, configured) };
    },
    "sessions.script.stop": async ({ need }) => {
      const { id, configured } = scriptOf(need("id"));
      return { runner: await ctx.runner.stop(id, configured) };
    },
    "sessions.script.start": async ({ need }) => {
      const { id, row, project, configured } = scriptOf(need("id"));
      if (!project || !configured)
        throw clientError("This project doesn’t have a start script (start.sh) yet", "该项目尚未配置启动脚本（start.sh）", "not_configured");
      const place = sessionEnv(project, { workspaces: row.workspaces, sessionDir: row.sessionDir, port: ctx.store.sessionPort(id, PORT_SPAN) });
      const env = { ...serverEnv(ctx.home), ...place, PATH: withAutomation(await toolPath(row.cwd)) };
      if (ctx.isDraining() || ctx.isStopping()) throw restartingError();
      if (ctx.store.conversation(id)?.status !== "ready")
        throw clientError("The task’s working folder isn’t there any more", "任务的工作目录已清理", "not_found");
      return { runner: ctx.runner.start(ctx.home, id, project, row.cwd, env) };
    },
    "sessions.base.sync": async ({ str, need }) => {
      const id = need("id");
      const row = ctx.store.conversation(id);
      if (row?.kind !== "session" || row.status !== "ready") throw clientError("The task isn’t ready yet", "任务尚未就绪", "conflict");
      const project = row.project ? loadProjects(ctx.home).find((p) => p.id === row.project) : undefined;
      const { activePath, activeBranch, effectiveBase } = resolveSessionWorkspace(row, project, str("workspace"));
      if (!activePath || !existsSync(activePath)) throw clientError("The workspace folder does not exist", "工作区目录不存在", "not_found");
      if (!activeBranch)
        throw clientError("The workspace isn’t on its own branch, so it can’t sync with the base branch", "当前工作区不在独立分支上，无法同步基础分支");
      if (ctx.host.isBusy(id))
        throw clientError("The task is running. Stop it before syncing with the base branch.", "任务正在运行，先停止后再同步基础分支", "conflict");
      if (ctx.archivingSessions.has(id))
        throw clientError(
          "The task’s folder is being cleaned up, so it can’t sync with the base branch",
          "正在清理任务的工作目录，无法同步基础分支",
          "conflict",
        );
      if (ctx.syncingSessions.has(id)) throw clientError("Already syncing with the base branch. Please wait.", "正在同步基础分支，请稍候", "conflict");
      if (!effectiveBase) throw clientError("No base branch configured", "未配置基础分支", "not_configured");
      const modeRaw = str("mode") ?? "rebase";
      if (modeRaw !== "rebase" && modeRaw !== "merge") throw clientError(`Invalid sync mode: ${modeRaw}`, `无效的同步方式：${modeRaw}`, "invalid_params");
      ctx.syncingSessions.add(id);
      try {
        return await syncSessionBase(activePath, effectiveBase, modeRaw, serverEnv(ctx.home), client.language);
      } finally {
        ctx.syncingSessions.delete(id);
      }
    },
    "sessions.pr.merge": async ({ str, bool, need }) => {
      const id = need("id");
      const row = ctx.store.conversation(id);
      if (row?.kind !== "session" || row.status !== "ready") throw clientError("The task isn’t ready yet", "任务尚未就绪", "conflict");
      const project = row.project ? loadProjects(ctx.home).find((p) => p.id === row.project) : undefined;
      const { selectedWs, activePath, activeBranch, effectiveBase } = resolveSessionWorkspace(row, project, str("workspace"));
      if (!activePath || !existsSync(activePath)) throw clientError("The workspace folder does not exist", "工作区目录不存在", "not_found");
      if (!activeBranch) throw clientError("The workspace is not on its own branch", "当前工作区不在独立分支上");
      const methodRaw = str("method") ?? "squash";
      if (methodRaw !== "squash" && methodRaw !== "merge" && methodRaw !== "rebase")
        throw clientError(`Invalid merge method: ${methodRaw}`, `无效的合并方式：${methodRaw}`, "invalid_params");
      const deleteRemoteBranch = bool("deleteBranch") === true;
      const result = await mergeSessionPr(activePath, activeBranch, effectiveBase, methodRaw, deleteRemoteBranch, serverEnv(ctx.home));
      if (!selectedWs || selectedWs.primary || selectedWs.path === row.cwd) ctx.updatePrCache(id, result.pr);
      return result;
    },
  };
}
