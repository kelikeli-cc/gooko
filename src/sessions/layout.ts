import { realpathSync } from "node:fs";
import { clientError } from "../client-errors.ts";
import type { CreateSession } from "../gooko/helpers.ts";
import type { ProjectFolder } from "../projects/common.ts";
import { folderCopyPatterns, type Project, projectFolder, sanitizeBranchName, validateGitRef } from "../projects.ts";
import type { SessionFolderWorktreeInput, SetupStepProgress } from "../protocol.ts";
import { expandPath } from "../settings.ts";
import type { ConversationRow } from "../store.ts";
import type { SessionLifecycleContext } from "./lifecycle.ts";
import { safeRealPath } from "./workspace.ts";

export interface PlannedSessionWorktree {
  readonly repo: string;
  readonly name: string;
  readonly isPrimary: boolean;
  readonly base?: string;
  /** A branch of its own for this repository (default: the session's shared branch). */
  readonly branch?: string;
  /** A finished session taken up again (src/sessions/revive.ts): `branch` is this worktree's own, to check out or to make. */
  readonly revived?: "checkout" | "new";
}

/** A planned worktree's copy and setup work: what gets copied in and which script runs. */
interface SetupItem {
  readonly plan: PlannedSessionWorktree;
  readonly folder?: ProjectFolder;
  readonly patterns: readonly string[];
  readonly script?: string;
}

/** Secondary folders first, the Primary one last: its setup can use what theirs produced. */
export function setupItems(project: Project | undefined, plans: readonly PlannedSessionWorktree[]): SetupItem[] {
  const items = plans.map((plan) => {
    const folder = projectFolder(project, plan.repo);
    return { plan, folder, patterns: folder ? folderCopyPatterns(folder) : [], script: folder?.setupFile };
  });
  return [...items.filter((i) => !i.plan.isPrimary), ...items.filter((i) => i.plan.isPrimary)];
}

interface PlannedStep {
  readonly key: string;
  readonly step: SetupStepProgress;
}

/** The steps a setup shows, in order; per-folder steps carry the folder's name when there are several worktrees. */
export function plannedSteps(items: readonly SetupItem[]): PlannedStep[] {
  const multi = items.length > 1;
  const steps: PlannedStep[] = [
    { key: "fetch", step: { id: "fetch", state: "pending" } },
    { key: "worktree", step: { id: "worktree", state: "pending" } },
  ];
  for (const item of items) {
    const folder = multi ? { folder: item.plan.name } : {};
    if (item.patterns.length) steps.push({ key: `copy:${item.plan.repo}`, step: { id: "copy", state: "pending", ...folder } });
    if (item.script) steps.push({ key: `setup:${item.plan.repo}`, step: { id: "setup", state: "pending", ...folder } });
  }
  return steps;
}

/** Resolves planned git worktrees for a new session from explicit per-folder selections or project defaults. */
export function planSessionWorktrees(
  project: Project | undefined,
  request: {
    readonly worktree?: boolean;
    readonly base?: string;
    readonly branch?: string;
    readonly folderWorktrees?: readonly SessionFolderWorktreeInput[];
  },
): PlannedSessionWorktree[] {
  if (!project?.hasGit || request.worktree === false) return [];
  const safeReal = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  const planned: PlannedSessionWorktree[] = [];
  if (request.folderWorktrees && request.folderWorktrees.length > 0) {
    const folderByReal = new Map(project.folders.map((f) => [safeReal(f.path), f]));
    const chosen = new Set<string>();
    for (const item of request.folderWorktrees) {
      if (!item.worktree) continue;
      const key = safeReal(expandPath(item.repo.trim()));
      const folder = folderByReal.get(key);
      if (!folder?.git)
        throw clientError(`Project “${project.title}” has no Git source folder ${item.repo}`, `项目「${project.title}」中不包含该 Git 源文件夹：${item.repo}`);
      if (chosen.has(key)) continue;
      chosen.add(key);
      const effectiveBase = item.base?.trim() ? validateGitRef(item.base, "base") : folder.base ? validateGitRef(folder.base, "base") : undefined;
      const validatedBranch = sanitizeBranchName(item.branch ?? (folder.primary ? request.branch : undefined), project.branchPrefix);
      planned.push({
        repo: folder.path,
        name: folder.name,
        isPrimary: folder.primary,
        ...(effectiveBase ? { base: effectiveBase } : {}),
        ...(validatedBranch ? { branch: validatedBranch } : {}),
      });
    }
    // Keep Primary first if selected so cwd anchors to Primary.
    planned.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
  } else if (request.worktree === true || project.worktree) {
    const defaultGitFolders = project.folders.filter((f) => f.git && f.defaultWorktree);
    const targets = defaultGitFolders.length > 0 ? defaultGitFolders : request.worktree === true ? project.folders.filter((f) => f.git).slice(0, 1) : [];
    for (let i = 0; i < targets.length; i += 1) {
      const folder = targets[i]!;
      const rawBase = i === 0 && request.base ? request.base : folder.base;
      const effectiveBase = rawBase ? validateGitRef(rawBase, "base") : undefined;
      const validatedBranch = i === 0 ? sanitizeBranchName(request.branch, project.branchPrefix) : undefined;
      planned.push({
        repo: folder.path,
        name: folder.name,
        isPrimary: folder.primary,
        ...(effectiveBase ? { base: effectiveBase } : {}),
        ...(validatedBranch ? { branch: validatedBranch } : {}),
      });
    }
  }
  return planned;
}

/** What a session was created with, as far as its row tells. */
export const firstRequest = (ctx: SessionLifecycleContext, row: ConversationRow, project: Project): CreateSession => ({
  project: project.id,
  title: row.title,
  ...ctx.store.rawFirstPrompt(row.id),
  worktree: true,
  base: row.base ?? undefined,
  branch: row.branch ?? undefined,
  origin: row.origin,
  userId: row.userId,
  ownerConversation: row.ownerConversation,
  followUp: row.followUp,
  client: ctx.host.lastClient(row.id),
});

export function defaultRetryPlannedWorktrees(project: Project, row: ConversationRow): PlannedSessionWorktree[] {
  const existingWorktreeRepos = new Set(row.workspaces.filter((w) => w.worktree).map((w) => safeRealPath(w.repo)));
  const targets = project.folders.filter((f) => f.git && (f.defaultWorktree || existingWorktreeRepos.has(safeRealPath(f.path))));
  const chosen = targets.length > 0 ? targets : project.folders.filter((f) => f.git).slice(0, 1);
  return chosen.map((f, idx) => ({
    repo: f.path,
    name: f.name,
    isPrimary: f.primary,
    ...(idx === 0 && row.base ? { base: row.base } : f.base ? { base: f.base } : {}),
  }));
}
