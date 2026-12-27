// Pure helpers, constants, and shared types for Gooko's assistant and session orchestration.
import { closeSync, existsSync, openSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { clientError, invalidParams } from "../client-errors.ts";
import type { CommandActor } from "../conversations.ts";
import type { GookoHome } from "../home.ts";
import { loadProjects } from "../projects.ts";
import type {
  AutomationControlSettings,
  ClientContext,
  ConversationPrSummary,
  FileObject,
  PrBadge,
  PrInfo,
  ScheduleInfo,
  SessionFolderWorktreeInput,
} from "../protocol.ts";
import { leakedToolCallName, stripLeakedToolCalls } from "../shared/leaked-tool-call.ts";
import { prBadgeOf } from "../shared/pr-tone.ts";
import { messageTodo, replyWrapUp } from "../shared/wrap-up.ts";
import type { Kind, NotePriority, NoteRow, Origin, RunNoteDetails, Store } from "../store.ts";

/** What agents call their own Gooko in tool arguments (`send_to_assistant`, `list_assistants`); not a conversation id. */
export const MAIN = "main";

/** Projects active session conversations into the compact summary returned to assistants. */
export function summarizeSessionList(
  conversations: readonly {
    readonly id: string;
    readonly kind: string;
    readonly title: string;
    readonly project?: string;
    readonly branch?: string;
    readonly setup: string;
    readonly running: boolean;
    readonly origin: string;
    readonly error?: string;
  }[],
) {
  return conversations
    .filter((c) => c.kind === "session")
    .map((c) => ({ id: c.id, title: c.title, project: c.project, branch: c.branch, setup: c.setup, running: c.running, opened_by: c.origin, error: c.error }));
}

/** True when a freshly initialized main or specialist assistant conversation should receive a hidden system `/gooko-greet` trigger. */
export function shouldAutoGreetConversation(params: {
  readonly kind: string;
  readonly status: string;
  readonly hasMessages: boolean;
  readonly busy: boolean;
  readonly alreadyGreeted: boolean;
}): boolean {
  return (params.kind === "main" || params.kind === "assistant") && params.status === "ready" && !params.hasMessages && !params.busy && !params.alreadyGreeted;
}

export interface CreateSession {
  /** Project id; none: the session gets a scratch folder of its own. */
  readonly project?: string;
  /** Default: the first line of the message. */
  readonly title?: string;
  /** Names the branch, the folder and the id (default: from the title). */
  readonly slug?: string;
  readonly message?: string;
  /** Its own worktree (git projects; default: the project's setting) or the project folder itself. */
  readonly worktree?: boolean;
  /** Branch or ref a new worktree starts from (default: the project's base). */
  readonly base?: string;
  /** Optional custom branch name (sanitized; bare slugs get project.branchPrefix). */
  readonly branch?: string;
  /** Per-folder worktree & branch overrides for multi-repo projects. */
  readonly folderWorktrees?: readonly SessionFolderWorktreeInput[];
  /** Skip running the project's setup script for this worktree session. */
  readonly skipSetup?: boolean;
  /** Optional uploaded files to deliver with the first message. */
  readonly files?: readonly FileObject[];
  /** Other folders (paths or project ids) the session works in as well. */
  readonly extraDirs?: readonly string[];
  /** provider/model and thinking level (default: Gooko's settings). */
  readonly model?: string;
  readonly thinking?: string;
  readonly origin: Origin;
  /** Whose session it is. */
  readonly userId: string;
  /** Conversation that receives completion notes and follow-up wake-ups (defaults to the person's own Gooko). */
  readonly ownerConversation?: string;
  readonly followUp?: boolean;
  /** Idempotency key: the same key returns the session created the first time. */
  readonly key?: string;
  /** Client connection that initiated this session (for Agent context and notification routing). */
  readonly client?: ClientContext;
}

export type RoutineIssueCategory = "auth" | "env" | "upstream" | "ambiguous" | "budget";

export interface RoutineIssueReport {
  readonly category: RoutineIssueCategory;
  readonly summary: string;
  readonly evidence?: string;
  readonly retryable: boolean;
}

export interface ActiveRoutineRun {
  readonly schedule: ScheduleInfo;
  /** When the run is cut off; a command it runs with secrets must not outlive it. */
  readonly deadline: number;
  notified: boolean;
  notifyTitle?: string;
  notifyBody?: string;
  blocked?: RoutineIssueReport;
  resolve?: (run: { aborted: boolean; exited?: boolean }) => void;
}

export function readTrimmed(path: string): string {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

export const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** Parses per-repo worktree & branch overrides from either bridge tool calls or app requests. */
export function parseFolderWorktrees(raw: unknown): SessionFolderWorktreeInput[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const parsed = raw
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object" && !Array.isArray(item) && typeof (item as { repo?: unknown }).repo === "string",
    )
    .map((item) => ({
      repo: String(item.repo),
      worktree: item.worktree !== false,
      ...(typeof item.base === "string" && item.base.trim() ? { base: item.base.trim() } : {}),
      ...(typeof item.branch === "string" && item.branch.trim() ? { branch: item.branch.trim() } : {}),
    }));
  return parsed.length ? parsed : undefined;
}

/** True when `list` is this user's main Gooko conversation or one of their live specialist assistants. */
export function isLiveUserList(
  userId: string,
  mainId: string,
  list: string,
  assistants: readonly { readonly userId: string; readonly conversationId: string }[],
): boolean {
  return list === mainId || assistants.some((a) => a.userId === userId && a.conversationId === list);
}

/** Checks whether a browser/computer automation policy permits the given conversation role. */
export function isAutomationAllowed(policy: AutomationControlSettings, kind: Kind): boolean {
  if (!policy.enabled) return false;
  return kind === "main" || kind === "assistant" ? policy.scopes.main : kind === "session" ? policy.scopes.session : policy.scopes.run;
}

export const ASSISTANT_DELEGATION_RULES = [
  "Delegation rules:",
  "- After calling create_session, send_to_session, or send_to_assistant, report that the work is assigned (not completed); only claim completion after reviewing its result.",
  "- Follow_up_on_complete sessions and assistant delegations you start in the same turn batch into one wake-up back to you once all finish (a result waits at most 10 minutes for the rest); errors or ask_user questions wake you immediately.",
  "- A session started without follow_up_on_complete sends nothing back when it stops: look it up with list_sessions / get_session_digest when you need to know where it stands.",
  "- When a session or delegated assistant fails, exits unexpectedly, or fails setup, inspect it with get_session_digest / get_assistant_digest: retry or send a corrected brief at most 1–2 times for transient/brief issues; if it needs your person (login, secret, permission, or an ask_user question), state the blocker in 1–2 sentences and stop.",
  "- When another assistant sends you a hand-off or delegation, complete the work directly without sending unnecessary acknowledgement replies back.",
  "- Ways to get work done: do it yourself when it is quick, writes to the outside world or needs your person's confirmation (this conversation is where they answer); `codemode` runs one script over many API calls, for fetching and filtering in bulk; `create_session` starts an isolated session (a worktree in a project, or a scratch folder when you omit `project`): use it for changing code, running tests, and any multi-step hands-on work (API evaluations, browser investigations, comparisons, documents) instead of doing multi-step work inline; `send_to_assistant` hands work to the assistant that owns that area. `subagent` only when your person explicitly asks for subagents or a skill's own steps call for them (see its description).",
  "- A session you open is a task on your list (`list_tasks`): check `list_tasks` first so related work joins its open task (`send_to_session`) instead of creating a second one. To your person, call a task by its title, so that they find it in their list. Something your person wants noted for later is `suggest_task` with `asked_by_person`.",
  "- Following up later: when you tell your person you will check back on something, save it then, or do not promise. `save_schedule(kind='once')` is for a time ('remind me tomorrow at 9'); `save_schedule(kind='watch')` is for something that has not happened yet (a reply, a review, a release, an email): put how to check it in `prompt` (the command, URL or integration you would use now), and the earliest it can have happened in `run_at`. If you cannot say how it would be checked from this machine, say so instead of saving one. Something only your person can tell you about (how an interview on Thursday went) is neither: keep one dated line in memory/ and ask when you next talk after that date.",
].join("\n");

/**
 * Decides whether a settling session should wake the main conversation now.
 * Urgent outcomes (errors, aborts, unexpected exit, setup/first-message failure, or pending `ask_user` cards) wake
 * immediately; normal completions wait until no other follow-up sibling is still preparing, queued, or running.
 */
export function shouldWakeMainForSession(input: { readonly followUp: boolean; readonly urgent: boolean; readonly hasOtherActiveFollowUp: boolean }): boolean {
  if (!input.followUp) return false;
  if (input.urgent) return true;
  return !input.hasOtherActiveFollowUp;
}

export const MAX_CONSECUTIVE_ERROR_WAKES = 2;

/**
 * Whether a session that failed to start (setup, first message) is news for the assistant that owns it: one it follows,
 * or one it made, whose task did not begin. A session the owner made is the owner's to see in the session itself.
 * How a run ends is reported only to an assistant that follows the session or is woken (`#settled` in `src/gooko.ts`).
 */
export function reportsToOwner(input: { readonly origin: "owner" | "gooko"; readonly followUp: boolean }): boolean {
  return input.followUp || input.origin === "gooko";
}

export function formatActorLabel(actor: CommandActor | undefined): string | undefined {
  if (!actor) return undefined;
  if (actor.kind === "owner") return "owner";
  if (actor.kind === "assistant") return actor.conversationId;
  return actor.ownerConversation ? `system(${actor.ownerConversation})` : "system";
}

export interface AssistantSettlementDecision {
  readonly sendNote: boolean;
  readonly wake: boolean;
  readonly urgent: boolean;
  readonly priority: "action" | "info";
  readonly nextFollowUp: boolean;
  readonly waitForBatch: boolean;
  readonly unblockSiblings: boolean;
  /** It goes on when a background command ends: the owner hears so, and gets the result then. */
  readonly waiting?: boolean;
}

/** Pure wake-up & receipt-dedupe decision for a delegated assistant conversation settling. */
export function evaluateAssistantSettlement(input: {
  readonly manualAbort: boolean;
  readonly aborted: boolean;
  readonly exited?: boolean;
  readonly hasError: boolean;
  readonly hasPendingQuestions: boolean;
  readonly hasPendingSecret?: boolean;
  readonly urgent: boolean;
  readonly hasOtherActiveFollowUp: boolean;
  readonly repliedToOwner: boolean;
  /** A background command runs, or ended untold, whose end starts its next turn. */
  readonly awaitsJob?: boolean;
}): AssistantSettlementDecision {
  if (input.manualAbort) {
    return { sendNote: true, wake: false, urgent: false, priority: "info", nextFollowUp: false, waitForBatch: false, unblockSiblings: true };
  }
  const awaitingOwner = input.hasPendingQuestions || Boolean(input.hasPendingSecret);
  const cleanCompletion = !input.aborted && !input.exited && !input.hasError && !awaitingOwner;
  if (cleanCompletion && input.awaitsJob) {
    return { sendNote: true, wake: false, urgent: false, priority: "info", nextFollowUp: true, waitForBatch: false, unblockSiblings: false, waiting: true };
  }
  if (cleanCompletion && input.repliedToOwner) {
    return { sendNote: false, wake: false, urgent: false, priority: "action", nextFollowUp: false, waitForBatch: false, unblockSiblings: true };
  }
  const wake = shouldWakeMainForSession({ followUp: true, urgent: input.urgent, hasOtherActiveFollowUp: input.hasOtherActiveFollowUp });
  return {
    sendNote: true,
    wake,
    urgent: input.urgent,
    priority: "action",
    nextFollowUp: awaitingOwner && !input.exited && !input.hasError && !input.aborted,
    waitForBatch: !wake,
    unblockSiblings: false,
  };
}

export interface SessionSettlementDecision {
  readonly wake: boolean;
  readonly urgent: boolean;
  readonly notePriority: NotePriority;
  readonly nextFollowUp: boolean;
  readonly unblockSiblings: boolean;
  readonly reason: string;
  readonly resetErrorBreaker: boolean;
  readonly incrementErrorBreaker: boolean;
}

/**
 * Pure wake-up & delegation-lease state machine for a settling session.
 * - `followUp` acts as a single-delegation lease (auto-disarms on clean completion, owner takeover, or manual Stop).
 * - Owner-led turns (including owner-triggered `ask_user` cards and manual Stop) write `info` notes and never wake.
 * - Answering a delegated `ask_user` (`decisionAnswerContinuation`) preserves the active lease until task completion.
 * - A turn that ended waiting for a background command keeps the lease: its result comes from the turn that command's end starts.
 * - Repeated errors/crashes are capped by a circuit breaker (`MAX_CONSECUTIVE_ERROR_WAKES`).
 */
export function evaluateSessionSettlement(input: {
  readonly ownerConversation: string;
  readonly followUp: boolean;
  readonly actors: readonly CommandActor[];
  readonly aborted: boolean;
  readonly exited?: boolean;
  readonly abortedBy?: CommandActor;
  readonly decisionAnswerContinuation?: boolean;
  readonly hasError: boolean;
  readonly hasPendingQuestions: boolean;
  readonly hasPendingSecret?: boolean;
  readonly hasOtherActiveFollowUp: boolean;
  readonly consecutiveErrorWakes: number;
  /** A background command runs, or ended untold, whose end starts its next turn. */
  readonly awaitsJob?: boolean;
}): SessionSettlementDecision {
  const {
    ownerConversation,
    followUp,
    actors,
    aborted,
    exited,
    abortedBy,
    decisionAnswerContinuation,
    hasError,
    hasPendingQuestions,
    hasPendingSecret,
    hasOtherActiveFollowUp,
    consecutiveErrorWakes,
  } = input;

  // 1. Owner manually clicked Stop (or the delegating assistant explicitly called stop_session): quiet info note,
  // release lease, and unblock any waiting siblings without triggering an urgent error wake or incrementing the breaker.
  if (aborted && abortedBy?.kind === "owner") {
    return {
      wake: false,
      urgent: false,
      notePriority: "info",
      nextFollowUp: false,
      unblockSiblings: followUp,
      reason: "manual_abort",
      resetErrorBreaker: true,
      incrementErrorBreaker: false,
    };
  }
  if (aborted && abortedBy?.kind === "assistant") {
    return {
      wake: false,
      urgent: false,
      notePriority: "info",
      nextFollowUp: false,
      unblockSiblings: followUp,
      reason: "assistant_abort",
      resetErrorBreaker: true,
      incrementErrorBreaker: false,
    };
  }

  const delegatorParticipated = actors.some(
    (a) => (a.kind === "assistant" && a.conversationId === ownerConversation) || (a.kind === "system" && a.ownerConversation === ownerConversation),
  );
  const ownerOnlyTurn = !delegatorParticipated && actors.some((a) => a.kind === "owner");
  const continuedDelegation = followUp && Boolean(decisionAnswerContinuation) && !delegatorParticipated;

  // 2. Owner started a freeform turn directly in the session (not a decision answer for a delegated ask_user):
  // the owner is actively driving the session, so keep cards/errors local, release lease, and unblock siblings.
  if (ownerOnlyTurn && !continuedDelegation) {
    return {
      wake: false,
      urgent: false,
      notePriority: "info",
      nextFollowUp: false,
      unblockSiblings: followUp,
      reason: hasPendingQuestions ? "owner_ask_user" : "owner_turn",
      resetErrorBreaker: true,
      incrementErrorBreaker: false,
    };
  }

  // 3. No active delegation lease (`followUp` explicitly false or already disarmed).
  if (!followUp) {
    return {
      wake: false,
      urgent: false,
      notePriority: "info",
      nextFollowUp: false,
      unblockSiblings: false,
      reason: "no_delegation",
      resetErrorBreaker: !exited && !hasError,
      incrementErrorBreaker: false,
    };
  }

  // 4. Active delegation run (delegator prompted/steered, owner answered a delegated ask_user, or post-restart crash).
  const isFailure = Boolean(exited || hasError || aborted);
  if (isFailure) {
    if (consecutiveErrorWakes >= MAX_CONSECUTIVE_ERROR_WAKES) {
      return {
        wake: false,
        urgent: false,
        notePriority: "info",
        nextFollowUp: false,
        unblockSiblings: true,
        reason: "error_circuit_breaker",
        resetErrorBreaker: false,
        incrementErrorBreaker: false,
      };
    }
    return {
      wake: true,
      urgent: true,
      notePriority: "action",
      nextFollowUp: false,
      unblockSiblings: false,
      reason: exited ? "delegated_exit" : hasError ? "delegated_error" : "delegated_abort",
      resetErrorBreaker: false,
      incrementErrorBreaker: true,
    };
  }

  if (hasPendingQuestions || hasPendingSecret) {
    return {
      wake: true,
      urgent: true,
      notePriority: "action",
      // Keep lease armed so when the owner answers the card (ask_user or request_secret) and the session finishes, the delegator still hears back.
      nextFollowUp: true,
      unblockSiblings: false,
      reason: hasPendingQuestions ? "delegated_ask_user" : "delegated_secret_request",
      resetErrorBreaker: true,
      incrementErrorBreaker: false,
    };
  }

  if (input.awaitsJob) {
    return {
      wake: false,
      urgent: false,
      notePriority: "info",
      nextFollowUp: true,
      unblockSiblings: false,
      reason: "delegated_waiting",
      resetErrorBreaker: true,
      incrementErrorBreaker: false,
    };
  }

  const wake = !hasOtherActiveFollowUp;
  return {
    wake,
    urgent: false,
    notePriority: "action",
    // Auto-disarm lease on clean completion so subsequent 1-on-1 owner chats do not wake the delegator.
    nextFollowUp: false,
    unblockSiblings: false,
    reason: wake ? "delegated_complete" : "delegated_batched",
    resetErrorBreaker: true,
    incrementErrorBreaker: false,
  };
}

export function resolveExtraDirs(home: GookoHome, dirs: readonly string[] | undefined, exclude: ReadonlySet<string>, userId: string): string[] {
  const projects = loadProjects(home).filter((p) => p.userId === userId);
  const safeReal = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  const seen = new Set([...exclude].map(safeReal));
  const out: string[] = [];
  for (const dir of dirs ?? []) {
    const matched = projects.find((p) => p.id === dir);
    const candidates = matched ? matched.folders.map((f) => f.path) : [dir];
    for (const path of candidates) {
      if (!isAbsolute(path) || !existsSync(path) || !statSync(path).isDirectory())
        throw clientError(`Extra folder does not exist: ${dir}`, `附加目录不存在：${dir}`, "not_found");
      const key = safeReal(path);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(path);
      }
    }
  }
  return out;
}

