// Session worktree setup, first-message delivery, and safe archive/preview lifecycle.

import { execFile } from "node:child_process";
import { existsSync, readdirSync, rmdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { clientError, errorText, pick } from "../client-errors.ts";
import type { ComputerController } from "../computer-control.ts";
import type { ConversationHost } from "../conversations.ts";
import { type CreateSession, clip, reportsToOwner, shouldWakeMainForSession } from "../gooko/helpers.ts";
import { conversationSessionDir, type GookoHome, toolEnv } from "../home.ts";
import type { Jobs } from "../jobs/jobs.ts";
import type { LeaseManager } from "../lease.ts";
import { mainOf } from "../people.ts";
import { branchExists } from "../projects/common.ts";
import {
  allocateSessionWorktrees,
  checkoutRepoWorktree,
  copyIgnoredFiles,
  createRepoWorktree,
  createWorktree,
  defaultBase,
  deleteLocalBranch,
  folderCopyPatterns,
  folderScriptEnv,
  loadProjects,
  PORT_SPAN,
  type PrepareQueue,
  type Project,
  projectFolder,
  type SessionPlace,
  sessionEnv,
  slugify,
  toolPath,
} from "../projects.ts";
import type { ConversationPrSummary, PrInfo, SessionWorkspace, SetupProgress, SetupStepId, SetupStepProgress, SetupStepState } from "../protocol.ts";
import { personLanguage } from "../reply-language.ts";
import { resolveAssistantSender } from "../sender-tag.ts";
import { expandPath, loadSettings } from "../settings.ts";
import type { ConversationRow, Store } from "../store.ts";
import { withSessionFolders } from "./folders.ts";
import { type PlannedSessionWorktree, plannedSteps, setupItems } from "./layout.ts";
import type { SessionRunner } from "./runner.ts";
import { safeRealPath } from "./workspace.ts";

export type { PlannedSessionWorktree } from "./layout.ts";

/** A session's setup when Gooko stopped in the middle of it. */
export const SETUP_CUT_OFF = { en: "Gooko restarted during setup", zh: "Gooko 重启时初始化被打断了" } as const;

export interface SetupTracker {
  /** Keyed by `stepKey`; `order` is how they are shown. */
  steps: Map<string, SetupStepProgress>;
  order: string[];
  queued: boolean;
  warmed: boolean;
  /** Repositories (real paths) whose setup script finished: a retry does not run them again. */
  setupDone: Set<string>;
  controller?: AbortController;
  prepareJobIds?: Set<string>;
  projectId: string;
  slug: string;
  request: CreateSession;
  plannedWorktrees?: readonly PlannedSessionWorktree[];
}

export interface SessionLifecycleContext {
  readonly home: GookoHome;
  readonly store: Store;
  readonly host: ConversationHost;
  readonly prepare: PrepareQueue;
  readonly runner: SessionRunner;
  readonly jobs?: Pick<Jobs, "stopConversation" | "pgids">; // background commands: archiving stops a session's
  readonly leases: LeaseManager;
  readonly computer: ComputerController;
  readonly setupTrackers: Map<string, SetupTracker>;
  readonly prCache: Map<string, ConversationPrSummary>;
  readonly syncingSessions: ReadonlySet<string>;
  readonly archivingSessions: Set<string>;
  readonly stopSignal: AbortSignal;
  readonly isDraining: () => boolean;
  readonly nextSetupAttemptId: () => number;
  readonly trackJob: (job: Promise<void>) => void;
  readonly trashLedger: () => string;
  /** A finished session is being carried on: its task is open again. */
  readonly revived: (row: ConversationRow) => void;
  readonly projectsChanged: () => void;
  readonly scheduleWarmRefill: (projectId: string) => void;
  readonly updatePrCache: (id: string, pr?: PrInfo) => void;
  readonly wakeOwnerIfUnblocked: (ownerConversation: string, excludeId: string) => void;
  readonly noteTo: (
    targetConversationId: string,
    subject: string,
    text: string,
    options?: boolean | { readonly wake?: boolean; readonly urgent?: boolean; readonly priority?: "action" | "info" },
  ) => void;
}

export function buildSetupProgress(
  trackers: ReadonlyMap<string, SetupTracker>,
  row: ConversationRow,
  project?: Project,
  log?: string,
): SetupProgress | undefined {
  const tracker = trackers.get(row.id);
  if (!tracker && row.status === "ready") return undefined;
  const hasWorktreeDir = Boolean(row.cwd && existsSync(row.cwd));
  let steps: SetupStepProgress[];
  if (tracker) {
    steps = tracker.order.map((key) => tracker.steps.get(key)!).filter(Boolean);
  } else {
    const plans = project ? defaultRetryPlannedWorktrees(project, row) : [];
    steps = plannedSteps(setupItems(project, plans)).map(({ step }) => {
      if (row.status !== "failed") return { ...step, state: "done" };
      // After a server restart, if worktree & branch already exist on disk, fetch and worktree succeeded.
      if (hasWorktreeDir && row.branch && (step.id === "fetch" || step.id === "worktree")) {
        return { ...step, state: "done", ...(step.id === "worktree" ? { detail: row.branch } : {}) };
      }
      return { ...step, state: "failed" };
    });
  }
  return {
    steps,
    queued: tracker?.queued || undefined,
    warmed: tracker?.warmed || undefined,
    log,
    canRetry: row.status === "failed" && Boolean(project),
    canSkip: (row.status === "failed" || row.status === "preparing") && hasWorktreeDir,
    canCancel: row.status === "preparing",
  };
}

function defaultRetryPlannedWorktrees(project: Project, row: ConversationRow): PlannedSessionWorktree[] {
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

/** Where a session's scripts find its folders, its own folder and its ports. */
export function sessionPlace(ctx: SessionLifecycleContext, id: string, workspaces?: readonly SessionWorkspace[]): SessionPlace {
  const row = ctx.store.conversation(id);
  return {
    workspaces: workspaces ?? row?.workspaces ?? [],
    sessionDir: row?.sessionDir,
    port: ctx.store.sessionPort(id, PORT_SPAN),
  };
}

export async function handleSetupAction(ctx: SessionLifecycleContext, id: string, action: "retry" | "skip" | "cancel"): Promise<{ ok: true; setup: string }> {
  const row = ctx.store.conversation(id);
  if (row?.kind !== "session" || row.status === "archived") throw clientError(`Session not found: ${id}`, `找不到这个会话：${id}`);
  const project = row.project ? loadProjects(ctx.home).find((p) => p.id === row.project) : undefined;
  const tracker = ctx.setupTrackers.get(id);

  if (action === "cancel") {
    if (row.status !== "preparing") return { ok: true, setup: row.status };
    // Shown on the session in every app: in its person's language.
    const cancelled = pick({ en: "Setup cancelled", zh: "已取消初始化" }, personLanguage(ctx.home, ctx.store, row.userId));
    tracker?.controller?.abort();
    for (const jid of tracker?.prepareJobIds ?? []) ctx.prepare.cancel(jid);
    if (tracker) {
      for (const [key, step] of tracker.steps) {
        if (step.state === "running") {
          tracker.steps.set(key, { ...step, state: "failed", finishedAt: Date.now(), detail: cancelled });
        }
      }
      tracker.queued = false;
    }
    ctx.store.setStatus(id, "failed", cancelled);
    ctx.store.markFirstUnsent(id);
    ctx.host.listChanged();
    return { ok: true, setup: "failed" };
  }

  if (action === "skip") {
    if (row.status !== "preparing" && row.status !== "failed") return { ok: true, setup: row.status };
    if (!row.cwd || !existsSync(row.cwd)) throw clientError("Can’t skip setup until the worktree folder is created", "worktree 目录尚未创建完成，暂时无法跳过");
    if (row.status === "preparing") {
      tracker?.controller?.abort();
      for (const jid of tracker?.prepareJobIds ?? []) ctx.prepare.cancel(jid);
    }
    if (tracker) {
      for (const [key, step] of tracker.steps) {
        if (step.state === "running" || step.state === "pending" || step.state === "failed") {
          tracker.steps.set(key, { ...step, state: "skipped", finishedAt: Date.now() });
        }
      }
      tracker.queued = false;
      // Re-attach any uncreated planned secondary repos as reference folders so they are not lost when skipping.
      if (tracker.plannedWorktrees && tracker.plannedWorktrees.length > 1) {
        const latest = ctx.store.conversation(id) ?? row;
        const createdRepos = new Set(latest.workspaces.filter((w) => w.worktree).map((w) => safeRealPath(w.repo)));
        const nextExtra = [...latest.extraDirs];
        const existingExtra = new Set(nextExtra.map((d) => safeRealPath(d)));
        let changed = false;
        for (const plan of tracker.plannedWorktrees.slice(1)) {
          const real = safeRealPath(plan.repo);
          if (!createdRepos.has(real) && !existingExtra.has(real) && existsSync(plan.repo)) {
            nextExtra.push(plan.repo);
            existingExtra.add(real);
            changed = true;
          }
        }
        if (changed) ctx.store.setExtraDirs(id, nextExtra);
      }
    }
    const resumeFirst = tracker && ctx.store.hasFirstMessage(id);
    if (resumeFirst) {
      ctx.store.clearFirstUnsent(id);
    }
    ctx.store.setStatus(id, "ready");
    ctx.host.listChanged();
    if (resumeFirst) {
      ctx.trackJob(deliverFirstMessage(ctx, id, tracker.request, tracker.request.message ?? ""));
    }
    return { ok: true, setup: "ready" };
  }

  // action === "retry"
  if (row.status !== "failed") throw clientError("Only a session whose setup failed can retry", "只有初始化失败的会话才能重试");
  if (!project) throw clientError("Can’t find the session’s project to retry setup", "找不到关联的项目，无法重试初始化");
  const request: CreateSession = tracker?.request ?? {
    project: project.id,
    title: row.title,
    ...ctx.store.rawFirstPrompt(id),
    worktree: true,
    base: row.base ?? undefined,
    branch: row.branch ?? undefined,
    origin: row.origin,
    userId: row.userId,
    ownerConversation: row.ownerConversation,
    followUp: row.followUp,
    client: ctx.host.lastClient(id),
  };
  const slug = tracker?.slug ?? slugify(row.title);
  const plans = tracker?.plannedWorktrees?.length ? tracker.plannedWorktrees : defaultRetryPlannedWorktrees(project, row);
  const setupDone = new Set(tracker?.setupDone ?? []);
  ctx.store.clearFirstUnsent(id);
  ctx.store.setStatus(id, "preparing");
  ctx.host.listChanged();
  ctx.trackJob(runSessionSetup(ctx, id, project, slug, request, plans, setupDone));
  return { ok: true, setup: "preparing" };
}

export async function runSessionSetup(
  ctx: SessionLifecycleContext,
  id: string,
  project: Project,
  slug: string,
  request: CreateSession,
  plannedWorktrees?: readonly PlannedSessionWorktree[],
  setupDone: Set<string> = new Set(),
): Promise<void> {
  const env = { ...process.env, ...toolEnv(ctx.home) };
  const controller = new AbortController();
  const prepareJobId = `${id}:${ctx.nextSetupAttemptId()}`;
  const prepareJobIds = new Set<string>();
  const plans: readonly PlannedSessionWorktree[] =
    plannedWorktrees && plannedWorktrees.length > 0
      ? plannedWorktrees
      : [{ repo: project.repo, name: basename(project.repo) || project.id, isPrimary: true, base: request.base ?? project.base, branch: request.branch }];
  const firstPlan = plans[0]!;
  const items = setupItems(project, plans);
  const multi = items.length > 1;
  const initial = plannedSteps(items).map(({ key, step }) => ({
    key,
    step: step.id === "setup" && request.skipSetup ? { ...step, state: "skipped" as const } : step,
  }));
  const order = initial.map(({ key }) => key);
  const steps = new Map(initial.map(({ key, step }) => [key, step]));
  const tracker: SetupTracker = {
    steps,
    order,
    queued: false,
    warmed: false,
    setupDone,
    controller,
    prepareJobIds,
    projectId: project.id,
    slug,
    request,
    plannedWorktrees: plans,
  };
  ctx.setupTrackers.set(id, tracker);
  const language = request.client?.language ?? personLanguage(ctx.home, ctx.store, request.userId);

  const isCurrent = () => ctx.setupTrackers.get(id) === tracker && ctx.store.conversation(id)?.status === "preparing";
  const isLive = () => ctx.setupTrackers.get(id) === tracker && ctx.store.conversation(id)?.status !== "archived";

  /** `repo` picks the folder of a `copy` or `setup` step. */
  const mark = (stepId: SetupStepId, state: SetupStepState, detail?: string, repo?: string) => {
    if (ctx.setupTrackers.get(id) !== tracker) return;
    const key = repo ? `${stepId}:${repo}` : stepId;
    const prev = steps.get(key);
    if (!prev) return;
    const now = Date.now();
    steps.set(key, {
      ...prev,
      state,
      startedAt: state === "running" ? (prev.startedAt ?? now) : prev.startedAt,
      finishedAt: state === "done" || state === "failed" || state === "skipped" ? now : undefined,
      detail: detail ?? prev.detail,
    });
    if (state === "running") ctx.host.listChanged();
  };

  try {
    const existing = ctx.store.conversation(id);
    const workspaces: SessionWorkspace[] = [...(existing?.workspaces ?? [])];
    const extraDirs = [...(existing?.extraDirs ?? [])];
    // It works in a folder that is no worktree (the project's own): the ones it added are none of them its working folder.
    const elsewhere = workspaces.some((w) => w.primary && !w.worktree);
    const created = (repo: string) => workspaces.find((w) => w.worktree && safeRealPath(w.repo) === safeRealPath(repo) && existsSync(w.path));
    const missing = plans.filter((plan) => !created(plan.repo));
    // Warm-claimed primary worktrees whose setup does not need to run again.
    const warmReady = new Set<string>();

    if (missing.length > 0) {
      mark("fetch", "running");
      const layout = await allocateSessionWorktrees({
        root: project.worktrees,
        slug,
        branchPrefix: project.branchPrefix,
        // One taken up again has its branches already.
        branchName: plans.some((plan) => plan.revived) ? undefined : (request.branch ?? firstPlan.branch),
        repos: plans.map((plan) => plan.repo),
        reuseDir: existing?.sessionDir ?? undefined,
        reuseBranch: existing?.branch ?? undefined,
      });
      if (isLive()) ctx.store.setSessionDir(id, layout.dir);
      // Create worktrees across distinct repositories in parallel, persisting each immediately on resolve so partial failures never orphan a worktree.
      const pendingPlans = plans.map((plan, index) => ({ plan, index })).filter(({ plan }) => !created(plan.repo));
      const planOrder = new Map(plans.map((plan, idx) => [safeRealPath(plan.repo), idx]));
      await Promise.all(
        pendingPlans.map(async ({ plan, index }) => {
          if (controller.signal.aborted || !isCurrent()) return;
          const isFirst = index === 0 && !elsewhere;
          const folder = projectFolder(project, plan.repo);
          const branch = plan.branch && (!isFirst || plan.revived) ? plan.branch : layout.branch;
          const target = { path: layout.paths[index]!, branch };
          const onStage = (stage: "fetch" | "worktree", detail?: string) => {
            const label = multi ? `${plan.name}: ${detail ?? ""}` : detail;
            if (stage === "fetch") mark("fetch", "running", label);
            else {
              mark("fetch", "done");
              mark("worktree", "running", label);
            }
          };
          let base: string | undefined;
          if (plan.revived === "checkout") {
            await checkoutRepoWorktree({ repo: plan.repo, ...target, signal: controller.signal, onStage }, env);
            base = plan.base ?? (plan.isPrimary ? project.base : undefined);
          } else if (plan.isPrimary) {
            const made = await createWorktree(project, target, env, {
              baseOverride: plan.base,
              signal: controller.signal,
              useWarmPool: !request.skipSetup,
              onStage,
            });
            base = plan.base ?? project.base;
            if (made.warmed) {
              tracker.warmed = true;
              // A session with other worktrees runs the Primary setup again: it may use what theirs produce.
              if (made.needsSetup === false && !multi) warmReady.add(safeRealPath(plan.repo));
              ctx.projectsChanged();
              ctx.scheduleWarmRefill(project.id);
            }
          } else {
            const made = await createRepoWorktree({ repo: plan.repo, ...target, base: plan.base, signal: controller.signal, onStage }, env);
            base = made.base;
          }
          const ws: SessionWorkspace = {
            repo: plan.repo,
            name: plan.name,
            ...(folder ? { folder: folder.key } : {}),
            path: target.path,
            git: true,
            worktree: true,
            branch: target.branch,
            ...(base ? { base } : {}),
            ...(isFirst ? { primary: true } : {}),
          };
          // One that is gone from the disk (a session taken up again) gives its place to this one.
          const before = workspaces.findIndex((w) => w.worktree && safeRealPath(w.repo) === safeRealPath(plan.repo));
          const old = before >= 0 ? workspaces.splice(before, 1)[0]?.path : undefined;
          workspaces.push(ws);
          workspaces.sort((a, b) => (planOrder.get(safeRealPath(a.repo)) ?? 999) - (planOrder.get(safeRealPath(b.repo)) ?? 999));
          if (!isFirst) {
            const at = extraDirs.findIndex((d) => safeRealPath(d) === safeRealPath(plan.repo) || d === old);
            if (at >= 0) extraDirs[at] = target.path;
            else if (!extraDirs.includes(target.path)) extraDirs.push(target.path);
          }
          if (isLive()) {
            if (isFirst) ctx.store.setWorktree(id, target.path, target.branch);
            ctx.store.setWorkspaces(id, workspaces);
            ctx.store.setExtraDirs(id, extraDirs);
            ctx.host.listChanged();
          }
        }),
      );
      if (controller.signal.aborted || !isCurrent()) return;
    }
    mark("fetch", "done");
    mark("worktree", "done", multi ? `${plans.length} worktrees` : (ctx.store.conversation(id)?.branch ?? undefined));

    if (controller.signal.aborted || !isCurrent()) return;

    const log = join(conversationSessionDir(ctx.home, id), "prepare.log");
    // 1. Copy git-ignored files across all worktrees in parallel.
    await Promise.all(
      items.map(async (item) => {
        const ws = created(item.plan.repo);
        if (!ws || !item.folder || !item.patterns.length) return;
        const real = safeRealPath(item.plan.repo);
        const repoKey = item.plan.repo;
        if (warmReady.has(real) || setupDone.has(real)) {
          mark("copy", "skipped", warmReady.has(real) ? "warm pool" : undefined, repoKey);
          return;
        }
        mark("copy", "running", `${item.patterns.length} patterns`, repoKey);
        await copyIgnoredFiles(item.folder.path, ws.path, item.patterns, log, controller.signal);
        mark("copy", "done", undefined, repoKey);
      }),
    );
    if (controller.signal.aborted || !isCurrent()) return;

    // 2. Run secondary setup scripts in parallel, then Primary last (Primary setup may consume secondary outputs).
    const runItemSetup = async (item: (typeof items)[number]) => {
      const ws = created(item.plan.repo);
      if (!ws || !item.folder || !item.script || request.skipSetup) return;
      const real = safeRealPath(item.plan.repo);
      const repoKey = item.plan.repo;
      if (warmReady.has(real) || setupDone.has(real)) {
        mark("setup", "skipped", warmReady.has(real) ? "warm pool" : "skipped", repoKey);
        setupDone.add(real);
        return;
      }
      const pathEnv = await toolPath(ws.path);
      if (controller.signal.aborted || !isCurrent()) return;
      const scriptEnv = folderScriptEnv(project, item.folder, ws.path, sessionPlace(ctx, id, workspaces), { ...env, PATH: pathEnv });
      const itemJobId = `${prepareJobId}:${repoKey}`;
      prepareJobIds.add(itemJobId);
      try {
        await ctx.prepare.run({ script: item.script, cwd: ws.path, repo: item.plan.repo, env: scriptEnv }, log, {
          jobId: itemJobId,
          onQueued: () => {
            if (!isCurrent()) return;
            tracker.queued = true;
            mark("setup", "running", pick({ en: "Waiting for other work in this repository", zh: "排队等待同仓库任务" }, language), repoKey);
          },
          onStarted: () => {
            if (!isCurrent()) return;
            tracker.queued = false;
            mark("setup", "running", basename(item.script!), repoKey);
          },
        });
      } finally {
        prepareJobIds.delete(itemJobId);
      }
      setupDone.add(real);
      mark("setup", "done", undefined, repoKey);
    };
    const secondaries = items.filter((item) => !item.plan.isPrimary);
    const primaries = items.filter((item) => item.plan.isPrimary);
    if (secondaries.length > 0) await Promise.all(secondaries.map(runItemSetup));
    if (controller.signal.aborted || !isCurrent()) return;
    for (const item of primaries) {
      await runItemSetup(item);
      if (controller.signal.aborted || !isCurrent()) return;
    }

    if (!isCurrent()) return;
    ctx.store.setStatus(id, "ready");
    ctx.host.listChanged();
  } catch (error) {
    // Abort any sibling parallel worktree/copy/setup work immediately on failure.
    controller.abort();
    for (const jid of prepareJobIds) ctx.prepare.cancel(jid);
    // Never resurrect an archived session or clobber a newer retry attempt / skipped ready session.
    if (!isCurrent()) return;
    const shuttingDown = ctx.stopSignal.aborted;
    // Shown on the session in every app (in its person's language); the note to the owner conversation is in English.
    const message = clip(shuttingDown ? pick(SETUP_CUT_OFF, language) : errorText(error, language), 600);
    const englishMessage = clip(shuttingDown ? SETUP_CUT_OFF.en : errorText(error, "en"), 600);
    let marked = false;
    for (const [key, step] of steps) {
      if (step.state === "running") {
        steps.set(key, { ...step, state: "failed", finishedAt: Date.now(), detail: message });
        marked = true;
      }
    }
    // Failed before any step started (e.g. the branch name is taken): show it on the first step.
    if (!marked) {
      const first = order.find((key) => steps.get(key)?.state === "pending");
      if (first) steps.set(first, { ...steps.get(first)!, state: "failed", finishedAt: Date.now(), detail: message });
    }
    tracker.queued = false;
    ctx.store.setStatus(id, "failed", message);
    ctx.store.markFirstUnsent(id);
    ctx.host.listChanged();
    const conv = ctx.store.conversation(id);
    const ownerId = conv?.ownerConversation ?? request.ownerConversation ?? mainOf(request.userId);
    const followUp = Boolean(conv?.followUp);
    if (followUp) ctx.store.setFollowUp(id, false);
    const wake = !shuttingDown && shouldWakeMainForSession({ followUp, urgent: true, hasOtherActiveFollowUp: false });
    if (conv && !reportsToOwner({ origin: conv.origin, followUp })) return;
    ctx.noteTo(ownerId, id, `Session "${request.title}" (${id}) failed to set up: ${englishMessage}`, {
      wake,
      urgent: true,
      priority: followUp ? "action" : "info",
    });
    return;
  }
  if ((request.message || request.files?.length) && ctx.store.conversation(id)?.status === "ready") {
    await deliverFirstMessage(ctx, id, request, request.message ?? "");
  }
}

/**
 * Sends the first message. Over the person's running-session cap the host keeps it waiting its turn; while Gooko's
 * process cap is reached it is tried again here (up to 2 h).
 */
export async function deliverFirstMessage(ctx: SessionLifecycleContext, id: string, request: CreateSession, message: string): Promise<void> {
  const signal = ctx.stopSignal;
  const ownerConv = request.ownerConversation ?? mainOf(request.userId);
  const firstActor = request.origin === "gooko" ? ({ kind: "system", ownerConversation: ownerConv } as const) : ({ kind: "owner" } as const);
  const peer = request.origin === "gooko" ? resolveAssistantSender(ctx.home, ctx.store, ownerConv) : undefined;
  const firstMeta = peer && {
    origin: `assistant:${ownerConv}` as const,
    intent: "peer" as const,
    sender: peer,
    details: { kind: "peer" as const, assistantId: peer.id, conversationId: peer.conversationId, name: peer.name },
  };
  let error = "";
  for (let attempt = 0; attempt < 480; attempt += 1) {
    if (signal.aborted) return;
    if (!ctx.store.hasFirstMessage(id) || ctx.store.conversation(id)?.status !== "ready") return;
    const fileIds = request.files?.length ? request.files.map((f) => ({ id: f.id, name: f.name })) : undefined;
    const cmd = { type: "prompt" as const, message, ...(fileIds ? { fileIds } : {}) };
    const ack = await ctx.host.command(`first-${id}-${attempt}`, id, cmd, request.client, firstActor, false, firstMeta);
    if (ack.t !== "ack" || ack.status !== "failed") return;
    error = ack.error ?? "";
    // Capacity is temporary; anything else is not.
    if (!ack.busy) break;
    await new Promise<void>((resolve) => {
      if (signal.aborted) return resolve();
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, 15_000);
      timer.unref();
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }
  if (signal.aborted) return;
  ctx.store.markFirstUnsent(id);
  ctx.host.listChanged();
  const conv = ctx.store.conversation(id);
  const ownerId = conv?.ownerConversation ?? request.ownerConversation ?? mainOf(request.userId);
  const followUp = Boolean(conv?.followUp);
  if (followUp) ctx.store.setFollowUp(id, false);
  const wake = shouldWakeMainForSession({ followUp, urgent: true, hasOtherActiveFollowUp: false });
  if (conv && !reportsToOwner({ origin: conv.origin, followUp })) return;
  ctx.noteTo(
    ownerId,
    id,
    `Session "${request.title}" (${id}): its first message was not sent (${error || "waited too long"}); send it again:\n${clip(message, 1500)}`,
    {
      wake,
      urgent: true,
      priority: followUp ? "action" : "info",
    },
  );
}

export function sessionWorktreeList(row: ConversationRow, project?: Project): SessionWorkspace[] {
  const tracked = row.workspaces.filter((w) => w.worktree && Boolean(w.branch) && Boolean(w.path));
  if (tracked.length > 0) return tracked;
  if (project && row.branch && row.cwd) {
    return [
      {
        repo: project.repo,
        name: basename(project.repo) || project.id,
        path: row.cwd,
        git: true,
        worktree: true,
        branch: row.branch,
        base: row.base ?? project.base,
        primary: true,
      },
    ];
  }
  return [];
}

export interface AddSessionWorktreeOptions {
  readonly repo: string;
  readonly base?: string;
  readonly branch?: string;
  /** Run the folder's setup script in the background (the app); otherwise it is returned for the agent to run. */
  readonly runSetup?: boolean;
}

export interface AddedSessionWorktree {
  readonly workspace: SessionWorkspace;
  readonly workspaces: readonly SessionWorkspace[];
  readonly extraDirs: readonly string[];
  /** The folder's setup, as a shell command to run (when it has one and it was not started here). */
  readonly setupCommand?: string;
  /** Whether the setup script was started in the background. */
  readonly setupStarted?: boolean;
  /** Copying the folder's ignored files into it failed (the worktree is there regardless). */
  readonly copyError?: string;
}

const shellQuote = (arg: string) => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`);

/** Lazily creates an isolated worktree for an additional Git source folder inside an already-running session. */
export async function addSessionWorktree(ctx: SessionLifecycleContext, id: string, options: AddSessionWorktreeOptions): Promise<AddedSessionWorktree> {
  return withSessionFolders(id, () => addSessionWorktreeUnlocked(ctx, id, options));
}

async function addSessionWorktreeUnlocked(ctx: SessionLifecycleContext, id: string, options: AddSessionWorktreeOptions): Promise<AddedSessionWorktree> {
  if (ctx.isDraining()) throw clientError("Gooko is restarting. Try again in a moment.", "Gooko 正在重启，请稍后再试");
  const row = ctx.store.conversation(id);
  if (row?.kind !== "session" || row.status === "archived") throw clientError(`Session not found: ${id}`, `找不到这个会话：${id}`);
  if (row.status !== "ready") throw clientError("This session isn’t ready yet, so a worktree can’t be added", "会话尚未就绪，暂时无法新建 worktree");
  if (ctx.archivingSessions.has(id)) throw clientError("This session is being archived, so a worktree can’t be added", "会话正在归档中，无法新建 worktree");

  const rawRepo = expandPath(options.repo.trim());
  if (!rawRepo || !existsSync(rawRepo)) throw clientError(`Folder does not exist: ${options.repo}`, `目录不存在：${options.repo}`);
  const repoReal = safeRealPath(rawRepo);
  if (!existsSync(join(repoReal, ".git"))) throw clientError(`Not a Git repository: ${options.repo}`, `目录不是 Git 仓库：${options.repo}`);
  if (row.cwd && safeRealPath(row.cwd) === repoReal) {
    throw clientError(
      "A running local session cannot switch its working folder to a worktree; start a new session with a worktree",
      "不能在运行中的本地会话里把主工作目录换成 worktree，请新建带 worktree 的会话",
    );
  }

  const project = row.project ? loadProjects(ctx.home).find((p) => p.id === row.project) : undefined;
  const folder = projectFolder(project, repoReal);
  const inExtra = row.extraDirs.some((d) => safeRealPath(d) === repoReal);
  if (!folder && !inExtra) {
    throw clientError(
      "Worktrees can only be added for the project’s source folders or attached Git repositories",
      "只能为当前项目源文件夹或已附加的 Git 仓库新建 worktree",
    );
  }

  const buildBaseWorkspaces = (conv: ConversationRow): SessionWorkspace[] =>
    conv.workspaces.length > 0
      ? [...conv.workspaces]
      : conv.cwd
        ? [
            {
              repo: project?.repo ?? conv.cwd,
              name: basename(project?.repo ?? conv.cwd) || conv.id,
              path: conv.cwd,
              git: Boolean(project?.git || existsSync(join(conv.cwd, ".git"))),
              worktree: Boolean(conv.branch),
              ...(conv.branch ? { branch: conv.branch } : {}),
              ...((conv.base ?? project?.base) ? { base: conv.base ?? project?.base } : {}),
              primary: true,
            },
          ]
        : [];

  const existingWorkspaces = buildBaseWorkspaces(row);
  if (existingWorkspaces.some((w) => w.worktree && (safeRealPath(w.repo) === repoReal || safeRealPath(w.path) === repoReal))) {
    throw clientError(
      `This repository already has its own worktree in this session: ${basename(repoReal)}`,
      `这个仓库在当前会话里已经有独立 worktree：${basename(repoReal)}`,
    );
  }

  const env = { ...process.env, ...toolEnv(ctx.home) };
  const settings = loadSettings(ctx.home);
  const effectiveBase = options.base?.trim() || folder?.base || (await defaultBase(repoReal, env)) || "HEAD";
  const repoName = basename(repoReal) || repoReal;
  // Next to the session's other worktrees, on its branch name; sessions made before that layout get a folder of its own.
  const sessionDir = row.sessionDir && existsSync(row.sessionDir) ? row.sessionDir : undefined;
  let sharedBranch = options.branch ? undefined : (row.branch ?? undefined);
  if (sessionDir && sharedBranch) {
    const stem = sharedBranch;
    for (let n = 2; await branchExists(repoReal, sharedBranch); n += 1) sharedBranch = `${stem}-${n}`;
  }
  const layout = await allocateSessionWorktrees({
    root: project?.worktrees ?? join(settings.worktreeRoot, "ad-hoc", row.userId),
    slug: `${slugify(row.title)}-${slugify(repoName)}`,
    branchPrefix: project?.branchPrefix ?? settings.branchPrefix,
    branchName: options.branch,
    repos: [repoReal],
    ...(sessionDir ? { reuseDir: sessionDir, reuseBranch: sharedBranch } : {}),
  });

  const created = await createRepoWorktree({ repo: repoReal, path: layout.paths[0]!, branch: layout.branch, base: effectiveBase }, env);

  const cleanupCreated = async () => {
    try {
      if (existsSync(created.path)) await rm(created.path, { recursive: true, force: true });
    } catch {}
    await promisify(execFile)("git", ["-C", repoReal, "worktree", "prune"], { timeout: 30_000, env }).catch(() => undefined);
    await deleteLocalBranch(repoReal, created.branch, true).catch(() => undefined);
    if (!sessionDir) removeEmptyDir(layout.dir);
  };

  // Guard against the session archiving or diverging while git worktree add was running.
  const latest = ctx.store.conversation(id);
  if (latest?.status !== "ready") {
    await cleanupCreated();
    throw clientError("The session changed; the new worktree could not be attached", "会话状态已变更，无法附加新建的 worktree");
  }
  const latestWorkspaces = buildBaseWorkspaces(latest);
  if (latestWorkspaces.some((w) => w.worktree && (safeRealPath(w.repo) === repoReal || safeRealPath(w.path) === repoReal))) {
    await cleanupCreated();
    throw clientError(
      `This repository already has its own worktree in this session: ${basename(repoReal)}`,
      `这个仓库在当前会话里已经有独立 worktree：${basename(repoReal)}`,
    );
  }

  const workspace: SessionWorkspace = {
    repo: repoReal,
    name: repoName,
    ...(folder ? { folder: folder.key } : {}),
    path: created.path,
    git: true,
    worktree: true,
    branch: created.branch,
    base: created.base,
  };
  const nextWorkspaces = [...latestWorkspaces.filter((w) => safeRealPath(w.repo) !== repoReal), workspace];
  const nextExtraDirs = [...latest.extraDirs];
  const idx = nextExtraDirs.findIndex((d) => safeRealPath(d) === repoReal);
  if (idx >= 0) nextExtraDirs[idx] = created.path;
  else if (!nextExtraDirs.includes(created.path)) nextExtraDirs.push(created.path);

  ctx.store.setWorkspaces(id, nextWorkspaces);
  ctx.store.setExtraDirs(id, nextExtraDirs);
  ctx.host.listChanged();
  if (!ctx.host.isRunning(id)) {
    void ctx.host.recycle(id).catch(() => undefined);
  }

  const log = join(conversationSessionDir(ctx.home, id), "prepare.log");
  const patterns = folder ? folderCopyPatterns(folder) : [];
  let copyError: string | undefined;
  if (folder && patterns.length) {
    await copyIgnoredFiles(folder.path, created.path, patterns, log).catch((error: unknown) => {
      copyError = clip(error instanceof Error ? error.message : String(error), 400);
    });
  }
  const added = { workspace, workspaces: nextWorkspaces, extraDirs: nextExtraDirs, ...(copyError ? { copyError } : {}) };
  const script = folder?.setupFile && existsSync(folder.setupFile) ? folder.setupFile : undefined;
  if (!script || !folder || !project) return added;
  if (options.runSetup) {
    const job = (async () => {
      const scriptEnv = folderScriptEnv(project, folder, created.path, sessionPlace(ctx, id, nextWorkspaces), { ...env, PATH: await toolPath(created.path) });
      await ctx.prepare.run({ script, cwd: created.path, repo: repoReal, env: scriptEnv }, log);
    })().catch((error: unknown) => {
      if (ctx.stopSignal.aborted) return;
      const message = clip(error instanceof Error ? error.message : String(error), 400);
      if (!reportsToOwner(row)) return;
      ctx.noteTo(row.ownerConversation, id, `Session "${row.title}": the setup script of its new ${repoName} worktree failed: ${message}`, {
        wake: false,
        priority: "info",
      });
    });
    ctx.trackJob(job);
    return { ...added, setupStarted: true };
  }
  // The agent's Pi was started before this worktree existed: the command carries the variables as they are now.
  const place = sessionEnv(project, sessionPlace(ctx, id, nextWorkspaces));
  const vars = Object.entries({ ...place, GOOKO_MAIN_CHECKOUT: folder.path, GOOKO_WORKTREE: created.path })
    .map(([key, value]) => `${key}=${shellQuote(value)}`)
    .join(" ");
  return { ...added, setupCommand: `cd ${shellQuote(created.path)} && env ${vars} bash ${shellQuote(script)}` };
}

/** Removes `dir` when it is an empty folder (a session folder whose worktrees are gone). */
export function removeEmptyDir(dir: string | null | undefined): void {
  if (!dir) return;
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  } catch {}
}
