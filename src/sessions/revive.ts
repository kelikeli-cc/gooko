// A finished session whose folder was put away is carried on by writing in it again: the same conversation, its folder
// set up anew. It goes through the ordinary setup (src/sessions/lifecycle.ts), and the message waits for that
// (src/sessions/turns.ts), so its progress, a failure, Retry and a restart are the ones a new session has.

import { existsSync, mkdirSync } from "node:fs";
import { clientError, errorText, type LocalText } from "../client-errors.ts";
import { REFUSALS } from "../command-refusals.ts";
import { clip } from "../gooko/helpers.ts";
import { type GookoHome, toolEnv } from "../home.ts";
import { branchExists, git } from "../projects/common.ts";
import { fetchPrInfo, loadProjects, mergedPrCoversBranch, PORT_SPAN, type Project, slugify, worktreeBranches } from "../projects.ts";
import type { SessionWorkspace } from "../protocol.ts";
import { personLanguage } from "../reply-language.ts";
import type { ConversationRow, Store } from "../store.ts";
import { sessionClosing, sessionFoldersBusy, withSessionFolders } from "./folders.ts";
import { defaultRetryPlannedWorktrees, firstRequest, type PlannedSessionWorktree } from "./layout.ts";
import { handleSetupAction, runSessionSetup, type SessionLifecycleContext, sessionWorktreeList } from "./lifecycle.ts";
import { loadFollowState, writeFollowState } from "./pr-follow-state.ts";
import { safeRealPath } from "./workspace.ts";

const PROJECT_GONE: LocalText = {
  en: "Its project was removed, so its folder can’t be set up again. Start a new task instead.",
  zh: "所属项目已移除，没法重新准备工作目录，请新建任务",
};

const FOLDER_BUSY: LocalText = {
  en: "Its folder is still being cleaned up. Try again in a moment.",
  zh: "工作目录还在清理，请稍后再试",
};

/** What became of one worktree: still on disk, its branch checked out again, or a new branch, and why. */
interface RevivedWorktree {
  readonly plan: PlannedSessionWorktree;
  /** `branch_in_use`: the branch it had, which the new one starts from. */
  readonly from?: string;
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
  // Its agent may have switched branches there: the folder says which one it is on.
  if (existsSync(ws.path)) return { plan: { ...plan, branch: (await git(ws.path, ["branch", "--show-current"]).catch(() => "")) || branch }, how: "kept" };
  const tipOf = (ref: string) => git(ws.repo, ["rev-parse", "--verify", "--quiet", ref]).catch(() => undefined);
  const local = await tipOf(`refs/heads/${branch}`);
  // Git deletes a local branch once it was pushed, merged or not: what was pushed is still its work.
  const pushed = local ? "" : await git(ws.repo, ["for-each-ref", "--count=1", "--format=%(refname)", `refs/remotes/*/${branch}`]).catch(() => "");
  const tip = local ?? (pushed ? await tipOf(pushed) : undefined);
  if (!tip) return { plan: { ...plan, branch: await nextBranch(ws.repo, branch), revived: "new" }, how: "branch_gone" };
  // GitHub not answering reads as "not merged": its own commits are never left behind for a guess.
  const pr = await fetchPrInfo(ws.repo, branch, ws.base, { ...process.env, ...toolEnv(home) }).catch(() => undefined);
  if (mergedPrCoversBranch(pr, tip)) return { plan: { ...plan, branch: await nextBranch(ws.repo, branch), revived: "new" }, how: "merged" };
  if (!local) await git(ws.repo, ["branch", "--track", branch, pushed]);
  else if ((await worktreeBranches(ws.repo)).some((one) => one.branch === branch)) {
    const next = await nextBranch(ws.repo, branch);
    await git(ws.repo, ["branch", "--no-track", next, branch]);
    return { plan: { ...plan, branch: next, revived: "checkout" }, how: "branch_in_use", from: branch };
  }
  return { plan: { ...plan, branch, revived: "checkout" }, how: "checked_out" };
}

