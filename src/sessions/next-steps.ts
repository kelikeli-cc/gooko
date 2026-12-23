// What a session's work can go on with, and the one step to put forward, worked out once for every app from what
// `session_info` found (its folder, its pull request) and where its task stands. The apps show a button for a step and
// send its `prompt` as the person's own message, so a prompt is in the language they read the app in: the reply's
// language follows their messages.

import { type ClientLanguage, say } from "../local-text.ts";
import type { PrInfo, SessionStep, SessionStepKind } from "../protocol.ts";

export interface StepFacts {
  /** The folder shown, and the session's own when that is another one. */
  readonly cwd?: string;
  readonly primaryCwd?: string;
  readonly base?: string;
  readonly worktree: boolean;
  /** What git says of the folder (none: it is not there, or not a repository). */
  readonly git?: { readonly dirty?: number; readonly ahead?: number };
  readonly pr?: PrInfo;
  /** The session's pull request was merged, as last seen (also when the folder no longer finds it). */
  readonly merged: boolean;
  /** Its task: finished already, or proposed as finished with this line. */
  readonly done: boolean;
  readonly ready?: { readonly line?: string };
}

/** Its steps, the most pressing first, and `next`: the one to put forward (none when nothing presses). */
export function nextSteps(facts: StepFacts, language: ClientLanguage | undefined): { readonly steps: readonly SessionStep[]; readonly next?: SessionStepKind } {
  const { pr, git } = facts;
  if (facts.merged) return facts.done ? { steps: [] } : { steps: [{ kind: "finish" }], next: "finish" };
  if (pr) {
    if (pr.state !== "OPEN") return { steps: [] };
    const conflicting = pr.mergeable === "CONFLICTING";
    const changesRequested = pr.reviewDecision === "CHANGES_REQUESTED";
    const reviews: SessionStep[] =
      changesRequested || (pr.commentCount ?? 0) > 0 ? [{ kind: "address_reviews", prompt: reviewsPrompt(pr, facts, language) }] : [];
    // Comments alone can be gone through, but they hold nothing up: merging goes before them, and they are not put forward.
    const steps: SessionStep[] = [
      ...(conflicting ? [{ kind: "resolve_conflicts" as const, prompt: conflictsPrompt(pr, facts, language) }] : []),
      ...((pr.checks?.failed ?? 0) > 0 ? [{ kind: "fix_ci" as const, prompt: fixCiPrompt(pr, facts, language) }] : []),
      ...(changesRequested ? reviews : []),
      ...(!pr.draft && !conflicting ? [{ kind: "merge" as const }] : []),
      ...(changesRequested ? [] : reviews),
    ];
    const next = steps.find((step) => step.kind !== "address_reviews" || changesRequested)?.kind;
    return { steps, ...(next ? { next } : {}) };
  }
  if (facts.worktree && git && ((git.dirty ?? 0) > 0 || (git.ahead ?? 0) > 0))
    return { steps: [{ kind: "open_pr", prompt: openPrPrompt(facts, language) }], next: "open_pr" };
  if (facts.ready && !facts.done) return { steps: [{ kind: "finish", ...(facts.ready.line ? { note: facts.ready.line } : {}) }], next: "finish" };
  return { steps: [] };
}

/** Which folder it is about, when it is not the session's own. */
const folderNote = ({ cwd, primaryCwd }: StepFacts, language: ClientLanguage | undefined): string =>
  !cwd || !primaryCwd || cwd === primaryCwd ? "" : say(language, ` (working folder: ${cwd})`, `（工作区目录：${cwd}）`);

function openPrPrompt(facts: StepFacts, language: ClientLanguage | undefined): string {
  const folder = folderNote(facts, language);
  const base = facts.base ? say(language, ` (base branch: ${facts.base})`, `（基础分支：${facts.base}）`) : "";
  return say(
    language,
    `Review the changes on the current branch${folder}${base} and run the checks it needs. Commit anything uncommitted with a clear message, push the branch, open a pull request the way this project does, then send me its link.`,
    `请检查当前分支的改动${folder}${base}，运行必要的验证/类型检查；若有未提交修改请整理清晰提交信息并 commit，然后推送分支并按项目规范创建 Pull Request，完成后把 PR 链接贴给我`,
  );
}

function fixCiPrompt(pr: PrInfo, facts: StepFacts, language: ClientLanguage | undefined): string {
  const folder = folderNote(facts, language);
  const failed = (pr.checks?.items ?? []).filter((check) => check.status === "fail").map((check) => `- ${check.name}${check.url ? ` (${check.url})` : ""}`);
  const list = failed.length > 0 ? failed.join("\n") : say(language, `- see gh pr checks ${pr.url}`, `- 请用 gh pr checks ${pr.url} 查看失败项`);
  return say(
    language,
    `CI failed on PR #${pr.number} (${pr.url})${folder}:\n${list}\nRead the failing logs, find the cause and fix it; push once the checks pass locally.`,
    `PR #${pr.number} (${pr.url})${folder} 的 CI 检查失败了：\n${list}\n请拉取失败日志定位根因并修复，验证通过后提交并推送更新。`,
  );
}

function reviewsPrompt(pr: PrInfo, facts: StepFacts, language: ClientLanguage | undefined): string {
  const folder = folderNote(facts, language);
  return say(
    language,
    `Go through the latest review comments on PR #${pr.number} (${pr.url})${folder} one by one, fix what is reasonable, check locally, push, then tell me what you did with each.`,
    `请检查 PR #${pr.number} (${pr.url})${folder} 上最新的 review 意见和评论，逐条分析并修复合理建议，本地验证后提交推送，最后汇总每条意见的处理结果给我`,
  );
}

function conflictsPrompt(pr: PrInfo, facts: StepFacts, language: ClientLanguage | undefined): string {
  const folder = folderNote(facts, language);
  const base = facts.base || pr.baseRef || say(language, "the base branch", "基础分支");
  return say(
    language,
    `PR #${pr.number} (${pr.url})${folder} conflicts with ${base}. Pull the latest ${base} into the current branch, resolve every conflict, run the checks, and push once it is right.`,
    `PR #${pr.number} (${pr.url})${folder} 与 ${base} 存在合并冲突。请拉取最新 ${base} 并同步到当前分支，妥善解决所有冲突后运行验证/类型检查，确认无误后推送更新。`,
  );
}
