// Bridge dialog dispatcher (`Gooko.#dialog`) with per-role access gates for Pi children.
// Domain handlers live in `./dialog-sessions.ts`, `./dialog-assistants.ts`, and `./dialog-projects.ts`.

import { assistantSlugFromId, memoryIndex, readAssistant, readUserContext, type SaveAssistantInput } from "../assistant.ts";
import type { WakeClaimResponse } from "../background/source.ts";
import type { BrowserController } from "../browser-control.ts";
import { clientError } from "../client-errors.ts";
import type { ComputerController } from "../computer-control.ts";
import { askUserDialog } from "../conversation-asks.ts";
import type { ConversationHost } from "../conversations.ts";
import type { GookoHome } from "../home.ts";
import { handleJobDialog } from "../jobs/dialog.ts";
import type { Jobs } from "../jobs/jobs.ts";
import { handleMacAppsDialog } from "../mac-apps/dialog.ts";
import type { MacApps } from "../mac-apps/helper.ts";
import { handleMachineDialog } from "../machines/dialog.ts";
import type { Machines } from "../machines/machines.ts";
import { handleMcpDialog } from "../mcp/dialog.ts";
import type { McpLive } from "../mcp/live.ts";
import type { DreamRunner } from "../memory/dream.ts";
import { handleMemoryDialog } from "../memory/recall.ts";
import { mainOf, personGookoDir } from "../people.ts";
import { loadProjects } from "../projects.ts";
import type { AssistantInfo, OnlineDeviceInfo, ScheduleInfo } from "../protocol.ts";
import type { PushService } from "../push/service.ts";
import { judgedRefusal, takeJudgedTimeSensitive, timeSensitiveReason } from "../push/time-sensitive.ts";
import { handleRoutineDialog } from "../routines/dialog.ts";
import type { RoutineScheduler, ScheduleInput } from "../routines/scheduler.ts";
import type { AddSessionWorktreeOptions } from "../sessions/lifecycle.ts";
import { MAX_HANDED_MESSAGES, type PersonWords, personSaidThisTurn, personWords, takeNotes } from "../sessions/news.ts";
import type { PrFollower } from "../sessions/pr-follow.ts";
import { scopeToOwnProject, workspaceContext } from "../sessions/workspace-context.ts";
import { loadPersonSettings, loadSettings } from "../settings.ts";
import { type BridgeAudience, bridgeMethod, bridgeRefusal } from "../shared/bridge-methods.ts";
import type { AddedSessionWorktree } from "../shared/rpc-results.ts";
import { disabledSkillFilePaths } from "../skills.ts";
import type { ConversationRow, NoteDetails, Store } from "../store.ts";
import { handleTaskDialog } from "../tasks/dialog.ts";
import type { Tasks } from "../tasks/tasks.ts";
import { evidenceDir } from "../tools.ts";
import { updateService } from "../update/service.ts";
import { handleSecretDialog, jobSecrets } from "../vault/dialog.ts";
import type { SecretVault } from "../vault/secrets.ts";
import { handleAvatarDialog } from "./avatar-dialog.ts";
import { clientContext } from "./client-context.ts";
import { gatePersonDialog } from "./dialog-access.ts";
import { handleAssistantDialog, isAssistantDialogMethod } from "./dialog-assistants.ts";
import { handleProjectDialog, isProjectDialogMethod } from "./dialog-projects.ts";
import { handleSessionDialog, isSessionDialogMethod } from "./dialog-sessions.ts";
import { type ActiveRoutineRun, type CreateSession, isAutomationAllowed, MAIN } from "./helpers.ts";
import { readIdentity } from "./identity.ts";
import { buildAssistantsSummary, buildProjectsSummary } from "./launch.ts";