/** For the model, with its next message: what it remembers of its folder may no longer hold. */
function note(worktrees: readonly RevivedWorktree[]): string {
  const lines = worktrees.map(({ plan, how, from }) => {
    const where = `${plan.name}: `;
    if (how === "kept") return `${where}the worktree stayed as it was, on ${plan.branch}, with any changes left uncommitted in it. Look at git status first.`;
    if (how === "checked_out") return `${where}a fresh worktree on your branch ${plan.branch}, with the commits it had.`;
    if (how === "branch_in_use") return `${where}your branch ${from} is checked out elsewhere, so you are on ${plan.branch}, which starts from it.`;
    const why = how === "merged" ? "its pull request was merged" : "its old branch is gone, usually because its pull request was merged";
    return `${where}${why}, so you are on a new branch, ${plan.branch}, from the latest ${plan.base ?? "base"}. More work goes in a new pull request.`;
  });
  return [
    "This task was finished and its folder cleaned up; it is being carried on now, in the same conversation.",
    ...lines,
    "Processes you started, temporary files and ignored files are gone, and files may have changed: read them again before relying on what you remember.",
  ].join("\n");
}

/**
 * Another session took a folder's name since: this one gets a new folder, and does not take that one's for its own. Of
 * two put-away ones that name the same folder, it is the one's that was at work last (it could only get it once the other was gone).
 */
function letGoOfTakenFolders(store: Store, row: ConversationRow): void {
  const lastAt = (c: ConversationRow) => Math.max(c.createdAt, c.lastActivityAt ?? 0);
  const theirs = new Set(
    store
      .listConversations()
      .filter((c) => c.id !== row.id && c.kind === "session" && (c.status !== "archived" || lastAt(c) > lastAt(row)))
      .flatMap((c) => [c.sessionDir, c.cwd, ...c.workspaces.filter((w) => w.worktree).map((w) => w.path)])
      .filter((path): path is string => Boolean(path) && existsSync(path!)),
  );
  const taken = (path: string | null) => path !== null && theirs.has(path);
  const worktrees = row.workspaces.filter((w) => w.worktree);
  if (!taken(row.sessionDir) && !worktrees.some((w) => taken(w.path))) return;
  const mine = new Set(worktrees.map((w) => w.path));
  store.setSessionDir(row.id, null);
  store.setWorkspaces(
    row.id,
    row.workspaces.map((w) => (w.worktree ? { ...w, path: "" } : w)),
  );
  store.setExtraDirs(
    row.id,
    row.extraDirs.filter((dir) => !mine.has(dir)),
  );
  if (mine.has(row.cwd)) store.setWorktree(row.id, "", row.branch ?? "");
}

/** What a try to set it up again found and said, for the next one (kept until one succeeds, over a restart too). */
interface Tried {
  /** Repositories whose folder had stayed: their setup is not run again over what is in it. */
  readonly kept: readonly string[];
  /** Repositories the model was told about. */
  readonly told: readonly string[];
}
const NOT_TRIED = '{"kept":[],"told":[]}';
const triedKey = (id: string) => `revive:${id}`;
const triedBefore = (store: Store, id: string): Tried => JSON.parse(store.kvGet(triedKey(id)) ?? NOT_TRIED) as Tried;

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
  if (row.status !== "failed") ctx.store.kvSet(triedKey(id), NOT_TRIED);
  // Its ports, while the one that may hold them now still counts as the only one that does.
  if (row.port !== null) ctx.store.sessionPort(id, PORT_SPAN);
  ctx.setupTrackers.delete(id);
  ctx.store.setStatus(id, "preparing");
  ctx.host.unretire(id);
  ctx.revived(row);
  ctx.host.listChanged();
  ctx.trackJob(
    withSessionFolders(id, () => prepareAgain(ctx, id, project, setupDone)).catch((error: unknown) => {
      if (ctx.store.conversation(id)?.status !== "preparing") return;
      ctx.store.setStatus(id, "failed", clip(errorText(error, personLanguage(ctx.home, ctx.store, row.userId)), 600));
      ctx.host.listChanged();
    }),
  );
  return undefined;
}

