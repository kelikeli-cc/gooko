// Pure types, prompt builders, and shell/URL formatting helpers for session workspace views.
import type { PrInfo, SessionCommitInfo, SessionRunnerState, SessionWorkspace, SetupProgress } from "../../client.ts";
import { language } from "../../i18n.ts";

export type SessionDetailsTab = "changes" | "branch";

export interface SessionInfoData {
  cwd: string;
  primaryCwd?: string;
  branch?: string | null;
  base?: string;
  worktree: boolean;
  extraDirs: string[];
  workspaces?: SessionWorkspace[];
  activeWorkspace?: string;
  availableRepos?: { repo: string; name: string; base?: string }[];
  error?: string | null;
  setupLog?: string;
  setupProgress?: SetupProgress;
  runner?: SessionRunnerState;
  hasSetupScript?: boolean;
  hasStartScript?: boolean;
  /** The session's own folder holding its worktrees (sessions made before that layout have none). */
  sessionDir?: string;
  /** First of the session's ports and how many it has. */
  port?: number;
  portSpan?: number;
  /** PR follow-up wakes the session on new feedback (on unless turned off). */
  prFollow?: boolean;
  git?: {
    branch?: string;
    head?: string;
    lastCommit?: string;
    dirty?: number;
    files?: { status: string; path: string; added?: number; removed?: number }[];
    insertions?: number;
    deletions?: number;
    ahead?: number;
    behind?: number;
    pr?: PrInfo;
    commits?: SessionCommitInfo[];
  };
}

/** POSIX single-quote escaping so copied SSH commands handle apostrophes, spaces, and `$` safely. */
export function shQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function buildSshCommand(serverHost: string, cwd: string): string {
  const bareHost = serverHost.replace(/^\[|\]$/g, "");
  const remote = `cd ${shQuote(cwd)} && exec $SHELL -l`;
  return `ssh -t -- ${shQuote(bareHost)} ${shQuote(remote)}`;
}

export const fileTone = (status: string): "add" | "del" | "rename" | "mod" => {
  const s = status.trim();
  if (s.includes("D") || s === "UU") return "del";
  if (s.includes("?") || s.includes("A")) return "add";
  if (s.includes("R") || s.includes("C")) return "rename";
  return "mod";
};

// These go out as the person's own message, so in the interface language: the reply language follows their messages.
const inEnglish = () => !language().startsWith("zh");

function workspaceNote(data?: SessionInfoData): string {
  if (!data?.cwd || !data.primaryCwd || data.cwd === data.primaryCwd) return "";
  return inEnglish() ? ` (working folder: ${data.cwd})` : `（工作区目录：${data.cwd}）`;
}

export function buildPrPrompt(data?: SessionInfoData): string {
  const repoHint = workspaceNote(data);
  if (inEnglish()) {
    const baseHint = data?.base ? ` (base branch: ${data.base})` : "";
    return `Review the changes on the current branch${repoHint}${baseHint} and run the checks it needs. Commit anything uncommitted with a clear message, push the branch, open a pull request the way this project does, then send me its link.`;
  }
  const baseHint = data?.base ? `（基础分支：${data.base}）` : "";
  return `请检查当前分支的改动${repoHint}${baseHint}，运行必要的验证/类型检查；若有未提交修改请整理清晰提交信息并 commit，然后推送分支并按项目规范创建 Pull Request，完成后把 PR 链接贴给我。`;
}

export function buildFixCiPrompt(pr: PrInfo, data?: SessionInfoData): string {
  const failed = pr.checks?.items.filter((c) => c.status === "fail") ?? [];
  const list = failed.map((c) => `- ${c.name}${c.url ? ` (${c.url})` : ""}`).join("\n");
  const repoHint = workspaceNote(data);
  if (inEnglish()) {
    return `CI failed on PR #${pr.number} (${pr.url})${repoHint}:\n${list || `- see gh pr checks ${pr.url}`}\nRead the failing logs, find the cause and fix it; push once the checks pass locally.`;
  }
  return `PR #${pr.number} (${pr.url})${repoHint} 的 CI 检查失败了：\n${list || `- 请用 gh pr checks ${pr.url} 查看失败项`}\n请拉取失败日志定位根因并修复，验证通过后提交并推送更新。`;
}

export function buildReviewFeedbackPrompt(pr: PrInfo, data?: SessionInfoData): string {
  const repoHint = workspaceNote(data);
  if (inEnglish()) {
    return `Go through the latest review comments on PR #${pr.number} (${pr.url})${repoHint} one by one, fix what is reasonable, check locally, push, then tell me what you did with each.`;
  }
  return `请检查 PR #${pr.number} (${pr.url})${repoHint} 上最新的 review 意见和评论，逐条分析并修复合理建议，本地验证后提交推送，最后汇总每条意见的处理结果给我。`;
}

export function buildResolveConflictsPrompt(pr: PrInfo, base?: string, data?: SessionInfoData): string {
  const target = base || pr.baseRef || (inEnglish() ? "the base branch" : "基础分支");
  const repoHint = workspaceNote(data);
  if (inEnglish()) {
    return `PR #${pr.number} (${pr.url})${repoHint} conflicts with ${target}. Pull the latest ${target} into the current branch, resolve every conflict, run the checks, and push once it is right.`;
  }
  return `PR #${pr.number} (${pr.url})${repoHint} 与 ${target} 存在合并冲突。请拉取最新 ${target} 并同步到当前分支，妥善解决所有冲突后运行验证/类型检查，确认无误后推送更新。`;
}

/** Rewrites localhost/loopback preview URLs to `serverHost` when viewing from a remote client (IPv6-safe). */
export function rewriteRunnerUrl(rawUrl: string, isLocal: boolean, serverHost?: string): string {
  if (isLocal || !serverHost) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    const h = parsed.hostname.toLowerCase();
    if (h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]" || h === "::" || h === "[::]") {
      const bare = serverHost.replace(/^\[|\]$/g, "");
      parsed.hostname = bare.includes(":") ? `[${bare}]` : bare;
      return parsed.toString();
    }
  } catch {}
  return rawUrl;
}