const PR_SUMMARIES = "pr-summaries";

/** The last known PR of each unarchived session, kept across restarts so lists show it before the next GitHub check. */
export function loadPrSummaries(store: Store, cache: Map<string, ConversationPrSummary>): void {
  let saved: Record<string, ConversationPrSummary> = {};
  try {
    saved = JSON.parse(store.kvGet(PR_SUMMARIES) ?? "{}") as Record<string, ConversationPrSummary>;
  } catch {}
  for (const [id, pr] of Object.entries(saved)) {
    const row = store.conversation(id);
    if (row?.kind === "session" && row.status !== "archived" && typeof pr?.number === "number") cache.set(id, pr);
  }
}

/** A session's PR as the apps get it. */
export function prBadgeIn(cache: ReadonlyMap<string, ConversationPrSummary>, id: string): PrBadge | undefined {
  const pr = cache.get(id);
  return pr && prBadgeOf(pr);
}

/** Records a session's PR (none: removes it); true when it changed. */
export function updatePrSummary(store: Store, cache: Map<string, ConversationPrSummary>, id: string, next?: ConversationPrSummary): boolean {
  if (JSON.stringify(cache.get(id)) === JSON.stringify(next)) return false;
  if (next) cache.set(id, next);
  else cache.delete(id);
  store.kvSet(PR_SUMMARIES, JSON.stringify(Object.fromEntries(cache)));
  return true;
}

