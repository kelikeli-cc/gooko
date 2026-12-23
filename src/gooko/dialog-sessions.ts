// Session-domain bridge dialog handlers (`create_session`, `list_sessions`, `session_digest`, `send_to_session`,
// `stop_session`, `archive_session`, `add_own_worktree`, and a session following its own PR: `follow_pr`, `unfollow_pr`).
import { randomBytes } from "node:crypto";
import { assertOwnExtraDirs } from "../access.ts";
import { clientError } from "../client-errors.ts";
import { toolEnv } from "../home.ts";
import { MAX_BOT_ROUNDS } from "../projects/pr-watch.ts";
import { gitFacts, loadProjects } from "../projects.ts";
import { resolveAssistantSender } from "../sender-tag.ts";
import { briefWithPersonWords, holdForOwner, holdStopForOwner, personSaidThisTurn, worktreeReply, yourPersonSaid } from "../sessions/news.ts";
import { MAX_WAKES_PER_DAY, MIN_GAP_MS } from "../sessions/pr-follow.ts";
import type { ConversationRow } from "../store.ts";
import { taskCardForBrief } from "../tasks/dialog.ts";
import { DONE_BY_SERVER } from "../tasks/state.ts";
import { carriesOnInProject } from "../tasks/tasks.ts";
import type { DialogTools, GookoDialogContext } from "./dialog.ts";
import { clip, formatActorLabel, lastAssistantFromEntries, parseFolderWorktrees } from "./helpers.ts";

/** The first sentence of a brief, as a task's first summary. */
const firstSentence = (text: string) => clip(text.split(/(?<=[.!?。！？])\s|\n/)[0] ?? text, 200);

const SESSION_METHODS = new Set([
  "add_own_worktree",
  "follow_pr",
  "unfollow_pr",
  "create_session",
  "list_sessions",
  "session_digest",
  "send_to_session",
  "stop_session",
  "archive_session",
]);

export function isSessionDialogMethod(method: string): boolean {
  return SESSION_METHODS.has(method);
}

/** What `follow_pr` tells the model once following is on: what wakes it, the limits, and how it ends. */
export const FOLLOWING_NOTE =
  "When a round of feedback is ready (a failing check, a merge conflict, a review or comment from the repository's people, review threads), Gooko wakes this session with it, to handle as the pr-feedback skill says. " +
  `Feedback already on the PR now is not handed over: handle it now if your person wants it handled. At most ${MAX_WAKES_PER_DAY} wake-ups a day, ${MIN_GAP_MS / 60_000} minutes apart; bots' threads alone at most ${MAX_BOT_ROUNDS} rounds per PR. ` +
  "Following ends when the PR is merged or closed, with unfollow_pr, or with the switch in the session's details. Tell your person in one sentence that you are following it.";

async function handlePrFollowDialog(ctx: GookoDialogContext, row: ConversationRow, method: string, input: Record<string, unknown>): Promise<unknown> {
  const follower = ctx.prFollow;
  if (!follower) throw new Error("PR follow-up is not available on this server");
  /** The PR named: one of the session's several; without it, the session's. */
  const pr = typeof input.pr === "string" && input.pr.trim() ? input.pr.trim() : undefined;
  if (method === "unfollow_pr") {
    if (input.pr !== undefined && !pr)
      return { following: follower.enabled(row.id), note: "No PR address given: nothing changed. Leave pr out to stop following every PR of this session." };
    const was = follower.follows(row.id, pr);
    follower.setEnabled(row.id, false, pr);
    // Named, it alone stops: the session's other PRs followed stay followed.
    if (was && follower.enabled(row.id))
      return {
        following: true,
        note: `Stopped following ${pr}: Gooko no longer wakes this session for its feedback. The session's other followed PRs stay followed.`,
      };
    if (!was && pr && follower.enabled(row.id))
      return { following: true, note: `${pr} was not being followed. The session's other followed PRs stay followed.` };
    return {
      following: false,
      note: was
        ? "Stopped following this session's PR: Gooko no longer wakes it for PR feedback."
        : "This session's PR was not being followed, and Gooko will not start following it by itself.",
    };
  }
  const result = await follower.follow(row.id, pr);
  if (result.following) return { following: true, prs: result.prs, note: FOLLOWING_NOTE };
  if (result.reason === "not_ready") return { following: false, note: "This session is not ready: nothing is followed." };
  const closed = result.closed ? ` (PR #${result.closed.number} is ${result.closed.state.toLowerCase()})` : "";
  if (pr)
    return {
      following: false,
      note: `${pr} is not an open pull request of a branch checked out in this session's repositories (its folders and their other worktrees)${closed}: nothing is followed. Check the address, and check out its branch if it is not; then call follow_pr again.`,
    };
  return {
    following: false,
    note: `This session's branch has no open pull request${closed}: nothing is followed. Tell your person; open the PR first if they want it followed.`,
  };
}

