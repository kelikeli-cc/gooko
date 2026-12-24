// One tool call as a step of the process: a verb the apps word (running and done), what it acted on, and the kind of
// work it is while it runs. Worked out once, on the server, from the call's whole arguments (the apps get them cut),
// and sent with the call as its `step` (src/protocol.ts). test/tool-summary.test.ts runs test/fixtures/tool-steps.json
// over it; the apps only word a step (apps/desktop/src/components/stepWords.ts, apps/ios/Gooko/Store/ToolStepLabel.swift).

import { describeGookoTool, describeMcp, mcpTitle, readableTarget } from "./gooko-steps.ts";
import { cut, safeSlice } from "./message-format.ts";
import { describeShell, primaryShellCommand, type ShellRisk, shellRisks, shortPath } from "./shell-steps.ts";

export type { ShellRisk };

export type RunningToolActivity =
  | "git"
  | "github"
  | "test"
  | "build"
  | "network"
  | "script"
  | "search"
  | "research"
  | "read"
  | "browse"
  | "edit"
  | "command"
  | "browser"
  | "computer"
  | "web"
  | "session"
  | "schedule"
  | "task"
  | "skill"
  | "config"
  | "notify"
  | "ask"
  | "generic";

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value) return undefined;
  if (typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function firstLine(text: string, maxLen = 120): string {
  const line = text
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find(Boolean);
  if (!line) return "";
  const compact = line.replace(/\s+/g, " ");
  return compact.length > maxLen ? `${safeSlice(compact, 0, maxLen - 1)}…` : compact;
}

function stringField(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return undefined;
}

const NAMED_FIELDS = [
  "summary",
  "title",
  "subject",
  "task",
  "prompt",
  "question",
  "name",
  "key",
  "issueKey",
  "issue_key",
  "pageId",
  "page_id",
  "jql",
  "repo",
  "branch",
  "message",
  "text",
];
const OPAQUE_FIELD = /(id|uuid|token|secret|password|authorization|key|cursor)$/i;

/** Extracts a single quiet summary line from tool arguments so TurnProcess rows show what ran instead of empty labels. */
export function summarizeToolCall(name: string, args: unknown): string | undefined {
  const record = asRecord(args);
  if (!record) {
    if (typeof args === "string" && args.trim()) return firstLine(args);
    return undefined;
  }

  const lower = name.toLowerCase();
  const cmd = stringField(record, ["command", "cmd", "script"]);
  if (cmd) return firstLine(cmd);

  const path = stringField(record, ["path", "file_path", "filePath", "file", "target", "dir", "directory", "cwd"]);
  const pattern = stringField(record, ["pattern", "query", "q", "regex", "glob"]);

  if (pattern && path) return `${firstLine(pattern, 64)} · ${shortPath(path)}`;
  if (pattern) return firstLine(pattern);
  if (path) {
    const offset = typeof record.offset === "number" ? record.offset : typeof record.start_line === "number" ? record.start_line : undefined;
    const limit = typeof record.limit === "number" ? record.limit : undefined;
    const label = lower === "ls" ? path : shortPath(path);
    if (offset != null && limit != null) return limit >= 1 ? `${label}:${offset}-${offset + limit - 1}` : `${label}:${offset}`;
    if (offset != null) return `${label}:${offset}`;
    return label;
  }

  const url = stringField(record, ["url", "href", "uri"]);
  if (url) return firstLine(url);

  const named = stringField(record, NAMED_FIELDS);
  if (named) return firstLine(named);

  // Fall back to the first string field that is not an identifier or a credential, so MCP tools still show useful context.
  for (const key of Object.keys(record).sort()) {
    const val = record[key];
    if (typeof val === "string" && val.trim() && !OPAQUE_FIELD.test(key)) return firstLine(val, 96);
  }
  return undefined;
}

const SESSION_TOOLS = new Set([
  "list_sessions",
  "get_session_digest",
  "create_session",
  "add_session_worktree",
  "send_to_session",
  "stop_session",
  "archive_session",
  "list_assistants",
  "get_assistant_digest",
  "send_to_assistant",
  "send_to_member",
]);

const SCHEDULE_TOOLS = new Set(["list_schedules", "save_schedule", "delete_schedule", "run_schedule"]);
const TASK_TOOLS = new Set(["list_tasks", "save_task", "update_task", "close_task", "archive_task", "suggest_task", "dismiss_suggestion"]);
const SKILL_TOOLS = new Set(["save_skill", "delete_skill"]);
const CONFIG_TOOLS = new Set([
  "save_user_context",
  "save_assistant",
  "delete_assistant",
  "get_project",
  "note_project",
  "save_project",
  "remove_project",
  "save_action",
  "delete_action",
]);

function classifyShellActivity(command: string): RunningToolActivity {
  const normalized = primaryShellCommand(command);
  if (!normalized) return "command";
  const parts = normalized.split(/\s+/).map((p) => p.toLowerCase());
  const head = parts[0];
  if (!head) return "command";
  const slashIdx = head.lastIndexOf("/");
  const cmd = slashIdx >= 0 ? head.slice(slashIdx + 1) : head;
  const rest = parts.slice(1);
  const fullLower = parts.join(" ");

  if (cmd === "git") return "git";
  if (cmd === "gh") return "github";
  if (cmd === "pytest" || cmd === "vitest" || cmd === "jest" || cmd === "playwright") return "test";
  if (cmd === "xcodebuild") {
    return rest.includes("test") || rest.includes("test-without-building") ? "test" : "build";
  }
  if (cmd === "swift" || cmd === "cargo" || cmd === "go") {
    if (rest[0] === "test") return "test";
    if (rest[0] === "build" || rest[0] === "run") return "build";
  }
  if (cmd === "pnpm" || cmd === "npm" || cmd === "yarn" || cmd === "bun") {
    if (rest.some((p) => p === "test" || p === "verify" || p === "check" || p === "lint" || p.startsWith("test:"))) return "test";
    if (rest.some((p) => p === "build" || p === "install" || p === "ci" || p === "typecheck" || p.startsWith("build:"))) return "build";
  }
  if (cmd === "node" && (rest.includes("--test") || fullLower.includes(" test"))) return "test";
  if (cmd === "tsc" || cmd === "vite" || cmd === "make" || cmd === "cmake") return "build";
  if (
    cmd === "rg" ||
    cmd === "grep" ||
    cmd === "egrep" ||
    cmd === "fgrep" ||
    cmd === "ag" ||
    cmd === "ack" ||
    cmd === "fd" ||
    cmd === "find" ||
    cmd === "mdfind"
  ) {
    return "search";
  }
  if (cmd === "ls" || cmd === "tree" || cmd === "pwd") return "browse";
  if (cmd === "cat" || cmd === "head" || cmd === "tail" || cmd === "stat" || cmd === "wc" || cmd === "file" || cmd === "du" || cmd === "df" || cmd === "less") {
    return "read";
  }
  if (cmd === "sed") return rest.some((p) => p === "-i" || p.startsWith("-i")) ? "edit" : "read";
  if (cmd === "curl" || cmd === "wget" || cmd === "http" || cmd === "ssh" || cmd === "scp" || cmd === "rsync") return "network";
  if (
    cmd.startsWith("python") ||
    cmd === "node" ||
    cmd === "tsx" ||
    cmd === "ruby" ||
    cmd === "jq" ||
    cmd === "sqlite3" ||
    cmd === "awk" ||
    cmd === "perl" ||
    head.startsWith("./")
  ) {
    return "script";
  }
  return "command";
}

/** A tool that works on another computer (extensions/machine-tools.ts) does what the local one of its name does. */
const localTool = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/^machine_/, "");