export function prSummaryFromInfo(pr: PrInfo): ConversationPrSummary {
  const checks: ConversationPrSummary["checks"] = pr.checks ? (pr.checks.failed > 0 ? "fail" : pr.checks.pending > 0 ? "pending" : "pass") : undefined;
  return { number: pr.number, url: pr.url, state: pr.state, draft: pr.draft, ...(checks ? { checks } : {}) };
}

export function lastAssistantFromEntries(
  rows: readonly { seq: number; entry: unknown }[],
  afterSeq = 0,
): { text: string; todo?: string; error?: string; aborted: boolean; leakedToolCall?: string } | undefined {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]!;
    if (row.seq <= afterSeq) break;
    const entry = row.entry as { type?: string; message?: { role?: string; content?: unknown; stopReason?: string; errorMessage?: string } };
    const message = entry.message;
    if (entry.type !== "message" || message?.role !== "assistant") continue;
    const parts = Array.isArray(message.content) ? (message.content as { type: string; text?: string }[]) : [];
    const text = parts
      .filter((part) => part.type === "text")
      .map((part) => part.text ?? "")
      .join("\n")
      .trim();
    const leakedToolCall = leakedToolCallName(message.errorMessage);
    const todo = messageTodo(
      message.content,
      replyWrapUp(
        rows.map((r) => r.entry),
        i,
      )?.value,
    );
    return {
      // Not the call it wrote as text: whoever reads this could take it up and write it out again.
      text: leakedToolCall ? stripLeakedToolCalls(text) : text,
      // What it says its person has to do next (its `wrap_up`, else an older reply's hidden line).
      ...(todo ? { todo } : {}),
      error: message.stopReason === "error" ? (message.errorMessage ?? "unknown error") : undefined,
      aborted: message.stopReason === "aborted",
      ...(leakedToolCall ? { leakedToolCall } : {}),
    };
  }
  return undefined;
}

