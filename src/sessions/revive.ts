// A finished session whose folder was put away is carried on by writing in it again: the same conversation, its folder
// set up anew. It goes through the ordinary setup (src/sessions/lifecycle.ts), and the message waits for that
// (src/sessions/turns.ts), so its progress, a failure, Retry and a restart are the ones a new session has.

import { existsSync, mkdirSync } from "node:fs";
import { clientError, errorText, type LocalText } from "../client-errors.ts";
import { REFUSALS } from "../command-refusals.ts";
import { clip } from "../gooko/helpers.ts";
import { type GookoHome, toolEnv } from "../home.ts";
import { branchExists, git } from "../projects/common.ts";
import { fetchPrInfo, loadProjects, mergedPrCoversBranch, type Project, slugify, worktreeBranches } from "../projects.ts";
import type { SessionWorkspace } from "../protocol.ts";
import { personLanguage } from "../reply-language.ts";
import type { ConversationRow, Store } from "../store.ts";
import { sessionFoldersBusy, withSessionFolders } from "./folders.ts";
import type { PlannedSessionWorktree } from "./layout.ts";
import { handleSetupAction, runSessionSetup, type SessionLifecycleContext, sessionWorktreeList } from "./lifecycle.ts";
import { loadFollowState, writeFollowState } from "./pr-follow-state.ts";
import { safeRealPath } from "./workspace.ts";

const PROJECT_GONE: LocalText = {
  en: "Its project was removed, so its folder can’t be set up again. Start a new task instead.",
  zh: "所属项目已移除，没法重新准备工作目录，请新建任务",
};

/** What became of one worktree: still on disk, its branch checked out again, or a new branch, and why. */
interface RevivedWorktree {
  readonly plan: PlannedSessionWorktree;
  readonly how: "kept" | "checked_out" | "merged" | "branch_in_use" | "branch_gone";
}

/** `fix` → `fix-2` → `fix-3`: a name of its own, so the merged pull request of the old one is not taken for the new work's. */
async function nextBranch(repo: string, branch: string): Promise<string> {
  const [, stem = branch, last] = /^(.+)-(\d)$/.exec(branch) ?? [];
  const taken = async (name: string) =>
    (await branchExists(repo, name)) || Boolean(await git(repo, ["for-each-ref", "--count=1", `refs/remotes/*/${name}`]).catch(() => ""));
  for (let n = last ? Number(last) + 1 : 2; ; n += 1) if (!(await taken(`${stem}-${n}`))) return `${stem}-${n}`;
}

async function planWorktree(home: GookoHome, project: Project, ws: SessionWorkspace): Promise<RevivedWorktree> {
  const branch = ws.branch!;
  const isPrimary = safeRealPath(ws.repo) === safeRealPath(project.repo);
  const plan = { repo: ws.repo, name: ws.name, isPrimary, ...(ws.base ? { base: ws.base } : {}) };
  if (existsSync(ws.path)) return { plan: { ...plan, branch }, how: "kept" };
  const tip = await git(ws.repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).catch(() => undefined);
  if (!tip) return { plan: { ...plan, branch: await nextBranch(ws.repo, branch), revived: "new" }, how: "branch_gone" };
  // GitHub not answering reads as "not merged": its own commits are never left behind for a guess.
  const pr = await fetchPrInfo(ws.repo, branch, ws.base, { ...process.env, ...toolEnv(home) }).catch(() => undefined);
  if (mergedPrCoversBranch(pr, tip)) return { plan: { ...plan, branch: await nextBranch(ws.repo, branch), revived: "new" }, how: "merged" };
  const inUse = (await worktreeBranches(ws.repo)).some((one) => one.branch === branch);
  if (inUse) return { plan: { ...plan, base: branch, branch: await nextBranch(ws.repo, branch), revived: "new" }, how: "branch_in_use" };
  return { plan: { ...plan, branch, revived: "checkout" }, how: "checked_out" };
}

/** For the model, with its next message: what it remembers of its folder may no longer hold. */
function note(worktrees: readonly RevivedWorktree[]): string {
  const lines = worktrees.map(({ plan, how }) => {
    const where = `${plan.name}: `;
    if (how === "kept") return `${where}the worktree stayed as it was, on ${plan.branch}, with any changes left uncommitted in it. Look at git status first.`;
    if (how === "checked_out") return `${where}a fresh worktree on your branch ${plan.branch}, with the commits it had.`;
    if (how === "branch_in_use") return `${where}your branch ${plan.base} is checked out elsewhere, so you are on ${plan.branch}, which starts from it.`;
    const why = how === "merged" ? "its pull request was merged" : "its old branch is gone, usually because its pull request was merged";
    return `${where}${why}, so you are on a new branch, ${plan.branch}, from the latest ${plan.base ?? "base"}. More work goes in a new pull request.`;
  });
  return [
    "This task was finished and its folder cleaned up; it is being carried on now, in the same conversation.",
    ...lines,
    "Processes you started, temporary files and ignored files are gone, and files may have changed: read them again before relying on what you remember.",
  ].join("\n");
}