/** Maps a running tool call (name + args) to a human-friendly live activity instead of raw technical names like "bash". */
export function classifyRunningToolActivity(name: string, args: unknown): RunningToolActivity {
  const lower = localTool(name);
  const extractCmd = () => {
    const record = asRecord(args);
    if (record) return stringField(record, ["command", "cmd", "script"]) ?? "";
    return typeof args === "string" ? args : "";
  };

  if (
    lower === "bash" ||
    lower === "shell" ||
    lower === "exec" ||
    lower === "run_with_secrets" ||
    lower.endsWith("_bash") ||
    lower.includes("command") ||
    lower.includes("terminal")
  ) {
    return classifyShellActivity(extractCmd());
  }
  if (lower === "read") return "read";
  if (lower === "ls" || lower === "browse_folders") return "browse";
  if (lower === "edit" || lower === "write" || lower === "copy") return "edit";
  if (lower === "subagent") return "research";
  if (lower === "grep" || lower === "find" || lower === "glob") return "search";
  if (lower === "ask_user" || lower === "request_secret") return "ask";
  if (lower === "notify_owner" || lower === "report_routine_issue" || lower === "mark_time_sensitive") return "notify";
  if (SESSION_TOOLS.has(lower)) return "session";
  if (SCHEDULE_TOOLS.has(lower)) return "schedule";
  if (TASK_TOOLS.has(lower)) return "task";
  if (SKILL_TOOLS.has(lower)) return "skill";
  if (CONFIG_TOOLS.has(lower)) return "config";
  if (lower.includes("browser")) return "browser";
  if (lower.includes("computer")) return "computer";
  if (lower.includes("write_") || lower.includes("edit_") || lower.includes("replace") || lower.includes("patch")) return "edit";
  if (lower.includes("search")) return "search";
  if (lower.includes("web") || lower.includes("fetch") || lower.includes("http") || lower.includes("url")) return "web";
  if (lower.includes("read_") || lower.includes("file")) return "read";
  if (lower.includes("list_")) return "browse";
  return "generic";
}

