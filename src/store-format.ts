// Pure SQL row mappers and preview extraction helpers for Store.
import type {
  FileObject,
  InputDetails,
  InputIntent,
  InputOrigin,
  MessageQuote,
  ScheduleDelivery,
  ScheduleInfo,
  ScheduleKind,
  ScheduleRunInfo,
  ScheduleRunStatus,
  SessionWorkspace,
} from "./protocol.ts";
import { stripGookoComments } from "./shared/gooko-comments.ts";
import type { ConversationRow, EntryRow, Kind, Origin, SetupStatus } from "./store.ts";

export const asRow = <T>(row: unknown): T | undefined => row as T | undefined;
export const asRows = <T>(rows: unknown[]): T[] => rows as T[];

export interface ScheduleSql {
  id: string;
  name: string;
  description: string;
  enabled: number;
  kind: ScheduleKind;
  cron_expr: string | null;
  run_at: number | null;
  until_at: number | null;
  timezone: string;
  project: string | null;
  assistant: string | null;
  user_id: string;
  prompt: string;
  precheck_script: string | null;
  model: string | null;
  thinking: string | null;
  delivery: ScheduleDelivery | null;
  notify_limit: number | null;
  time_sensitive?: number | null;
  secrets: string | null;
  timeout_minutes: number | null;
  builtin: string | null;
  edited_in?: string | null;
  next_run_at: number | null;
  last_run_at: number | null;
  last_status: ScheduleRunStatus | null;
  last_summary: string | null;
  created_at: number;
  updated_at: number;
}

export const toSchedule = (row: ScheduleSql): ScheduleInfo => ({
  id: row.id,
  userId: row.user_id,
  name: row.name,
  description: row.description,
  enabled: row.enabled === 1,
  kind: row.kind,
  ...(row.cron_expr ? { cronExpr: row.cron_expr } : {}),
  ...(row.run_at !== null ? { runAt: row.run_at } : {}),
  ...(row.until_at !== null ? { untilAt: row.until_at } : {}),
  timezone: row.timezone,
  ...(row.project ? { project: row.project } : {}),
  ...(row.assistant ? { assistant: row.assistant } : {}),
  prompt: row.prompt,
  ...(row.precheck_script ? { precheckScript: row.precheck_script } : {}),
  ...(row.model ? { model: row.model } : {}),
  ...(row.thinking ? { thinking: row.thinking } : {}),
  delivery: row.delivery ?? "findings",
  ...(row.notify_limit ? { notifyLimit: row.notify_limit } : {}),
  ...(row.time_sensitive ? { timeSensitive: true } : {}),
  ...(row.secrets ? { secrets: parseNames(row.secrets) } : {}),
  timeoutMinutes: row.timeout_minutes ?? DEFAULT_ROUTINE_TIMEOUT_MINUTES,
  ...(row.builtin ? { builtin: row.builtin } : {}),
  ...(row.edited_in ? { editedIn: row.edited_in } : {}),
  nextRunAt: row.next_run_at,
  lastRunAt: row.last_run_at,
  ...(row.last_status ? { lastStatus: row.last_status } : {}),
  ...(row.last_summary ? { lastSummary: row.last_summary } : {}),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export const DEFAULT_ROUTINE_TIMEOUT_MINUTES = 10;

const parseNames = (raw: string): string[] => {
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : [];
  } catch {
    return [];
  }
};

export interface ScheduleRunSql {
  id: number;
  schedule_id: string;
  conversation_id: string | null;
  started_at: number;
  finished_at: number | null;
  status: ScheduleRunStatus;
  summary: string | null;
  notified: number;
  scheduled_at: number | null;
  manual: number | null;
  result?: string | null;
  target_conversation: string | null;
}

export const toScheduleRun = (row: ScheduleRunSql): ScheduleRunInfo => ({
  id: row.id,
  scheduleId: row.schedule_id,
  ...(row.conversation_id ? { conversationId: row.conversation_id } : {}),
  startedAt: row.started_at,
  finishedAt: row.finished_at,
  status: row.status,
  ...(row.summary ? { summary: row.summary } : {}),
  notified: row.notified === 1,
  ...(row.scheduled_at !== null ? { scheduledAt: row.scheduled_at } : {}),
  ...(row.manual === 1 ? { manual: true } : {}),
  ...(row.target_conversation ? { deliveredTo: row.target_conversation } : {}),
  ...(row.result ? { result: row.result } : {}),
});

export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((block: { type?: string; text?: string }) => (block.type === "text" ? (block.text ?? "") : "")).join("\n");
}