export interface GookoDialogContext {
  readonly home: GookoHome;
  readonly store: Store;
  readonly host: ConversationHost;
  readonly browser: BrowserController;
  readonly computer: ComputerController;
  readonly macApps: MacApps; // Reminders, Calendar and Shortcuts of the host Mac (src/mac-apps)
  readonly machines: Machines; // the person's other computers (src/machines)
  readonly secrets: SecretVault;
  readonly scheduler: RoutineScheduler;
  readonly activeRuns: ReadonlyMap<string, ActiveRoutineRun>;
  readonly dreams: Pick<DreamRunner, "start" | "takeReports">;
  readonly maxRunningSessions: number;
  /** Synchronous background claim handler for `/gooko-wake` (`BackgroundPump.handleWakeClaim`). */
  readonly wakeClaim?: (conversationId: string, piIdle: boolean) => WakeClaimResponse;
  readonly onlineDevices: () => readonly OnlineDeviceInfo[];
  readonly assistants: () => AssistantInfo[];
  readonly saveAssistant: (input: SaveAssistantInput) => Promise<AssistantInfo>;
  readonly deleteAssistant: (userId: string, id: string) => Promise<void>;
  readonly routineTargetConversation: (schedule: ScheduleInfo) => string;
  readonly noteTo: (
    targetConversationId: string,
    subject: string,
    text: string,
    options?: boolean | { readonly wake?: boolean; readonly urgent?: boolean; readonly priority?: "action" | "info"; readonly details?: NoteDetails },
  ) => void;
  readonly createSession: (request: CreateSession) => string;
  readonly addSessionWorktree: (id: string, options: AddSessionWorktreeOptions) => Promise<AddedSessionWorktree>;
  readonly sessionList: () => readonly { readonly id: string }[];
  readonly cancelWarmRefill: (projectId: string) => Promise<void>;
  readonly projectsChanged: () => void;
  readonly scheduleWarmRefill: (projectId: string) => void;
  readonly saveSchedule: (input: ScheduleInput) => ScheduleInfo;
  readonly jobs: Jobs; // background commands (src/jobs/jobs.ts)
  readonly mcp: McpLive; // MCP changes reaching the person's conversations, sign-in cards (src/mcp/live.ts)
  readonly push?: Pick<PushService, "notify" | "timeSensitiveReplies">;
  readonly tasks: Tasks; // what was handed to assistants (src/tasks/tasks.ts)
  readonly prFollow?: Pick<PrFollower, "enabled" | "follows" | "setEnabled" | "follow">; // a session following its PR (src/sessions/pr-follow.ts)
  /** Recorded when `send_to_assistant` succeeds so a clean settlement skips a duplicate completion receipt. */
  readonly onAssistantSent?: (senderConversationId: string, targetConversationId: string) => void;
}

/** Per-call scoped helpers shared across domain dialog handlers. */
export interface DialogTools {
  readonly ownMain: string;
  readonly gookoDir: string;
  readonly ownAssistants: () => AssistantInfo[];
  readonly ownAssistant: (id: string) => ReturnType<typeof readAssistant>;
  readonly text: (key: string, required?: boolean) => string | undefined;
  readonly handedWords: () => PersonWords;
}

/** The managed browser and the computer: Settings decide per kind of conversation, on every call. */
async function handleAutomationDialog(ctx: GookoDialogContext, row: ConversationRow, method: string, input: Record<string, unknown>): Promise<unknown> {
  const settings = loadSettings(ctx.home);
  const isBrowser = method.startsWith("browser_");
  const policy = isBrowser ? settings.browserControl : settings.computerControl;
  if (!isAutomationAllowed(policy, row.kind)) {
    return {
      ok: false,
      code: "DISABLED_BY_SETTINGS",
      error: isBrowser
        ? "Managed browser control is disabled for this conversation in Settings → Browser & computer use."
        : "Computer control is disabled for this conversation in Settings → Browser & computer use.",
    };
  }
  const names = Array.isArray(input.names) ? input.names.filter((n): n is string => typeof n === "string") : undefined;
  const toolName = typeof input.name === "string" ? input.name : "";
  const toolArgs = input.args && typeof input.args === "object" && !Array.isArray(input.args) ? (input.args as Record<string, unknown>) : {};
  const dir = evidenceDir(ctx.home, row.id);
  if (method === "browser_list_tools") return ctx.browser.listTools(names);
  if (method === "browser_call") return ctx.browser.callTool(row.id, toolName, toolArgs, dir);
  if (method === "computer_list_tools") return ctx.computer.listTools(names);
  return ctx.computer.callTool(row.id, toolName, toolArgs, dir);
}