/** What one step did, as a verb the interface words (running and done) plus a target. `say` shows the target alone. */
export type StepVerb =
  | "say"
  | "read"
  | "search"
  | "list"
  | "edit"
  | "write"
  | "run"
  | "script"
  | "findTool"
  | "listSessions"
  | "checkSession"
  | "createSession"
  | "addWorktree"
  | "messageSession"
  | "stopSession"
  | "archiveSession"
  | "listAssistants"
  | "requestUpdate"
  | "followPr"
  | "unfollowPr"
  | "checkAssistant"
  | "messageAssistant"
  | "messageMember"
  | "recall"
  | "research"
  | "designAvatars"
  | "setIdentity"
  | "setAvatar"
  | "saveAssistant"
  | "deleteAssistant"
  | "listTasks"
  | "saveTask"
  | "closeTask"
  | "archiveTask"
  | "suggestTask"
  | "dismissSuggestion"
  | "listRoutines"
  | "saveRoutine"
  | "deleteRoutine"
  | "runRoutine"
  | "startJob"
  | "checkJobs"
  | "waitJobs"
  | "stopJob"
  | "checkRuns"
  | "checkRun"
  | "notify"
  | "markTimeSensitive"
  | "ask"
  | "checkProject"
  | "updateProject"
  | "saveProject"
  | "removeProject"
  | "browseFolder"
  | "saveAction"
  | "deleteAction"
  | "saveSkill"
  | "deleteSkill"
  | "updateUserContext"
  | "requestSecret"
  | "listSecrets"
  | "listMcp"
  | "saveMcp"
  | "removeMcp"
  | "listReminders"
  | "saveReminder"
  | "deleteReminder"
  | "listEvents"
  | "saveEvent"
  | "deleteEvent"
  | "listShortcuts"
  | "runShortcut"
  | "browser"
  | "computer"
  | "listActions"
  | "mcp"
  | "tool";

/** What a target's id names: the client shows the name it knows (a session's title…) and falls back to the id. */
export type StepRef = "session" | "assistant" | "project" | "routine";

/** Adjacent steps of the same group are shown as one row. Commands, edits and failures never merge. */
export type StepGroup = "read" | "search" | "list";

export interface ToolStepLabel {
  readonly verb: StepVerb;
  readonly target?: string;
  /** The target is an id of this kind. */
  readonly ref?: StepRef;
  /** The target is a name or a query, shown in quotes. */
  readonly quote?: boolean;
  /** Said before the target: an MCP server and what of it ("Slack · channels"), or an unknown tool's name. */
  readonly subject?: string;
  readonly group?: StepGroup;
  /** Preparation the owner need not see once it worked: looking up a tool. */
  readonly minor?: boolean;
  /** What a described command does that a description must not hide (deleting, pushing, ending processes). */
  readonly risks?: readonly ShellRisk[];
}

const SHELL_NAMES = new Set(["bash", "shell", "exec", "powershell", "run_with_secrets"]);