export function extractPreview(entry: unknown, commandMessage?: string): { role: string; text: string } | undefined {
  const message = (entry as { message?: { role?: string; content?: unknown } })?.message;
  let role: string;
  let raw: string;
  if (message?.role === "user" || message?.role === "assistant") {
    role = message.role;
    // Unified projection: command-bound user entries read clean text from `commands.command`, never Pi's attachment paths.
    raw = (role === "user" && commandMessage !== undefined ? commandMessage : textOf(message.content)).slice(0, 4096);
  } else {
    return undefined;
  }
  // Bound input length before regex passes so pathological messages never stall SQLite transactions,
  // and strip Markdown links, images, and inline syntax before slicing to 160 chars.
  const text = stripGookoComments(raw)
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/!\[([^[\]\n]*)\]\((?:[^()\s\n]|\([^()\s\n]*\))*\)/g, "$1")
    .replace(/\[([^[\]\n]*)\]\((?:[^()\s\n]|\([^()\s\n]*\))*\)/g, "$1")
    .replace(/(?:^|\n)[ \t]*(?:#{1,6}\s+|>\s*|[-*+]\s+)/g, " ")
    .replace(/(\*\*|~~)([^\n]*?)\1/g, "$2")
    .replace(/(^|[^\w`])__([^\n`]+?)__(?=[^\w`]|$)/g, "$1$2")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return text ? { role, text: text.slice(0, 160) } : undefined;
}

const nonNeg = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** Tokens and cost carried by a Pi session entry (assistant/toolResult messages, side-channel usage, compactions, branch summaries). */
export function extractEntryUsage(
  entry: unknown,
  entryType: string | null,
  role: string | null,
): { readonly tokens: number; readonly cost: number } | undefined {
  const e = entry as {
    usage?: { totalTokens?: number; input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
    message?: { usage?: { totalTokens?: number; input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } } };
  };
  const u =
    entryType === "usage" || entryType === "compaction" || entryType === "branch_summary"
      ? e.usage
      : role === "assistant" || role === "toolResult"
        ? e.message?.usage
        : undefined;
  if (!u) return undefined;
  const tokens = nonNeg(u.totalTokens) || nonNeg(u.input) + nonNeg(u.output) + nonNeg(u.cacheRead) + nonNeg(u.cacheWrite);
  return { tokens, cost: nonNeg(u.cost?.total) };
}

export interface EntrySql {
  seq: number;
  entry_id: string;
  entry: string;
  command_key: string | null;
  origin: string | null;
  intent: string | null;
  tool_duration_ms: number | null;
}

export const ENTRY_SELECT = "SELECT seq, entry_id, entry, command_key, origin, intent, tool_duration_ms FROM entries";

export const toEntryRow = (row: EntrySql): EntryRow => ({
  seq: row.seq,
  entryId: row.entry_id,
  entry: JSON.parse(row.entry),
  ...(row.command_key ? { commandKey: row.command_key } : {}),
  ...(row.origin ? { origin: row.origin as InputOrigin } : {}),
  ...(row.intent ? { intent: row.intent as InputIntent } : {}),
  ...(typeof row.tool_duration_ms === "number" ? { toolDurationMs: row.tool_duration_ms } : {}),
  rawBytes: Buffer.byteLength(row.entry),
});

export interface CommandMetaRow {
  readonly key: string;
  readonly origin: InputOrigin | null;
  readonly intent: InputIntent | null;
  readonly details: InputDetails | undefined;
  readonly runId: string | null;
  readonly disposition: string | null;
  /** Clean user message stored in `commands.command` (unique source of truth for command-bound user entries). */
  readonly commandMessage?: string;
  readonly quote?: MessageQuote;
}

export function parseInputDetails(raw: string | null | undefined): InputDetails | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) && typeof (parsed as { kind?: unknown }).kind === "string"
      ? (parsed as InputDetails)
      : undefined;
  } catch {
    return undefined;
  }
}

export const CONVERSATION_SELECT =
  "SELECT id, kind, cwd, title, session_file, user_id, origin, owner_conversation, follow_up, created_at, project, branch, base, status, error, extra_dirs, workspaces, session_dir, port, model, thinking, unread, first_message, first_attachments, first_unsent, last_activity_at, last_preview, done_at FROM conversations";
export const decodeFirstFiles = (raw: string | null): FileObject[] | undefined => (raw ? (JSON.parse(raw) as FileObject[]) : undefined);
export const DAY_FMT = new Intl.DateTimeFormat("sv-SE");
/** The local calendar day, for daily usage. */
export const today = () => DAY_FMT.format(new Date());
/** The local day an entry was stored by Pi (projection can lag, e.g. recovered after midnight). */
export const dayOf = (timestamp: string | undefined) => {
  const at = timestamp ? new Date(timestamp) : new Date();
  return Number.isNaN(at.getTime()) ? today() : DAY_FMT.format(at);
};

export interface ConversationSql {
  id: string;
  kind: Kind;
  cwd: string;
  title: string;
  session_file: string | null;
  user_id: string;
  origin: Origin;
  owner_conversation: string;
  follow_up: number;
  created_at: number;
  project: string | null;
  branch: string | null;
  base: string | null;
  status: SetupStatus;
  error: string | null;
  extra_dirs: string | null;
  workspaces: string | null;
  session_dir: string | null;
  port: number | null;
  model: string | null;
  thinking: string | null;
  unread: number;
  first_message: string | null;
  first_attachments: string | null;
  first_unsent: number;
  last_activity_at: number | null;
  last_preview: string | null;
  done_at: number | null;
}

export const toConversation = (row: ConversationSql): ConversationRow => ({
  id: row.id,
  kind: row.kind,
  cwd: row.cwd,
  title: row.title,
  sessionFile: row.session_file,
  userId: row.user_id,
  origin: row.origin,
  ownerConversation: row.owner_conversation,
  followUp: row.follow_up === 1,
  createdAt: row.created_at,
  project: row.project,
  branch: row.branch,
  base: row.base,
  status: row.status,
  error: row.error,
  extraDirs: row.extra_dirs ? (JSON.parse(row.extra_dirs) as string[]) : [],
  workspaces: row.workspaces ? (JSON.parse(row.workspaces) as SessionWorkspace[]) : [],
  sessionDir: row.session_dir,
  port: row.port,
  model: row.model,
  thinking: row.thinking,
  unread: row.unread === 1,
  firstMessage: row.first_unsent === 1 ? row.first_message : null,
  firstFiles: row.first_unsent === 1 ? decodeFirstFiles(row.first_attachments) : undefined,
  lastActivityAt: row.last_activity_at,
  lastPreview: row.last_preview,
  doneAt: row.done_at,
});

export function normalizeToolDurationMs(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 && raw <= 86_400_000 ? Math.round(raw) : undefined;
}

const CUSTOM_INTENTS: Readonly<Record<string, InputIntent>> = {
  "gooko-notes": "notes_wake",
  "gooko-job": "job",
  "gooko-pr-follow": "pr_follow",
  "gooko-greet": "greet",
};

export function resolveEntryOriginIntent(
  role: string | null,
  entryType: string | null,
  customType: string | null,
  origin: InputOrigin | null,
  intent: InputIntent | null,
): { readonly origin: InputOrigin | null; readonly intent: InputIntent | null } {
  if (role === "user") return { origin: origin ?? "owner", intent: intent ?? "chat" };
  if (entryType === "custom_message" && !origin && !intent && customType && CUSTOM_INTENTS[customType]) {
    return { origin: "system", intent: CUSTOM_INTENTS[customType]! };
  }
  return { origin, intent };
}