async function prepareAgain(ctx: SessionLifecycleContext, id: string, project: Project | undefined, setupDone?: ReadonlySet<string>): Promise<void> {
  const before = ctx.store.conversation(id)!;
  if (before.status !== "preparing") return; // cancelled while it waited
  // One from before a session kept a list of its worktrees: the one it has goes on that list.
  const derived = before.workspaces.some((w) => w.worktree && w.branch) ? [] : sessionWorktreeList(before, project);
  if (derived.length) ctx.store.setWorkspaces(id, [...derived, ...before.workspaces.filter((w) => !w.primary)]);
  letGoOfTakenFolders(ctx.store, ctx.store.conversation(id)!);
  const row = ctx.store.conversation(id)!;
  const worktrees = row.workspaces.filter((w) => w.worktree && w.branch);
  if (project && !worktrees.length && !row.cwd) {
    // It was finished before its first setup ever made a folder: set up as a new one is, its first message first.
    ctx.store.clearFirstUnsent(id);
    return runSessionSetup(ctx, id, project, slugify(row.title), firstRequest(ctx, row, project), defaultRetryPlannedWorktrees(project, row));
  }
  if (!project || !worktrees.length) {
    // Work outside a project has a folder of its own; a project's own folder is where it was.
    if (!project && row.cwd) mkdirSync(row.cwd, { recursive: true });
    // Without a project there is nothing to set an added worktree up by: its agent adds it again when it needs it.
    const gone = worktrees.filter((w) => !existsSync(w.path));
    if (gone.length) {
      const paths = new Set(gone.map((w) => w.path));
      ctx.store.setWorkspaces(
        id,
        row.workspaces.filter((w) => !paths.has(w.path)),
      );
      ctx.store.setExtraDirs(id, [...row.extraDirs.filter((dir) => !paths.has(dir)), ...gone.map((w) => w.repo)]);
      const branches = gone.map((w) => `${w.name} (its branch was ${w.branch})`).join(", ");
      ctx.store.addNote(
        id,
        `This task was finished and is being carried on now. Its worktree of ${branches} is gone; add one again if you need it.`,
        "Workspace",
      );
    }
    ctx.store.setStatus(id, "ready");
    ctx.host.listChanged();
    return;
  }
  const revived = await Promise.all(worktrees.map((ws) => planWorktree(ctx.home, project, ws)));
  if (ctx.store.conversation(id)?.status !== "preparing") return; // cancelled meanwhile
  const real = (one: RevivedWorktree) => safeRealPath(one.plan.repo);
  const tried = triedBefore(ctx.store, id);
  // What a try before this one made is there now, but never was set up.
  const kept = revived.filter((one) => one.how === "kept" && (tried.kept.includes(real(one)) || !tried.told.includes(real(one)))).map(real);
  if (revived.some((one) => one.how !== "kept" && one.how !== "checked_out")) {
    // The pull request of the branch before is not this one's: neither its badge nor whether it was followed.
    ctx.updatePrCache(id, undefined);
    const { declined, declinedAll } = loadFollowState(ctx.store, id);
    writeFollowState(ctx.store, id, { on: false, ...(declined ? { declined } : {}), ...(declinedAll ? { declinedAll } : {}), prs: {}, wakes: [] });
  }
  if (row.sessionDir) mkdirSync(row.sessionDir, { recursive: true });
  const untold = revived.filter((one) => !tried.told.includes(real(one)));
  if (untold.length) ctx.store.addNote(id, note(untold), "Workspace");
  ctx.store.kvSet(triedKey(id), JSON.stringify({ kept, told: revived.map(real) } satisfies Tried));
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
    new Set([...kept, ...(setupDone ?? [])]),
  );
  if (ctx.store.conversation(id)?.status === "ready") ctx.store.kvSet(triedKey(id), NOT_TRIED);
}

/** Retry, skip or cancel a setup. One that was at work before (its folder being set up again) is taken up again on Retry. */
export async function setupAction(ctx: SessionLifecycleContext, id: string, action: "retry" | "skip" | "cancel"): Promise<{ ok: true; setup: string }> {
  // Until its folders are looked at, what is there may be about to go.
  if (action === "skip" && sessionFoldersBusy(id) && !ctx.setupTrackers.has(id)) throw clientError(FOLDER_BUSY.en, FOLDER_BUSY.zh);
  if (action !== "retry" || ctx.store.conversation(id)?.status !== "failed" || ctx.store.lastSeq(id) === 0) return handleSetupAction(ctx, id, action);
  const refused = reviveSession(ctx, id, ctx.setupTrackers.get(id)?.setupDone);
  if (refused) throw clientError(refused.en, refused.zh);
  return { ok: true, setup: "preparing" };
}

/** What the conversation host asks of a session's folders (src/conversation-hooks.ts). */
export const sessionFolderHooks = (ctx: () => SessionLifecycleContext) => ({
  revive: (id: string) => reviveSession(ctx(), id),
  closing: sessionClosing,
});