/** One quiet line for a tool call: a verb and what it acted on, with the raw command left for the expanded view. */
export function describeToolStep(name: string, args: unknown): ToolStepLabel {
  const lower = name.trim().toLowerCase();
  const record = asRecord(args);
  const path = record ? stringField(record, ["path", "file_path", "filePath", "file", "dir", "directory"]) : undefined;

  if (lower.startsWith("machine_") && record) return describeMachineStep(lower, record);
  if (SHELL_NAMES.has(lower) || lower.endsWith("_bash")) {
    const command = record ? (stringField(record, ["command", "cmd", "script"]) ?? "") : typeof args === "string" ? args : "";
    const said = record ? stringField(record, ["description"]) : undefined;
    if (!said) return describeShell(command);
    // A description never hides a command that deletes, pushes or kills: said in words, the command in the details.
    const risks = shellRisks(command);
    return { verb: "say", target: firstLine(said, 96), ...(risks.length ? { risks } : {}) };
  }
  if (lower === "codemode") {
    const source = typeof args === "string" ? args : record ? (stringField(record, ["code", "script", "source", "input"]) ?? "") : "";
    const called = [...new Set([...source.matchAll(/\btools\.([A-Za-z0-9_$]+)\s*\(/g)].map((match) => mcpTitle(match[1]!) ?? match[1]!))];
    if (called.length === 0) return { verb: "script" };
    return { verb: "script", target: cut(called.slice(0, 3).join("、") + (called.length > 3 ? ` +${called.length - 3}` : ""), 96) };
  }
  if (lower === "tool_search") {
    const query = record ? stringField(record, ["query", "q", "pattern", "name"]) : undefined;
    return { verb: "findTool", ...(query ? { target: query } : {}), minor: true };
  }
  if (lower === "read") return { verb: "read", target: summarizeToolCall(name, args), group: "read" };
  if (lower === "ls") return { verb: "list", target: path ? shortPath(path) : ".", group: "list" };
  if (lower === "grep" || lower === "find" || lower === "glob") return { verb: "search", target: summarizeToolCall(name, args), group: "search" };
  if (lower === "edit") return { verb: "edit", target: path ? shortPath(path) : undefined };
  if (lower === "write") return { verb: "write", target: path ? shortPath(path) : undefined };

  if (lower === "start_job") {
    // Its description does not hide what the command deletes, pushes or kills, as with bash.
    const label = describeGookoTool(lower, record)!;
    const risks = shellRisks(record ? (stringField(record, ["command"]) ?? "") : "");
    return risks.length ? { ...label, risks } : label;
  }
  // With no questions it takes its cards back: nothing was asked.
  if (lower === "ask_user" && Array.isArray(record?.questions) && record.questions.length === 0) return { verb: "ask", minor: true };
  if (lower === "job_status" && Number(record?.wait_seconds) > 0) return { verb: "waitJobs" };
  return describeGookoTool(lower, record) ?? describeMcp(name.trim(), record) ?? { verb: "tool", subject: name.trim(), ...readableTarget(record) };
}

/** The step of the local tool, with the computer it is on said first. It joins no group: that would hide where it was. */
function describeMachineStep(name: string, record: Record<string, unknown>): ToolStepLabel {
  const machine = stringField(record, ["machine"]) ?? "?";
  if (name === "machine_copy") {
    const [from, to] = ["source", "destination"].map((key) => shortPath(stringField(record, [key]) ?? "?"));
    return { verb: "say", target: record.direction === "from_machine" ? `${machine}: ${from} → ${to}` : `${from} → ${machine}: ${to}` };
  }
  const { group: _group, target, ...label } = describeToolStep(localTool(name), record);
  return { ...label, target: target ? `${machine}: ${target}` : machine };
}

/** A step as it goes to the apps with its tool call: the label, and what kind of work it is while it runs. */
export interface ToolStep extends ToolStepLabel {
  /** Said over a closed process block while this call runs alone ("Running tests…"). */
  readonly activity: RunningToolActivity;
}

/** The longest target or subject sent: the apps show 60 characters of a target, and a merged row a few of them. */
const MAX_STEP_TEXT = 240;

/** The step of one tool call, from its name and its whole arguments. Never throws: arguments come from the model. */
export function toolStepOf(name: string, args: unknown): ToolStep {
  let label: ToolStepLabel;
  let activity: RunningToolActivity;
  try {
    label = describeToolStep(name, args);
    activity = classifyRunningToolActivity(name, args);
  } catch {
    label = { verb: "tool", subject: name.trim() };
    activity = "generic";
  }
  return {
    verb: label.verb,
    ...(label.target ? { target: cut(label.target, MAX_STEP_TEXT) } : {}),
    ...(label.ref ? { ref: label.ref } : {}),
    ...(label.quote ? { quote: true } : {}),
    ...(label.subject ? { subject: cut(label.subject, MAX_STEP_TEXT) } : {}),
    ...(label.group ? { group: label.group } : {}),
    ...(label.minor ? { minor: true } : {}),
    ...(label.risks?.length ? { risks: label.risks } : {}),
    activity,
  };
}
