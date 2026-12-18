// Which of a session's workspaces a request is about, and the real path of a folder (as given when it is gone).

import { existsSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { clientError } from "../client-errors.ts";
import type { Project } from "../projects.ts";
import type { SessionWorkspace } from "../protocol.ts";
import type { ConversationRow } from "../store.ts";

export function safeRealPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

export function resolveSessionWorkspace(
  row: ConversationRow,
  project: Project | undefined,
  requestedWorkspace?: string,
): {
  readonly workspaces: SessionWorkspace[];
  readonly selectedWs?: SessionWorkspace;
  readonly activePath: string;
  readonly activeBranch?: string;
  readonly effectiveBase?: string;
} {
  const workspaces: SessionWorkspace[] =
    row.workspaces.length > 0
      ? [...row.workspaces]
      : row.cwd
        ? [
            {
              repo: project?.repo ?? row.cwd,
              name: basename(project?.repo ?? row.cwd) || row.id,
              path: row.cwd,
              git: Boolean(project?.git || existsSync(join(row.cwd, ".git"))),
              worktree: Boolean(row.branch),
              ...(row.branch ? { branch: row.branch } : {}),
              ...((row.base ?? project?.base) ? { base: row.base ?? project?.base } : {}),
              primary: true,
            },
          ]
        : [];
  let selectedWs: SessionWorkspace | undefined;
  const req = requestedWorkspace?.trim();
  if (req) {
    const reqReal = safeRealPath(req);
    selectedWs = workspaces.find((w) => safeRealPath(w.path) === reqReal || safeRealPath(w.repo) === reqReal);
    if (!selectedWs) {
      throw clientError(`This workspace does not belong to the session: ${req}`, `工作区不属于当前会话：${req}`);
    }
  } else {
    selectedWs =
      workspaces.find((w) => w.path === row.cwd && w.git) ?? workspaces.find((w) => w.git) ?? workspaces.find((w) => w.path === row.cwd) ?? workspaces[0];
  }
  const activePath = selectedWs?.path ?? row.cwd;
  const isPrimaryCwd = Boolean(selectedWs && (selectedWs.primary || selectedWs.path === row.cwd));
  const activeBranch = selectedWs?.worktree ? (selectedWs.branch ?? (isPrimaryCwd ? (row.branch ?? undefined) : undefined)) : undefined;
  const effectiveBase = selectedWs?.worktree ? (selectedWs.base ?? (isPrimaryCwd ? (row.base ?? project?.base) : undefined)) : undefined;
  return { workspaces, selectedWs, activePath, activeBranch, effectiveBase };
}