/** Another open session took the folder's name since: this one gets a new folder, and does not take that one's for its own. */
function letGoOfTakenFolder(store: Store, row: ConversationRow): void {
  const mine = new Set([row.sessionDir, ...row.workspaces.filter((w) => w.worktree).map((w) => w.path)].filter(Boolean));
  const taken = store
    .listActiveConversations()
    .some((c) => c.id !== row.id && (mine.has(c.sessionDir) || mine.has(c.cwd) || c.workspaces.some((w) => w.worktree && mine.has(w.path))));
  if (!taken) return;
  store.setSessionDir(row.id, null);
  const without = row.workspaces.map((w) => (w.worktree ? { ...w, path: "" } : w));
  store.setWorkspaces(row.id, without);
}

/**
 * Takes a put-away session up again. Returns why it cannot, at once; its folder is made in the background, during which
 * it is `preparing` and what is sent to it waits. `setupDone`: folders (real paths) whose setup need not run again.
 */
export function reviveSession(ctx: SessionLifecycleContext, id: string, setupDone?: ReadonlySet<string>): LocalText | undefined {
  const row = ctx.store.conversation(id);
  if (row?.kind !== "session") return REFUSALS.noConversation(id);
  if (ctx.isDraining()) return REFUSALS.restarting;
  const project = row.project ? loadProjects(ctx.home).find((p) => p.id === row.project) : undefined;
  if (row.project && !project) return PROJECT_GONE;
  const again = row.status === "failed";
  ctx.setupTrackers.delete(id);
  ctx.store.setStatus(id, "preparing");
  ctx.host.unretire(id);
  ctx.revived(row);
  ctx.host.listChanged();
  ctx.trackJob(
    withSessionFolders(id, () => prepareAgain(ctx, id, project, setupDone, again)).catch((error: unknown) => {
      if (ctx.store.conversation(id)?.status !== "preparing") return;
      ctx.store.setStatus(id, "failed", clip(errorText(error, personLanguage(ctx.home, ctx.store, row.userId)), 600));
      ctx.host.listChanged();
    }),
  );
  return undefined;
}

async function prepareAgain(
  ctx: SessionLifecycleContext,
  id: string,
  project: Project | undefined,
  setupDone: ReadonlySet<string> | undefined,
  again: boolean,
): Promise<void> {
  letGoOfTakenFolder(ctx.store, ctx.store.conversation(id)!);
  const row = ctx.store.conversation(id)!;
  const own = row.workspaces.filter((w) => w.worktree && w.branch);
  const worktrees = own.length ? own : sessionWorktreeList(row, project);
  if (!project || !worktrees.length) {
    // Work outside a project has a folder of its own; a project's own folder is where it was.
    if (!project && row.cwd) mkdirSync(row.cwd, { recursive: true });
    ctx.store.setStatus(id, "ready");
    ctx.host.listChanged();
    return;
  }
  const revived = await Promise.all(worktrees.map((ws) => planWorktree(ctx.home, project, ws)));
  if (ctx.store.conversation(id)?.status !== "preparing") return; // cancelled meanwhile
  const kept = revived.filter((one) => one.how === "kept").map((one) => safeRealPath(one.plan.repo));
  if (revived.some((one) => one.plan.revived === "new")) {
    // The pull request of the branch before is not this one's: neither its badge nor whether it was followed.
    ctx.updatePrCache(id, undefined);
    const { declined, declinedAll } = loadFollowState(ctx.store, id);
    writeFollowState(ctx.store, id, { on: false, ...(declined ? { declined } : {}), ...(declinedAll ? { declinedAll } : {}), prs: {}, wakes: [] });
  }
  if (row.sessionDir) mkdirSync(row.sessionDir, { recursive: true });
  // What a try that failed already made was told then.
  const told = again ? revived.filter((one) => one.how !== "kept") : revived;
  if (told.length) ctx.store.addNote(id, note(told), "Workspace");
  await runSessionSetup(
    ctx,
    id,
    project,
    slugify(row.title),
    {
      project: project.id,
      title: row.title,
      origin: row.origin,
      userId: row.userId,
      ownerConversation: row.ownerConversation,
      client: ctx.host.lastClient(id),
    },
    revived.map((one) => one.plan),
    // A folder that stayed was set up before; one a failed try left behind may not have been.
    new Set(setupDone ?? (again ? [] : kept)),
  );
}

/** Retry, skip or cancel a setup. One that was at work before (its folder being set up again) is taken up again on Retry. */
export async function setupAction(ctx: SessionLifecycleContext, id: string, action: "retry" | "skip" | "cancel"): Promise<{ ok: true; setup: string }> {
  if (action !== "retry" || ctx.store.conversation(id)?.status !== "failed" || ctx.store.lastSeq(id) === 0) return handleSetupAction(ctx, id, action);
  const refused = reviveSession(ctx, id, ctx.setupTrackers.get(id)?.setupDone);
  if (refused) throw clientError(refused.en, refused.zh);
  return { ok: true, setup: "preparing" };
}

/** What the conversation host asks of a session's folders (src/conversation-hooks.ts). */
export const sessionFolderHooks = (ctx: () => SessionLifecycleContext) => ({
  revive: (id: string) => reviveSession(ctx(), id),
  foldersBusy: sessionFoldersBusy,
});