const missingList = (assistant: string): never => {
  throw clientError(`No such assistant: ${assistant}`, `没有这个助手：${assistant}`, "not_found");
};

export async function handleGookoDialog(
  ctx: GookoDialogContext,
  row: ConversationRow,
  method: string,
  payload: unknown,
  signal = new AbortController().signal,
): Promise<unknown> {
  const input = (payload ?? {}) as Record<string, unknown>;
  // Who may ask for what is one table (src/shared/bridge-methods.ts); the bridge registers its tools by the same.
  const spec = bridgeMethod(method);
  if (!spec) throw new Error(`unknown method ${method}`);
  const audience: BridgeAudience = row.kind;
  if (!spec.for.includes(audience)) throw new Error(bridgeRefusal(method, spec, audience));
  gatePersonDialog(ctx.store, ctx.home.root, row, method, spec, input);
  // A session means its own project, and changes only what a session may.
  if (audience === "session" && spec.namesProject) scopeToOwnProject(row, method, input);
  ctx.store.methodUse.count("tool", method, row.userId);
  // This person's own Gooko and assistants: nobody reaches another person's (docs/multi-user.md §4.3).
  const ownMain = mainOf(row.userId);
  const gookoDir = personGookoDir(ctx.home, row.userId);
  const ownAssistants = () => ctx.assistants().filter((a) => a.userId === row.userId);
  const ownAssistant = (id: string) => {
    const cfg = readAssistant(ctx.home, row.userId, id);
    return cfg && cfg.userId === row.userId ? cfg : undefined;
  };
  const selfSlug =
    row.kind === "assistant"
      ? assistantSlugFromId(row.id)
      : row.kind === "run"
        ? (ctx.activeRuns.get(row.id)?.schedule.assistant ?? assistantSlugFromId(row.ownerConversation))
        : undefined;
  /** The list of one of the person's assistants, by its id or name (`main` or their Gooko's own name for its list). */
  const listByName = (name: string): string => {
    const wanted = name.trim().replace(/^@/, "").toLowerCase();
    if (wanted === MAIN || wanted === readIdentity(ctx.home, row.userId).name.toLowerCase()) return ownMain;
    return (ownAssistant(wanted) ?? ownAssistants().find((a) => a.name.toLowerCase() === wanted))?.conversationId ?? missingList(name);
  };
  switch (spec.area) {
    case "automation":
      return await handleAutomationDialog(ctx, row, method, input);
    case "macApps":
      return await handleMacAppsDialog(ctx, row, method, input);
    case "machines":
      return await handleMachineDialog(ctx, row, method, input, signal);
    case "secrets":
      return await handleSecretDialog(ctx, row, method, input);
    case "routines":
      return await handleRoutineDialog(ctx, row, selfSlug, method, input, listByName);
    case "mcp":
      return await handleMcpDialog(ctx, row, method, input);
    case "avatar":
      return await handleAvatarDialog(ctx, row, method, input);
    case "memory":
      return handleMemoryDialog(ctx, row, method, input);
    case "jobs":
      return handleJobDialog(ctx.jobs, row, method, input, jobSecrets(ctx, row));
    case "tasks":
      return handleTaskDialog(
        {
          tasks: ctx.tasks,
          suggestions: ctx.store.suggestions,
          routineOf: (run) => ctx.activeRuns.get(run.id)?.schedule.id,
          // Their own message started the turn (`personSaidThisTurn` already excludes `handover` and system/peer intents structurally).
          isBusy: (id) => ctx.host.isRunning(id) || ctx.store.conversation(id)?.status === "preparing",
          personStartedTurn: (id) => personSaidThisTurn(ctx.store, id) !== undefined,
          listOf: (_row, assistant) => listByName(assistant),
          listName: (list) =>
            list === ownMain ? readIdentity(ctx.home, row.userId).name : (ownAssistants().find((a) => a.conversationId === list)?.name ?? list),
          ownsProject: (own, project) => loadProjects(ctx.home).some((p) => p.id === project && p.userId === own.userId),
        },
        row,
        method,
        input,
      );
    case "core":
      break;
  }
  if (method === "client_context") return clientContext(ctx, row);
  // Read here at each settle, so turning it on or off reaches sessions already running.
  if (method === "settle_check") return loadSettings(ctx.home).settleCheck;
  if (method === "mark_time_sensitive") {
    timeSensitiveReason(input);
    if (!ctx.push) return { marked: false, note: "Notifications are not available on this server: write your reply as usual." };
    // Once a turn: a second call takes nothing more of the day's few.
    if (ctx.push.timeSensitiveReplies.has(row.id)) return { marked: true, note: "Already marked for this turn." };
    const grant = takeJudgedTimeSensitive(ctx.home, ctx.store, row.userId);
    if (!grant.granted) return { marked: false, note: judgedRefusal(grant.why) };
    ctx.push.timeSensitiveReplies.mark(row.id);
    return { marked: true, note: `Your reply this turn reaches your person as time-sensitive (${grant.left} left today).` };
  }
  if (method === "ask_user") return await askUserDialog(ctx, row, input);
  if (method === "request_update") {
    // Only a request: the engine starts when the owner confirms the card from a paired device.
    const updates = updateService();
    if (!updates) throw new Error("this server cannot update itself");
    return await updates.request(row.id);
  }
  const text = (key: string, required = true) => {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (required) throw new Error(`${key} is required`);
    return undefined;
  };
  /** The person's messages that go along with work handed out (`include_recent_messages`, else their message this turn), with their files. */
  const handedWords = (): PersonWords => {
    const raw = input.include_recent_messages;
    const count = typeof raw === "number" && Number.isFinite(raw) ? Math.max(0, Math.min(MAX_HANDED_MESSAGES, Math.floor(raw))) : undefined;
    return personWords(ctx.store, row.id, count);
  };
  const tools: DialogTools = { ownMain, gookoDir, ownAssistants, ownAssistant, text, handedWords };

  // Every turn of every conversation: the skills its person has turned off now (Settings), so turning one off reaches
  // a conversation already running from its next turn; a session's other folders; an assistant's slow-changing sections.
  if (method === "context") {
    const projects = loadProjects(ctx.home).filter((p) => p.userId === row.userId);
    const disabledSkillPaths = disabledSkillFilePaths(ctx.home, gookoDir, projects, loadPersonSettings(ctx.home, row.userId).disabledSkills);
    if (row.kind === "session") return { disabledSkillPaths, workspace: workspaceContext(row) };
    if (row.kind === "run") return { disabledSkillPaths };
    return {
      owner: readUserContext(ctx.home, row.userId).trim(),
      memory: memoryIndex(row.cwd),
      projects: buildProjectsSummary(ctx.home, projects),
      assistants: buildAssistantsSummary(ownAssistants(), row.id, row.kind === "main" ? undefined : readIdentity(ctx.home, row.userId).name),
      disabledSkillPaths,
    };
  }
  if (method === "wake_claim") {
    return ctx.wakeClaim ? ctx.wakeClaim(row.id, input.idle === true) : { messages: [] };
  }
  if (method === "notes") {
    return takeNotes(ctx.store, (id) => ctx.host.isRunning(id), row, false);
  }
  if (isSessionDialogMethod(method)) return await handleSessionDialog(ctx, row, method, input, tools);
  if (isAssistantDialogMethod(method)) return await handleAssistantDialog(ctx, row, method, input, tools);
  if (isProjectDialogMethod(method)) return await handleProjectDialog(ctx, row, method, input, tools);
  throw new Error(`unknown method ${method}`);
}