export async function handleSessionDialog(
  ctx: GookoDialogContext,
  row: ConversationRow,
  method: string,
  input: Record<string, unknown>,
  tools: DialogTools,
): Promise<unknown> {
  const { text, ownMain, handedWords } = tools;
  /** One of the person's sessions; an archived one only to read about it. */
  const session = (key = "session", archived = false) => {
    const id = text(key)!;
    const found = ctx.store.conversation(id);
    if (found?.kind !== "session" || (found.status === "archived" && !archived) || found.userId !== row.userId)
      throw clientError(`No such session: ${id}`, `没有这个会话：${id}`);
    return found;
  };

  if (method === "follow_pr" || method === "unfollow_pr") return await handlePrFollowDialog(ctx, row, method, input);
  switch (method) {
    case "add_own_worktree": {
      const repo = typeof input.repo === "string" ? input.repo.trim() : "";
      if (!repo) throw new Error("repo is required");
      const optional = (key: string) => (typeof input[key] === "string" && (input[key] as string).trim() ? (input[key] as string).trim() : undefined);
      const result = await ctx.addSessionWorktree(row.id, { repo, base: optional("base"), branch: optional("branch") });
      return worktreeReply(result);
    }
    case "create_session": {
      const project = text("project", false);
      // The same check as the apps' (src/access.ts authorize): another person's project or worktree is not there.
      const extraDirs = Array.isArray(input.extra_dirs) ? input.extra_dirs.filter((d): d is string => typeof d === "string") : undefined;
      assertOwnExtraDirs(ctx.store, ctx.home.root, row.userId, extraDirs);
      const folderWorktrees = parseFolderWorktrees(input.folder_worktrees);
      const words = handedWords(undefined);
      // The session's task: a new one, an open one it carries on, or none.
      const taskArg = text("task", false);
      const carried = taskArg && taskArg !== "new" && taskArg !== "none" ? ctx.tasks.get(taskArg) : undefined;
      if (taskArg === "none" && input.follow_up_on_complete !== true)
        throw new Error('task "none" is for a session whose result comes back to you alone: set follow_up_on_complete, or let it have a task');
      // Checked before the session exists: one of this person's open tasks, an assistant's to do, on a list this
      // conversation reaches (its own; their Gooko reaches every assistant's).
      const reaches = carried && carried.userId === row.userId && (carried.list === row.id || row.id === ownMain);
      if (taskArg && taskArg !== "new" && taskArg !== "none" && (!carried || !reaches || carried.doneAt || carried.archivedAt || carried.owner === "person"))
        throw clientError(`No such open task of yours: ${taskArg}`, `没有这个未完成的任务：${taskArg}`);
      if (!taskArg && project) {
        // The fallback for a call that did not look first (list_tasks with the project): the open ones, to choose from.
        const open = ctx.tasks
          .list(row.userId, { list: row.id })
          .filter((task) => carriesOnInProject(task, project, (id) => ctx.store.conversation(id)?.project ?? undefined));
        if (open.length > 0)
          throw new Error(
            `Your list already has open tasks in this project: ${open.map((task) => `${task.id} "${task.title}" (${task.status.attention}: ${task.status.reason})`).join("; ")}. Pass task "<id>" when this session carries one of them on, or task "new" when it is a separate goal. Next time, look first with list_tasks and this project.`,
          );
      }
      const brief = carried ? `${taskCardForBrief(carried)}\n\n${text("message")!}` : text("message")!;
      const id = ctx.createSession({
        project,
        title: text("title")!,
        message: briefWithPersonWords(brief, words.said),
        ...(words.files.length ? { files: words.files } : {}),
        worktree: typeof input.worktree === "boolean" ? input.worktree : undefined,
        base: text("base", false),
        branch: text("branch", false),
        folderWorktrees: folderWorktrees?.length ? folderWorktrees : undefined,
        skipSetup: typeof input.skip_setup === "boolean" ? input.skip_setup : undefined,
        extraDirs,
        origin: "gooko",
        userId: row.userId,
        ownerConversation: row.id,
        followUp: input.follow_up_on_complete === true,
        client: ctx.host.lastClient(row.id),
      });
      const createdRow = ctx.store.conversation(id)!;
      const task =
        taskArg === "none"
          ? undefined
          : carried
            ? ctx.tasks.attachSession(carried.id, id, project)
            : ctx.tasks.create({
                userId: row.userId,
                list: row.id,
                title: text("title")!,
                summary: firstSentence(text("message")!),
                sessionId: id,
                ...(project ? { projectId: project } : {}),
                sourceKind: "conversation",
              });
      return {
        session: id,
        ...(task ? { task: task.id } : {}),
        note:
          createdRow.status === "preparing"
            ? "Created. Its worktree and setup run in the background (minutes for a large repository); the message is sent once it is ready."
            : "Created; the message is being sent.",
      };
    }
    case "list_sessions":
      return {
        sessions: ctx.sessionList().filter((s) => ctx.store.conversation(s.id)?.userId === row.userId),
        running_cap: ctx.maxRunningSessions,
      };
    case "session_digest": {
      const found = session("session", true);
      const project = found.project ? loadProjects(ctx.home).find((p) => p.id === found.project) : undefined;
      const recent = ctx.store.entries(found.id, 30);
      const last = lastAssistantFromEntries(recent);
      const pendingQuestions = ctx.host.isRunning(found.id) ? [] : ctx.store.attention.questionSummaries(found.id);
      const pendingSecret = found.status === "archived" ? undefined : ctx.store.attention.firstOpenSecret(found.id);
      const worktreeList = found.workspaces.filter((w) => w.worktree);
      const workspaceFacts =
        found.status === "ready" && (worktreeList.length > 1 || worktreeList.some((w) => w.path !== found.cwd))
          ? await Promise.all(
              worktreeList.map(async (w) => ({
                name: w.name,
                repo: w.repo,
                path: w.path,
                branch: w.branch,
                base: w.base,
                git: await gitFacts(w.path, w.base, {
                  pr: Boolean(w.branch),
                  env: { ...process.env, ...toolEnv(ctx.home) },
                }).then((facts) => ({ ...facts, files: facts.files?.slice(0, 30) })),
              })),
            )
          : undefined;
      const primaryGit =
        found.status !== "ready"
          ? undefined
          : (workspaceFacts?.find((w) => w.path === found.cwd)?.git ??
            (await gitFacts(found.cwd, found.branch ? (found.base ?? project?.base) : undefined, {
              pr: Boolean(found.branch),
              env: { ...process.env, ...toolEnv(ctx.home) },
            }).then((facts) => ({ ...facts, files: facts.files?.slice(0, 30) }))));
      return {
        id: found.id,
        title: found.title,
        project: found.project,
        cwd: found.cwd,
        ...(found.workspaces.length ? { workspaces: found.workspaces } : {}),
        setup: found.status,
        setup_error: found.error ?? undefined,
        running: ctx.host.isRunning(found.id),
        active_follow_up: found.followUp,
        ...(ctx.host.lastTurnActor(found.id) ? { last_turn_actor: formatActorLabel(ctx.host.lastTurnActor(found.id)) } : {}),
        ...yourPersonSaid(ctx.store, row, found.id),
        git: primaryGit,
        ...(workspaceFacts ? { workspace_git: workspaceFacts } : {}),
        ...(found.status === "archived"
          ? {
              archived:
                "Finished: its folder was put away; what it said is still here. When your person wants more of it, send_to_session carries it on with its folder set up again.",
            }
          : {}),
        last_reply: last ? clip(last.text, 3000) : undefined,
        last_error: last?.error,
        // An archived one waits for no answer.
        ...(pendingQuestions.length > 0 && found.status !== "archived" ? { pending_questions: pendingQuestions } : {}),
        ...(pendingSecret ? { pending_secret: { name: pendingSecret.name, ...(pendingSecret.label ? { label: pendingSecret.label } : {}) } } : {}),
      };
    }
    case "send_to_session": {
      const found = session("session", true);
      if (input.only_if_running === true && !ctx.host.isRunning(found.id)) {
        return { sent: false, reason: "not_running", note: "Session is not currently running a turn; nothing was sent." };
      }
      const finished = ctx.tasks.finishedOf(found.id);
      const asked = personSaidThisTurn(ctx.store, row.id) !== undefined;
      // Finished is finished: it is taken up again on its person's word, not by an assistant that was woken or runs on a schedule.
      if ((found.status === "archived" || (finished && finished.doneBy !== DONE_BY_SERVER)) && !asked)
        return {
          sent: false,
          reason: "finished",
          note: "This task is finished, and your person did not write to you this turn. Tell them what you found, or suggest_task it; carry it on once they ask for that.",
        };
      const words = handedWords(0);
      const message = briefWithPersonWords(text("message")!, words.said);
      const ownerHeld = holdForOwner(ctx.store, (id) => ctx.host.isRunning(id), found.id, row.id);
      const pendingHeld = ctx.store.attention.checkPeerHold(found.id, row.id, ctx.host.isRunning(found.id));
      if (ownerHeld || pendingHeld) return ownerHeld && pendingHeld ? { ...pendingHeld, ...ownerHeld } : (ownerHeld ?? pendingHeld);
      const prevFollowUp = found.followUp;
      const prevOwner = found.ownerConversation;
      // Since followUp is a single-delegation lease that auto-disarms on settle, default to true when an assistant assigns new work.
      const setFollow = typeof input.follow_up_on_complete === "boolean" ? input.follow_up_on_complete : true;
      ctx.store.setFollowUp(found.id, setFollow);
      if (setFollow) ctx.store.setOwnerConversation(found.id, row.id);
      const sender = resolveAssistantSender(ctx.home, ctx.store, row.id);
      const undo = () => {
        ctx.store.setFollowUp(found.id, prevFollowUp);
        ctx.store.setOwnerConversation(found.id, prevOwner);
      };
      const onlyIfRunning = input.only_if_running === true;
      const ack = await ctx.host.command(
        `gooko-${randomBytes(6).toString("hex")}`,
        found.id,
        {
          type: input.mode === "steer" ? "steer" : "prompt",
          message,
          ...(words.files.length ? { fileIds: words.files.map((f) => ({ id: f.id, name: f.name })) } : {}),
        },
        ctx.host.lastClient(row.id),
        { kind: "assistant", conversationId: row.id },
        // Waiting for a session slot or a compaction does not hold up the assistant's turn: it is sent when it can be
        // (dropped later, by a Stop or archiving, it no longer reports back here). `only_if_running` waits for the check.
        onlyIfRunning ? false : undo,
        {
          origin: `assistant:${row.id}`,
          intent: "peer",
          sender,
          details: { kind: "peer", assistantId: sender.id, conversationId: sender.conversationId, name: sender.name },
          ...(onlyIfRunning ? { onlyIfRunning: true } : {}),
          ...(asked ? {} : { onlyIfOpen: true }),
        },
      );
      if (ack.t === "ack" && ack.status !== "failed") {
        if (finished) ctx.tasks.revived(found);
        const again = found.status === "archived" ? { note: "It was finished; its folder is being set up again and the message goes once that is ready." } : {};
        return { sent: true, disposition: ack.disposition ?? "queued", ...again };
      }
      undo();
      if (onlyIfRunning && ack.t === "ack" && ack.error === "not_running") {
        return { sent: false, reason: "not_running", note: "Session is not currently running a turn; nothing was sent." };
      }
      return { sent: false, error: ack.t === "ack" ? ack.error : "unexpected" };
    }
    case "stop_session": {
      const found = session();
      if (found.status === "preparing") {
        return { stopped: false, preparing: true, error: "Session is still setting up; wait for setup to finish or cancel setup in the app." };
      }
      const busy = ctx.host.isBusy ? ctx.host.isBusy(found.id) : ctx.host.isRunning(found.id);
      if (!busy) return { stopped: false, already_idle: true, note: "Session is not running." };
      if (input.force !== true) {
        const held = holdStopForOwner(
          ctx.store,
          (id) => ctx.host.isRunning(id),
          found.id,
          row.id,
          ctx.host.isOwnerDriving ? (id) => ctx.host.isOwnerDriving(id) : undefined,
        );
        if (held) return held;
      }
      const ack = await ctx.host.command(`stop-${randomBytes(6).toString("hex")}`, found.id, { type: "abort" }, undefined, {
        kind: "assistant",
        conversationId: row.id,
      });
      if (ack.t === "ack" && ack.status === "failed") return { stopped: false, error: ack.error ?? "failed to stop session" };
      const deadline = Date.now() + 3_000;
      while (ctx.host.isRunning(found.id) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
      const stillRunning = ctx.host.isRunning(found.id);
      return { stopped: true, running: stillRunning, note: stillRunning ? "Stop requested; wait a moment before archiving." : "Session stopped." };
    }
    case "archive_session": {
      const { id } = session();
      const archived = await ctx.archive(id, { deleteBranch: input.delete_branch === true });
      if (ctx.store.conversation(id)?.status === "archived") ctx.tasks.sessionGone(id);
      return { result: archived.note };
    }
    default:
      throw new Error(`unknown session dialog method ${method}`);
  }
}