/** Reads up to `maxLines` trailing lines from at most `maxBytes` at the end of a log file (avoids full-file reads). */
export function readTailLines(file: string, maxLines: number, maxBytes = 64 * 1024): string | undefined {
  if (!existsSync(file)) return undefined;
  let fd: number | undefined;
  try {
    const size = statSync(file).size;
    if (size === 0) return "";
    const len = Math.min(size, maxBytes);
    const start = size - len;
    fd = openSync(file, "r");
    const buf = Buffer.allocUnsafe(len);
    let offset = 0;
    while (offset < len) {
      const n = readSync(fd, buf, offset, len - offset, start + offset);
      if (n <= 0) break;
      offset += n;
    }
    const text = buf.subarray(0, offset).toString("utf8");
    const lines = text.split("\n");
    if (start > 0 && lines.length > 1) lines.shift();
    return lines.slice(-maxLines).join("\n");
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {}
    }
  }
}

/**
 * Coalesces pending notes per subject while never letting a low-priority `info` note overwrite an undelivered `action`
 * note for the same session. Ordered oldest-first by kept note timestamp/id.
 */
export function formatNotes(notes: readonly NoteRow[]): string {
  // The host's own time zone, written the way the model reads dates best (2026-12-04 19:05).
  const time = (at: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short" }).format(at);
  return coalesceNotes(notes)
    .map((note) => {
      const tag = note.priority === "action" ? "[action needed] " : "";
      // Who it is from, for the model; the person reads it from the note's details (src/sessions/news.ts notesHeadline).
      const from = note.details?.kind === "routine" ? `[Routine: ${note.details.routine}] ` : "";
      return `[${time(note.createdAt)}] ${tag}${from}${note.text}`;
    })
    .join("\n\n");
}

/** The notes worth handing over, oldest first: per subject the newest actionable one and the newest after it. */
export function coalesceNotes<T extends NoteRow>(notes: readonly T[]): T[] {
  const buckets = new Map<string, { action?: T; info?: T }>();
  for (const note of notes) {
    const key = note.subject ?? String(note.id);
    const bucket = buckets.get(key) ?? {};
    if (note.priority === "action") {
      bucket.action = note;
      // A newer actionable update supersedes older background info for the same subject.
      if (bucket.info && bucket.info.id < note.id) bucket.info = undefined;
    } else {
      bucket.info = note;
    }
    buckets.set(key, bucket);
  }
  const kept: T[] = [];
  for (const bucket of buckets.values()) {
    if (bucket.action) kept.push(bucket.action);
    if (bucket.info) kept.push(bucket.info);
  }
  return kept.sort((a, b) => a.id - b.id);
}

/** How much of a run's last reply the assistant that handed the work out is given; a session is told (./launch.ts). */
export const REPORTED_CHARS = 1500;

/** Formats the concise completion/error/ask_user note summary when a session or delegated assistant settles. */
export function formatSettledOutcome(input: {
  readonly exited?: boolean;
  readonly aborted: boolean;
  readonly manualAbort?: boolean;
  readonly last?: { readonly text: string; readonly error?: string; readonly aborted: boolean; readonly leakedToolCall?: string };
  readonly pendingQuestions: readonly string[];
  readonly pendingSecret?: { readonly name: string; readonly label?: string };
  readonly normalLabel: string;
}): {
  readonly outcome: string;
  readonly questionNote: string;
  readonly reply: string;
  readonly urgent: boolean;
  /** The outcome as the person's card shows it. */
  readonly state: RunNoteDetails["state"];
} {
  const { exited, aborted, manualAbort, last, pendingQuestions, pendingSecret, normalLabel } = input;
  const hasQuestion = pendingQuestions.length > 0;
  const hasSecret = Boolean(pendingSecret);
  const awaitingOwner = hasQuestion || hasSecret;
  const outcome = exited
    ? "had its process exit unexpectedly"
    : manualAbort
      ? "was stopped by hand"
      : last?.leakedToolCall
        ? `wrote a tool call (${last.leakedToolCall}) as text instead of running it, and was stopped`
        : aborted || last?.aborted
          ? "was aborted"
          : last?.error
            ? `stopped on an error: ${clip(last.error, 300)}`
            : hasQuestion
              ? "stopped to wait for an answer"
              : hasSecret
                ? "stopped to wait for secret authorization"
                : normalLabel;
  const secretNote = pendingSecret
    ? `Waiting for secret "${pendingSecret.name}"${pendingSecret.label && pendingSecret.label !== pendingSecret.name ? ` (${pendingSecret.label})` : ""}.`
    : "";
  const questionNote = hasQuestion ? `Open questions: ${pendingQuestions.join("; ")}.${secretNote ? ` ${secretNote}` : ""}` : secretNote;
  const reply = last?.text ? `Last reply:\n${clip(last.text, REPORTED_CHARS)}` : awaitingOwner ? "" : "This turn left no text reply.";
  const urgent = Boolean(exited || (!manualAbort && (aborted || last?.aborted || last?.leakedToolCall)) || last?.error || awaitingOwner);
  const state: RunNoteDetails["state"] =
    exited || last?.leakedToolCall || last?.error ? "error" : manualAbort || aborted || last?.aborted ? "stopped" : awaitingOwner ? "asking" : "done";
  return { outcome, questionNote, reply, urgent, state };
}

interface FieldTypes {
  readonly string: string;
  readonly boolean: boolean;
  readonly number: number;
  readonly object: Readonly<Record<string, unknown>>;
}

/** Reads a request's or a tool's fields, each checked for its type; `N`: the names there are. */
export function makeParamHelpers<N extends string = string>(params: { readonly [K in N]?: unknown }) {
  // A field that is given must have its type: a wrong one is refused, never read as "not given".
  const typed = <T extends keyof FieldTypes>(name: N, type: T): FieldTypes[T] | undefined => {
    const value: unknown = params[name];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== type || (type === "object" && Array.isArray(value))) throw invalidParams(`${name} must be a ${type}`);
    return value as FieldTypes[T];
  };
  const str = (name: N) => typed(name, "string");
  const bool = (name: N) => typed(name, "boolean");
  const strings = (name: N) => {
    const value: unknown = params[name];
    if (value === undefined || value === null) return undefined;
    if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) throw invalidParams(`${name} must be a list of strings`);
    return value as string[];
  };
  const record = (name: N) => {
    const value = typed(name, "object");
    if (value && Object.values(value).some((v) => typeof v !== "string")) throw invalidParams(`${name} values must be strings`);
    return value as Record<string, string> | undefined;
  };
  const need = (name: N) => {
    const value = str(name)?.trim();
    if (!value) throw invalidParams(`${name} is required`);
    return value;
  };
  return { typed, str, bool, strings, record, need };
}

/** Routine results (`gooko-routine-result`) confirmed delivered by stored custom messages. */
export function deliveredBy(entries: readonly unknown[]): { readonly runs: number[] } {
  const runs: number[] = [];
  for (const entry of entries as { type?: string; customType?: string; details?: { runId?: unknown } }[]) {
    if (entry.type === "custom_message" && entry.customType === "gooko-routine-result" && typeof entry.details?.runId === "number") {
      runs.push(entry.details.runId);
    }
  }
  return { runs };
}
