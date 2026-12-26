// Gooko's own tools and turn hooks, in every agent it starts (src/agent/worker.ts). They ask the server over host.ts.

import { existsSync, readFileSync, statSync } from "node:fs";
import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { type BridgeAudience, bridgeTools } from "../src/shared/bridge-methods.ts";
import { MEMORY_WORTH } from "../src/shared/memory-notes.ts";
import { createAvatarTools } from "./avatar-tools.ts";
import { formatBridgeJson, isFailedBridgeDetails, markBridgeDetails, serializeBridgeJson } from "./bridge-format.ts";
import {
  type ClientContextSnapshot,
  clientSignature,
  delegatedFollowUpLine,
  formatClientContext,
  lastClientSignature,
  replyLanguageLine,
} from "./client-context.ts";
import { registerDescribedBash } from "./described-bash.ts";
import { confineToCwd } from "./dream-guard.ts";
import { hintAtHistory, lastOf } from "./history-hint.ts";
import { host } from "./host.ts";
import { createJobTools, tellEndedJobs } from "./job-tools.ts";
import { stopLeakedToolCalls } from "./leaked-tool-call.ts";
import { compactAfterRuns, setupLongTermMemory, thresholds } from "./long-term-memory.ts";
import { createMacAppTools } from "./mac-app-tools.ts";
import { createMachineTools, type KnownMachine } from "./machine-tools.ts";
import { registerMcpLoadout } from "./mcp-loadout.ts";
import { createMcpTools } from "./mcp-tools.ts";
import { type HandedNotes, idleNotesMessage, readNotesOnOwnerTurns } from "./notes-delivery.ts";
import { createPersonTools } from "./person-tools.ts";
import { createPrFollowTools } from "./pr-follow-tools.ts";
import { registerPreamble } from "./preamble.ts";
import { createNoteProjectTool } from "./project-notes.ts";
import { createRoutineTools, TIME_SENSITIVE_RULE } from "./routine-tools.ts";
import { createSecretTools } from "./secret-tools.ts";
import { applyWorkspaceContext, setupSessionWorkspaces, type WorkspaceContextReply } from "./session-workspaces.ts";
import { settleCheck } from "./settle-check.ts";
import { refreshSkills, skillDirs, skillsOff } from "./skill-precedence.ts";
import { setupSubagent } from "./subagent/index.ts";
import { createTaskTools } from "./task-tools.ts";
import { createWrapUpTool } from "./wrap-up-tool.ts";

/** Said when it matters, with the result, not in the tool's description, which every request carries. */
const ASKED_NEXT =
  "The card is open. Go on with what does not depend on the answer; leave alone what does, and never act on a guess of it. " +
  "The answer comes as a message. If your person settles it in a message of their own instead, take it back: call `ask_user` with an empty `questions` list. That closes every open card, so ask again what is still open. " +
  "When only work that depends on it is left, end your turn: say what is done and what waits for the answer.";

const askUserTool = defineTool({
  name: "ask_user",
  label: "Ask your person",
  // Only the model calls it, never a codemode script: the apps find its card in the transcript's tool calls, where a
  // script's calls never are (Pi: `model-only` is for tools that ask the user).
  exposure: "model-only",
  description:
    "Show 1–4 decision or confirmation cards above your person's composer (numbered choices, optional recommended tag, multi-select, key-value facts, plus built-in custom-input and skip controls). " +
    "Use it only for genuine ambiguity, a meaningful trade-off, or an explicit confirmation with 2–5 distinct choices—never for trivial questions or facts you can inspect yourself. " +
    "Keep `question` to one short, direct sentence (the decision itself; do not repeat `header` or write 'multi-select', which the UI labels automatically). " +
    "Put what they need to decide in the card itself: background, risks, or constraints (1–2 short sentences) in `context` or structured `facts`, each option's consequence in its `description`. Text you write before calling it may reach them only as a short summary; when the decision needs more explanation than the card holds, end your turn with that explanation and the question as your message instead of calling `ask_user`. " +
    "Never include 'Other' or 'Skip' as options. Call it alone, and write nothing after it in that message: no repeat of the options, no pointer to the card. " +
    "Your person may answer hours later. When part of the work does not depend on the answer, ask as soon as the question is clear and set `keepWorking`: you get `asked` at once and go on with that part. " +
    "Without it the call waits: with `answered`, go on with what was chosen; with `superseded`, your person wrote instead, so read their message; with `awaiting_owner_response`, end your turn right away without writing anything (the card stays, and the answer comes as a new message).",
  parameters: Type.Object({
    keepWorking: Type.Optional(
      Type.Boolean({ description: "true: go on now with the work that does not depend on the answer (default: wait for it, when everything left does)" }),
    ),
    questions: Type.Array(
      Type.Object({
        header: Type.Optional(Type.String({ description: "Short topic label (<= 24 chars), distinct from question" })),
        question: Type.String({ description: "One short, direct question (the decision itself)" }),
        context: Type.Optional(Type.String({ description: "Optional 1–2 short sentences of background, risk, or constraint shown under the question" })),
        kind: Type.Optional(
          Type.Union([Type.Literal("decision"), Type.Literal("approval")], {
            description: "decision (default), or approval for approve/decline",
          }),
        ),
        multiSelect: Type.Optional(Type.Boolean({ description: "Several options may be chosen (default false; labeled automatically)" })),
        facts: Type.Optional(
          Type.Array(
            Type.Object({
              label: Type.String({ description: "Short key (<= 16 chars)" }),
              value: Type.String({ description: "Concise value" }),
            }),
            { description: "1–3 key-value facts shown above the options (for approval or structured trade-offs)" },
          ),
        ),
        options: Type.Optional(
          Type.Array(
            Type.Object({
              label: Type.String({ description: "Short, mutually exclusive option title (never 'Other' or 'Skip')" }),
              description: Type.Optional(Type.String({ description: "Short one-line trade-off or consequence note" })),
              recommended: Type.Optional(Type.Boolean({ description: "At most one; place it first when set" })),
            }),
            { description: "2–5 choices for a decision (omit for approval)" },
          ),
        ),
      }),
      { maxItems: 4 },
    ),
  }),
  async execute(id, params, signal) {
    const raw = params.questions ?? [];
    if (raw.length > 4) return json({ ok: false, error: "ask_user takes at most 4 questions." });
    const invalid: number[] = [];
    for (let i = 0; i < raw.length; i++) {
      const q = raw[i];
      const hasText = typeof q?.question === "string" && q.question.trim().length > 0;
      const optionCount = Array.isArray(q?.options) ? q.options.filter((o) => o.label.trim()).length : 0;
      const validKind = q?.kind === "approval" || (optionCount >= 2 && optionCount <= 5);
      if (!hasText || !validKind) invalid.push(i + 1);
    }
    if (invalid.length > 0) {
      return json({
        ok: false,
        error: `Question(s) #${invalid.join(", #")} are invalid: each question needs non-empty text, and kind='decision' requires 2–5 non-empty options.`,
      });
    }
    try {
      const result = await host<Record<string, unknown>>("ask_user", { callId: id, questions: raw, keepWorking: params.keepWorking }, signal);
      if (signal?.aborted) return json({ ok: false, error: "stopped" });
      if (result?.ok !== true || typeof result.error === "string") {
        return json({ ok: false, error: typeof result?.error === "string" ? result.error : "no Gooko host" });
      }
      // Answered in the turn: the answers are the result, and the turn goes on.
      if (result.status === "answered") return json({ ok: true, status: "answered", answers: result.answers, ...(result.note ? { note: result.note } : {}) });
      if (result.status === "asked") return json({ ok: true, status: "asked", next: ASKED_NEXT });
      if (result.status === "withdrawn") return json({ ok: true, status: "withdrawn", cards: result.cards });
      // Written past (the person's message comes next) or not answered in time: the turn ends here. Unanswered, it may also
      // rest on this call (`waits`, src/agent/tool-calls.ts): this is then the result only if something else comes first.
      const status = result.status === "superseded" ? "superseded" : "awaiting_owner_response";
      const questionCount = typeof result.questionCount === "number" ? result.questionCount : raw.length;
      return { ...json({ ok: true, status, questionCount }), terminate: true, ...(status === "superseded" ? {} : { waits: true }) };
    } catch (error) {
      return json({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  },
});

const requestUpdateTool = defineTool({
  name: "request_update",
  label: "Request server update",
  // Asks the person: the model's own call, not a script's.
  exposure: "model-only",
  description:
    "Ask your person to update the running Gooko server. A server run from a git checkout moves to the newest commit of the branch that checkout tracks; a server the Gooko app installed moves to the copy of the server inside the Gooko app on this Mac (a newer app brings a newer server); the server's own package moves to the newest release. " +
    "This only shows them a confirmation card with the current and target release; the update runs after they confirm it there, never from a command. " +
    "Use it when they ask to update Gooko itself. After calling it, end your turn; you get a note with the outcome after the restart.",
  parameters: Type.Object({}),
  async execute() {
    try {
      const result = await host<Record<string, unknown>>("request_update", {});
      if (!result) return json({ ok: false, error: "no Gooko host" });
      // The server refused (local changes, nothing to restart it, an update already running): no card was shown.
      if (typeof result.error === "string" || typeof result.request !== "string") {
        if (!result.upToDate) return json({ ok: false, error: result.error ?? "the server did not open an update request" });
      }
      if (result.upToDate) return json({ ok: true, status: "up_to_date", commit: result.commit });
      return {
        ...json({
          ok: true,
          status: "awaiting_owner_confirmation",
          ...result,
        }),
        terminate: true,
      };
    } catch (error) {
      return json({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  },
});

const markTimeSensitiveTool = defineTool({
  name: "mark_time_sensitive",
  label: "Mark time-sensitive",
  // The model's own judgment, said in its reason: not a script's.
  exposure: "model-only",
  description: `Make the notification of your reply this turn time-sensitive: it sounds even in your person's quiet hours and reaches their phone at once, even while they are at their Mac. ${TIME_SENSITIVE_RULE} Not when your person wrote to you this turn: they are right here. Call it before your reply, then write the reply as usual.`,
  parameters: Type.Object({
    reason: Type.String({ description: "One sentence on what happens if this waits until your person next looks; shown to them" }),
  }),
  async execute(_id, params) {
    return json(await host("mark_time_sensitive", params));
  },
});

const json = (value: unknown) => formatBridgeJson(value);
const secretTools = createSecretTools(host, json);
const mcpTools = createMcpTools(host, json);
const routineTools = createRoutineTools(host, json);

const macAppTools = createMacAppTools(host, json);
const taskTools = createTaskTools(host, json);

const MAX_INLINE_IMAGE_BYTES = 5 * 1024 * 1024;

/** Formats a host automation tool result, attaching a native image block when a screenshot file fits within the inline cap. */
function mediaResult(value: unknown) {
  const details = markBridgeDetails(value);
  const obj = details && typeof details === "object" ? (details as { imagePath?: unknown; mimeType?: unknown }) : undefined;
  const content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] = [
    { type: "text", text: serializeBridgeJson(details) },
  ];
  if (typeof obj?.imagePath === "string" && existsSync(obj.imagePath)) {
    try {
      const stat = statSync(obj.imagePath);
      if (stat.isFile() && stat.size > 0 && stat.size <= MAX_INLINE_IMAGE_BYTES) {
        const data = readFileSync(obj.imagePath).toString("base64");
        const mimeType = obj.mimeType === "image/jpeg" ? "image/jpeg" : "image/png";
        content.push({ type: "image", data, mimeType });
      }
    } catch {}
  }
  return { content, details };
}

const browserTools = [
  defineTool({
    name: "browser_list_tools",
    label: "Browser tools",
    description:
      "Discover tools for your person's own managed Chrome on the host computer (their profile: website logins/cookies kept across sessions). Call with `names` to fetch exact parameter schemas for only the tools you need.",
    parameters: Type.Object({
      names: Type.Optional(Type.Array(Type.String(), { description: "Optional tool names to inspect schemas for" })),
    }),
    async execute(_id, params) {
      return json(await host("browser_list_tools", params));
    },
  }),
  defineTool({
    name: "browser_call",
    label: "Browser action",
    description:
      "Invoke a tool on your person's own managed Chrome on the host computer (tabs, open, snapshot, screenshot, click, type, pointer, select, dialog, upload, download, motion, release_lease). Call browser_list_tools for parameter schemas; use open({ url, snapshot: true }) or snapshot({ screenshot: true }) to read page state in the same call.",
    parameters: Type.Object({
      name: Type.String({ description: "Tool name from browser_list_tools" }),
      args: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "Tool arguments object" })),
    }),
    async execute(_id, params) {
      return mediaResult(await host("browser_call", { name: params.name, args: params.args ?? {} }));
    },
  }),
];

const computerTools = [
  defineTool({
    name: "computer_list_tools",
    label: "Computer tools",
    description:
      "Discover local desktop control tools via host-managed CuaDriver (the only entry for GUI input on the host computer, which everyone on this Gooko shares: calls wait in turn; do not substitute osascript keystrokes, cliclick, or CGEvent scripts). Pass `names` to retrieve schemas for only the tools you need.",
    parameters: Type.Object({
      names: Type.Optional(Type.Array(Type.String(), { description: "Optional tool names to inspect schemas for" })),
    }),
    async execute(_id, params) {
      return json(await host("computer_list_tools", params));
    },
  }),
  defineTool({
    name: "computer_call",
    label: "Computer action",
    description:
      "Invoke a host-managed CuaDriver desktop tool on the host computer (list_windows, get_window_state: a window's accessibility tree and screenshot, get_desktop_state: a screenshot of the whole screen, run_steps, agent_display, set_window_frame, start_recording, stop_recording, click, set_value, type_text, hotkey, scroll, etc.). Prefer `run_steps` with native `observe: {}` for multi-step UI sequences, and `agent_display` + `set_window_frame` to run desktop apps on a 1:1 virtual display without disturbing the main screen.",
    parameters: Type.Object({
      name: Type.String({ description: "Tool name from computer_list_tools" }),
      args: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "Tool arguments object" })),
    }),
    async execute(_id, params) {
      return mediaResult(await host("computer_call", { name: params.name, args: params.args ?? {} }));
    },
  }),
];

const listSessionsTool = defineTool({
  name: "list_sessions",
  label: "List sessions",
  description: "List open sessions with their project, branch, setup state and whether they are running.",
  parameters: Type.Object({}),
  async execute() {
    return json(await host("list_sessions", {}));
  },
});

const getSessionDigestTool = defineTool({
  name: "get_session_digest",
  label: "Session digest",
  description:
    "One session in detail: setup state, running, git facts (branch, changes, ahead/behind base, pull request) and its last reply. An archived session too, without git facts.",
  parameters: Type.Object({ session: Type.String({ description: "Session id from list_sessions or create_session" }) }),
  async execute(_id, params) {
    return json(await host("session_digest", params));
  },
});

const getProjectTool = defineTool({
  name: "get_project",
  label: "Get project settings",
  description:
    "Read a project's full settings: Git/worktree defaults, each source folder's copyFiles patterns and setup/archive scripts (with sharedWith when a script file is used elsewhere), the start script, env variables, instructions, and project notes metadata.",
  parameters: Type.Object({
    project: Type.String({ description: "Project id (see <gooko-projects>)" }),
  }),
  async execute(_id, params) {
    return json(await host("get_project", params));
  },
});

// Session & project tools shared by main Gooko and specialist assistants that have `sessions: true`.
/** How many of the person's own messages go along with work handed out, word for word and with their files. */
const includeRecentMessages = Type.Integer({
  minimum: 0,
  maximum: 8,
  description:
    "How many of your person's latest messages in this conversation go along under your message, word for word with the files they attached (default: their message this turn; none when something else woke you). More when the request spans several messages (this one only says to go ahead) or points at an earlier screenshot or file; 0 when what they wrote is not about this work",
});

const sessionTools = [
  defineTool({
    name: "create_session",
    label: "Create session",
    description:
      "Open an isolated session (coding or non-coding research/testing) and send `message` as its first prompt; returns its id at once; the session is a task on your list, and to your person you call it a task (任务), never a session. In a git project it gets worktrees by the project's defaults (Primary; secondary folders stay attached as references) unless worktree=false or `folder_worktrees` gives the plan per repo. Omit `project` for a scratch folder (API evaluations, browser investigations, comparisons, or documents).",
    parameters: Type.Object({
      project: Type.Optional(Type.String({ description: "Project id (see <gooko-projects>); omit for a scratch folder" })),
      title: Type.String({
        description:
          "What the work is about in a few words, in the language you speak with your person, with its issue number when it has one. It is the task's name in their list, on its results and in what you tell them",
      }),
      slug: Type.Optional(
        Type.String({
          description: "The same in 2 to 5 English words, for the branch and folder: offline-maps-ok-1234. Always with a title that is not English",
        }),
      ),
      message: Type.String({
        description:
          "Self-contained first prompt: goal, constraints, what done means. Keep limits your person set without inventing extra limits on where to look or defaults they did not give. Say which parts are what your person asked for and which are your own guess or suggestion. What your person wrote this turn is attached under it word for word, with the files they attached, so brief the task rather than retelling them",
      }),
      include_recent_messages: Type.Optional(includeRecentMessages),
      worktree: Type.Optional(Type.Boolean({ description: "Own worktree (default: the project's setting)" })),
      base: Type.Optional(Type.String({ description: "Branch the primary worktree starts from (default: the project's base)" })),
      branch: Type.Optional(Type.String({ description: "Branch name for the primary worktree" })),
      folder_worktrees: Type.Optional(
        Type.Array(
          Type.Object({
            repo: Type.String({ description: "Absolute path of a git source folder of the project" }),
            worktree: Type.Optional(Type.Boolean({ description: "Give it a worktree (default true)" })),
            base: Type.Optional(Type.String({ description: "Its base branch" })),
            branch: Type.Optional(Type.String({ description: "Its branch name" })),
          }),
          { description: "Worktree and branch per folder, for multi-repo projects" },
        ),
      ),
      skip_setup: Type.Optional(Type.Boolean({ description: "Skip setup.sh for the new worktree" })),
      separate: Type.Optional(
        Type.Boolean({
          description:
            "In a project: this is a goal of its own, apart from your open tasks there. Look first with list_tasks and that project (once a turn is enough), and carry one of them on with send_to_session when it is the same work. Left out where you have open tasks, the call is refused once with the list",
        }),
      ),
      suggestion: Type.Optional(
        Type.String({ description: "Id of the waiting suggestion this starts on (list_tasks with `suggestions`), when your person asked for that one" }),
      ),
      extra_dirs: Type.Optional(Type.Array(Type.String(), { description: "More project ids or folders to attach" })),
      follow_up_on_complete: Type.Optional(
        Type.Boolean({
          description: "Wake this conversation with the result when the session stops (default false; true when you will review or build on it)",
        }),
      ),
    }),
    async execute(_id, params) {
      return json(await host("create_session", params));
    },
  }),
  listSessionsTool,
  getSessionDigestTool,
  defineTool({
    name: "send_to_session",
    label: "Message session",
    description:
      "Send a message to a session. Default: a new prompt (queued after its current run if it is busy). mode=steer: delivered into the run in progress. A finished one is carried on in the same conversation, its folder set up again if it was put away; only when your person asked for more of it.",
    parameters: Type.Object({
      session: Type.String({ description: "Session id from list_sessions or create_session" }),
      message: Type.String({
        description:
          "Prompt or steering instruction for the session. Say which parts are what your person asked for and which are your own guess or suggestion",
      }),
      include_recent_messages: Type.Optional(includeRecentMessages),
      mode: Type.Optional(
        Type.Union([Type.Literal("prompt"), Type.Literal("steer")], {
          description: "prompt (default): queue a new turn; steer: inject into the running turn",
        }),
      ),
      follow_up_on_complete: Type.Optional(
        Type.Boolean({
          description:
            "Wake this conversation when this delegated run settles (default: true; resets automatically after completion so future chats with your person do not wake you; pass false to send without wake-up)",
        }),
      ),
      only_if_running: Type.Optional(
        Type.Boolean({
          description:
            "When true, only send if the session is currently running a turn; otherwise return { sent: false, reason: 'not_running' } without starting a new turn",
        }),
      ),
    }),
    async execute(_id, params) {
      return json(await host("send_to_session", params));
    },
  }),
  defineTool({
    name: "stop_session",
    label: "Stop session",
    description:
      "Stop a running session (abort its active turn). Use when your person asks to stop or cancel a session. Refuses if your person is directly driving the current turn unless force=true.",
    parameters: Type.Object({
      session: Type.String({ description: "Session id to stop" }),
      force: Type.Optional(Type.Boolean({ description: "Stop even if your person started the current turn (only when they explicitly asked you to stop it)" })),
    }),
    async execute(_id, params) {
      return json(await host("stop_session", params));
    },
  }),
  getProjectTool,
  createNoteProjectTool(host, json),
];

const saveUserContextTool = defineTool({
  name: "save_user_context",
  label: "Update USER.md",
  description:
    "Update your person's global profile (USER.md, shown in Settings → Profile & memory and injected into both assistants and coding sessions). Preserve existing lines from <gooko-person> unless updating or removing them. Keep it concise and durable (<= 60 lines: role, tech stack, coding style, reply style); store topic/project/date-specific notes in memory/ instead. Never store secrets.",
  parameters: Type.Object({
    content: Type.String({ description: "Full Markdown content of USER.md (max 20,000 chars)" }),
    reply_language: Type.Optional(
      Type.String({
        description:
          'Only when your person names the language they want replies in (e.g. "Simplified Chinese", "English", "Español"): every conversation of theirs answers in it. "" goes back to the language they write in.',
      }),
    ),
  }),
  async execute(_id, params) {
    return json(await host("save_user_context", params));
  },
});

const saveAssistantTool = defineTool({
  name: "save_assistant",
  label: "Save assistant",
  description:
    "Create a new assistant, or update an existing one other than Gooko: its name, description, SOUL.md persona, model, or thinking level (its avatar: set_assistant_avatar). Leave `id` out to create one (Gooko gives it an id, which never changes and is not its name); pass the `id` of an existing one to update only the supplied fields. One person's assistants each have their own name. Returns `{ assistant, created, dir }` (its isolated home directory).",
  parameters: Type.Object({
    id: Type.Optional(Type.String({ description: "Id of the existing assistant to update (see <gooko-assistants>); leave out to create a new one" })),
    name: Type.Optional(Type.String({ description: "Display name (required when creating; optional when updating an existing id)" })),
    description: Type.Optional(Type.String({ description: "Short role summary shown in sidebar/settings (<= 240 chars)" })),
    soul: Type.Optional(Type.String({ description: "Full Markdown content for the assistant's SOUL.md persona (<= 20,000 chars)" })),
    model: Type.Optional(Type.String({ description: "Optional provider/model override, or '' to follow the global default" })),
    thinking: Type.Optional(Type.String({ description: "Optional thinking level override, or '' to follow the global default" })),
  }),
  async execute(_id, params) {
    return json(await host("save_assistant", params));
  },
});

// Full workstation tools shared by main Gooko and specialist assistants. The server checks role/ownership on every call.
const assistantTools = [
  ...sessionTools,
  markTimeSensitiveTool,
  defineTool({
    name: "save_project",
    label: "Save project",
    description:
      "Create a project (omit `project`, pass `folders`) or change parts of one (omitted fields stay as they are). Folder 0 is Primary (the sessions' working directory, warm pool and default worktree); the others are attached as reference context unless `worktree: true`. copy_files, setup_script and archive_script are per folder (`folder`; default Primary). Follow the project-setup skill: it has what the scripts may rely on. When updating, read with get_project first and confirm with your person before editing a shared script. Never store secrets in env or scripts.",
    parameters: Type.Object({
      project: Type.Optional(Type.String({ description: "Project to update; omit to create one" })),
      title: Type.Optional(Type.String({ description: "Display title" })),
      folders: Type.Optional(
        Type.Array(
          Type.Union([
            Type.String({ description: "Absolute path on this host" }),
            Type.Object({
              path: Type.String({ description: "Absolute path on this host" }),
              base: Type.Optional(Type.String({ description: "Its default base branch" })),
              worktree: Type.Optional(
                Type.Boolean({
                  description: "Secondary git folder: also gets a worktree in new sessions (default: reference only)",
                }),
              ),
            }),
          ]),
          { minItems: 1, description: "Source folders in order (0 is Primary); pass the whole list to add, remove or reorder" },
        ),
      ),
      worktree: Type.Optional(Type.Boolean({ description: "A worktree per session by default" })),
      warm_pool: Type.Optional(Type.Boolean({ description: "Keep one standby worktree ready (primary git folder)" })),
      base: Type.Optional(Type.String({ description: "The primary folder's base branch" })),
      branch_prefix: Type.Optional(Type.String({ description: 'Branch prefix; "" inherits the global setting' })),
      folder: Type.Optional(
        Type.String({
          description: "Source folder (absolute path) that copy_files, setup_script, setup_from, archive_script and archive_from apply to (default: Primary)",
        }),
      ),
      copy_files: Type.Optional(
        Type.Array(Type.String(), {
          description: "Globs of git-ignored files copied into the folder's new worktrees before setup (empty: its .worktreeinclude)",
        }),
      ),
      setup_script: Type.Optional(Type.String({ description: 'Bash run in the folder\'s new worktrees; "" removes it' })),
      setup_from: Type.Optional(Type.String({ description: "Share the setup script of this other source folder (absolute path)" })),
      start_script: Type.Optional(
        Type.String({ description: 'Bash start/dev script of the project (start.sh, run on demand in the primary worktree); "" removes it' }),
      ),
      archive_script: Type.Optional(Type.String({ description: 'Bash run in the folder\'s worktrees before they are removed; "" removes it' })),
      archive_from: Type.Optional(Type.String({ description: "Share the archive script of this other source folder (absolute path)" })),
      env_set: Type.Optional(
        Type.Record(Type.String(), Type.String(), { description: "Environment variables to add or update (never secrets or reserved host variables)" }),
      ),
      env_unset: Type.Optional(Type.Array(Type.String(), { description: "Environment variables to remove" })),
      instructions: Type.Optional(Type.String({ description: 'Appended to the system prompt of its sessions; "" clears' })),
    }),
    async execute(_id, params) {
      return json(await host("save_project", params));
    },
  }),
  defineTool({
    name: "save_skill",
    label: "Save skill",
    description:
      "Create or update a reusable skill in the unified skill library following agentskills.io (discovered automatically via progressive disclosure on the next turn across assistants). Default scope is assistant (all assistants + routines); pass scope='shared' for skills coding sessions should also use. Ask your person before overwriting an existing skill unless they asked for it.",
    parameters: Type.Object({
      name: Type.String({ description: "Lowercase letters, digits, hyphens (1-64 chars, no leading, trailing or doubled hyphen)" }),
      description: Type.String({ description: "One-sentence routing description of what the skill does and when to load it" }),
      body: Type.String({ description: "Markdown instructions body (without frontmatter; max 64 KB)" }),
      scope: Type.Optional(
        Type.Union([Type.Literal("assistant"), Type.Literal("shared")], {
          description: "Default: assistant (all assistants + routines); shared: all conversations including coding sessions",
        }),
      ),
      disable_model_invocation: Type.Optional(
        Type.Boolean({ description: "If true, hide from automatic model routing (invoke explicitly via /skill:<name>)" }),
      ),
    }),
    async execute(_id, params) {
      return json(await host("save_skill", params));
    },
  }),
  defineTool({
    name: "delete_skill",
    label: "Delete skill",
    description: "Delete a skill from the unified assistant or shared skills directory. Confirm with your person first unless they asked for it.",
    parameters: Type.Object({
      name: Type.String({ description: "Skill name to delete" }),
      scope: Type.Optional(Type.Union([Type.Literal("assistant"), Type.Literal("shared")], { description: "Default: assistant" })),
    }),
    async execute(_id, params) {
      return json(await host("delete_skill", params));
    },
  }),
  defineTool({
    name: "get_assistant_digest",
    label: "Assistant digest",
    description:
      "Inspect another assistant by its id or name ('main' for your person's own Gooko): description, running state, last reply, error, and any pending ask_user questions.",
    parameters: Type.Object({ assistant: Type.String({ description: "Peer assistant id or name (see <gooko-assistants>)" }) }),
    async execute(_id, params) {
      return json(await host("assistant_digest", params));
    },
  }),
  defineTool({
    name: "send_to_assistant",
    label: "Message assistant",
    description:
      "Send a message, delegation, or hand-off to another assistant by its id or name ('main' for your person's own Gooko). Default: a new prompt (queued after its current run if it is busy). mode=steer: delivered into the run in progress. Gooko delegating to another assistant defaults to follow_up_on_complete=true; an assistant handing off to Gooko defaults to false.",
    parameters: Type.Object({
      assistant: Type.String({ description: "Peer assistant id or name (see <gooko-assistants>)" }),
      message: Type.String({
        description:
          "Clear, self-contained instruction or hand-off note. Say which parts are what your person asked for and which are your own guess or suggestion",
      }),
      include_recent_messages: Type.Optional(includeRecentMessages),
      mode: Type.Optional(Type.Union([Type.Literal("prompt"), Type.Literal("steer")])),
      follow_up_on_complete: Type.Optional(
        Type.Boolean({
          description:
            "Wake this conversation with the peer's reply once it settles. When true, the final reply comes back automatically—do not also ask the peer to message you back",
        }),
      ),
      only_if_running: Type.Optional(
        Type.Boolean({
          description:
            "When true, only send if the peer assistant is currently running a turn; otherwise return { sent: false, reason: 'not_running' } without starting a new turn",
        }),
      ),
    }),
    async execute(_id, params) {
      return json(await host("send_to_assistant", params));
    },
  }),
  ...routineTools.manage,
];

/** A session's own way to an assistant; an assistant's `send_to_assistant` leads a turn there and can wait for its result. */
const notifyAssistantTool = defineTool({
  name: "send_to_assistant",
  label: "Message assistant",
  description:
    "Pass something on to one of your person's assistants (see <gooko-assistants>) that it has to act on: your person says to let it do it, or it is that assistant's to do (open a ticket, take something over). It starts a turn there. Whether something needs passing on is yours to judge: not a mention, nor the result of work an assistant handed you (that is your final reply), unless your person asks. Say you passed something on only after this succeeded.",
  parameters: Type.Object({
    assistant: Type.String({ description: "Its id or name" }),
    message: Type.String({
      description: "What it should do and what it needs for that (links, paths, what your person decided); it does not see this conversation",
    }),
  }),
  async execute(_id, params) {
    return json(await host("notify_assistant", params));
  },
});

const runTools = [routineTools.notifyOwner, routineTools.reportRoutineIssue, ...routineTools.read, getProjectTool, listSessionsTool, getSessionDigestTool];

/** Reminds an assistant to save its memories before the conversation is compacted, once per compaction. */
const FLUSH_REMINDER = "gooko-memory-flush";

function setupAssistantConversation(pi: ExtensionAPI, options: { readonly isMain: boolean }) {
  for (const tool of assistantTools) pi.registerTool(tool);
  for (const tool of taskTools.assistant) pi.registerTool(tool);
  for (const tool of mcpTools) pi.registerTool(tool);
  for (const tool of createAvatarTools(host, json, options.isMain)) pi.registerTool(tool);
  if (options.isMain) {
    pi.registerTool(saveUserContextTool);
    pi.registerTool(saveAssistantTool);
    for (const tool of createPersonTools(host, json, process.env.GOOKO_MEMBERS)) pi.registerTool(tool);
  }
  pi.on("before_agent_start", async (event, ctx) => {
    if (event.messageType !== "user") return undefined;
    const notes = await host<HandedNotes>("notes", {});
    if (notes?.text) return { message: idleNotesMessage(notes) };
    // Pre-compaction memory flush: nudge once per compaction cycle via a hidden tail message (cache-safe).
    const usage = ctx.getContextUsage();
    // The reminder to save memories comes a little before the conversation is compacted (by its model's window).
    const nearCompaction = typeof usage?.tokens === "number" && usage.tokens >= thresholds(usage.contextWindow).flushAt;
    if (nearCompaction && lastOf(ctx.sessionManager.getBranch(), FLUSH_REMINDER) !== "custom_message") {
      return {
        message: {
          customType: FLUSH_REMINDER,
          content:
            "[Gooko system reminder] This conversation will be compacted soon. " +
            (options.isMain
              ? "As part of this turn, save what from recent turns is worth keeping into memory/ (or USER.md via save_user_context if truly global), if anything. "
              : "As part of this turn, save what from recent turns is worth keeping into your memory/ directory, if anything. ") +
            `${MEMORY_WORTH} Search memory/ first (recall_history finds lines there) and update the line that already says it instead of adding another. ` +
            "Do not mention this reminder to your person unless you actually saved something worth noting.",
          display: false,
        },
      };
    }
    return undefined;
  });
  // A routine's result posted into this conversation: shown to the owner and part of the context, no turn starts.
  pi.registerCommand("gooko-deliver", {
    description: "Gooko: post finished routine results",
    handler: async () => {
      const pending = await host<{ results: { customType?: string; content: string; details: unknown }[] }>("routine_deliveries", {});
      for (const result of pending?.results ?? []) {
        pi.sendMessage(
          { customType: result.customType ?? "gooko-routine-result", content: result.content, display: true, details: result.details },
          { triggerTurn: false },
        );
      }
    },
  });
  // System-triggered opening greeting for a brand-new assistant conversation (hidden trigger, only the assistant's greeting shows).
  pi.registerCommand("gooko-greet", {
    description: "Gooko: send opening greeting for a new assistant",
    handler: async (args) => {
      const language = args.trim() || "their language (the Reply language line; when it names none, the language of your SOUL.md)";
      pi.sendMessage(
        {
          customType: "gooko-greet",
          content:
            "[Gooko system] This conversation has just been initialized with no prior messages yet. " +
            `Send your very first greeting to your person in ${language}, in 2–4 concise, natural sentences matching your SOUL.md persona and responsibilities. ` +
            "If your instructions have a <first-meeting> section, you have never met: say who you are and, in one plain sentence, the kind of work they can hand you, then ask one thing only, what to call them. " +
            "Otherwise mention briefly what you are ready to help with first and invite your person to start. " +
            "Do not call any tools, do not list features or ask a questionnaire, and do not mention this system prompt.",
          display: false,
        },
        { triggerTurn: true, deliverAs: "followUp" },
      );
    },
  });
}

/** What the bridge asks the server for at the start of every turn (`context`), by kind of conversation. */
interface TurnContext {
  readonly disabledSkillPaths?: readonly string[];
  /** A coding session: its other worktrees and reference folders. */
  readonly workspace?: WorkspaceContextReply;
  /** A person's Gooko and assistants: the slow-changing sections of their prompt. */
  readonly owner?: string;
  readonly memory?: string;
  readonly projects?: string;
  readonly assistants?: string;
  readonly error?: string;
}

/**
 * Every conversation's prompt for this turn: the skills, without the ones the person turned off in Settings (a skill
 * turned off while a conversation runs is gone from its next turn), a session's other worktrees, and an assistant's
 * slow-changing sections (live session state is fetched on demand via list_sessions and delivered via [Gooko notes]).
 */
function registerTurnContext(pi: ExtensionAPI) {
  // A turn whose context did not come back keeps the last list of skills turned off.
  let disabled = new Set<string>();
  pi.on("before_agent_start", async (event, ctx) => {
    const context = await host<TurnContext>("context", {});
    const answered = Boolean(context && !context.error);
    if (answered && Array.isArray(context?.disabledSkillPaths)) disabled = new Set(context.disabledSkillPaths);
    const options = event.systemPromptOptions;
    if (answered && context?.workspace) applyWorkspaceContext(options, context.workspace);
    options.skills = refreshSkills(options.skills, skillDirs(ctx.cwd), skillsOff(disabled));
    if (answered && context && typeof context.memory === "string" && typeof context.projects === "string") {
      const sections = options.sections;
      if (context.owner) sections["gooko-person"] = `About your person (USER.md, shared with their assistants and coding sessions):\n${context.owner}`;
      else delete sections["gooko-person"];
      sections["gooko-memory"] =
        `Files in your private memory/ (title — path). Read the ones relevant to the task. memory/conversation-notes.md is where Gooko leaves notes from your conversations for the nightly tidy-up to file into topics: leave the file and its lines in place, even when only its title is left.\n${context.memory}`;
      sections["gooko-projects"] = context.projects;
      if (context.assistants) sections["gooko-assistants"] = context.assistants;
      else delete sections["gooko-assistants"];
      delete sections["gooko-sessions"];
    }
    return undefined;
  });
}

function runConversation(pi: ExtensionAPI) {
  for (const tool of runTools) pi.registerTool(tool);
  for (const tool of taskTools.run) pi.registerTool(tool);
  // Only the secrets the owner gave this routine are granted to its run; it cannot ask for more.
  if (process.env.GOOKO_ROUTINE_SECRETS === "1") {
    for (const tool of secretTools) if (tool.name !== "request_secret") pi.registerTool(tool);
  }
  // A background run is retired as soon as it settles, so warming its prompt cache never pays off.
  pi.on("cache_warming_decision", () => ({ action: "stop" }));
}

export default function gookoBridge(pi: ExtensionAPI) {
  // Propagate bridge tool failures (`{ ok: false }` / `{ error }`) as Pi toolResult `isError: true` while preserving images and details.
  pi.on("tool_result", (event) => {
    if (!event.isError && isFailedBridgeDetails(event.details)) return { isError: true };
    return undefined;
  });
  // Only where the server gave a folder for it: a run and a dream have no later turn that could hear of the end.
  const jobsDir = process.env.GOOKO_DREAM === "1" ? undefined : process.env.GOOKO_JOBS_DIR;
  const foregroundMs = Number(process.env.GOOKO_BASH_FOREGROUND_MS) || undefined;
  if (jobsDir) tellEndedJobs(pi, host);
  registerDescribedBash(pi, jobsDir ? { dir: jobsDir, host, ...(foregroundMs ? { foregroundMs, steeredMs: Math.min(foregroundMs, 5000) } : {}) } : undefined);
  stopLeakedToolCalls(pi);
  registerMcpLoadout(pi);
  if (process.env.GOOKO_DREAM === "1") confineToCwd(pi);
  if (process.env.GOOKO_KIND !== "run") {
    pi.registerTool(askUserTool);
    // A dream runs with nobody there to read a line under its reply.
    if (process.env.GOOKO_DREAM !== "1") pi.registerTool(createWrapUpTool(json));
    // Not for coding sessions: the outcome note goes to the conversation that asked, which an assistant wakes up to read.
    // Self-update is the owner's (a member's conversations do not get it); secrets are everyone's own.
    if (process.env.GOOKO_KIND !== "session" && process.env.GOOKO_MEMBER !== "1") pi.registerTool(requestUpdateTool);
    for (const tool of secretTools) pi.registerTool(tool);
    if (process.env.GOOKO_DREAM !== "1") for (const tool of createJobTools(host, json)) pi.registerTool(tool);
  }
  registerTurnContext(pi);
  if (process.env.GOOKO_KIND === "session") {
    setupSessionWorkspaces(pi, host, json);
    pi.registerTool(notifyAssistantTool);
    for (const tool of taskTools.session) pi.registerTool(tool);
    for (const tool of createPrFollowTools(host, json, process.env.GOOKO_PR_FOLLOW === "auto")) pi.registerTool(tool);
    // A project note added while it runs (dialog-projects.ts) waits for the person's next message.
    readNotesOnOwnerTurns(pi, host);
  }
  // Register automation tools only when enabled for this conversation role; the server still enforces scopes on every call.
  if (process.env.GOOKO_BROWSER_ENABLED !== "0") {
    for (const tool of browserTools) pi.registerTool(tool);
  }
  if (process.env.GOOKO_COMPUTER_ENABLED !== "0") {
    for (const tool of computerTools) pi.registerTool(tool);
  }
  // The Mac's own apps their owner turned on here (src/gooko/launch.ts), each tool where the table gives it.
  const macApps = (process.env.GOOKO_MAC_APPS ?? "").split(",");
  const allowed = bridgeTools(process.env.GOOKO_KIND as BridgeAudience);
  for (const [app, tools] of Object.entries(macAppTools)) {
    if (macApps.includes(app)) for (const tool of tools) if (allowed.includes(tool.name)) pi.registerTool(tool);
  }
  // Their other computers (src/machines).
  const machines = JSON.parse(process.env.GOOKO_MACHINES ?? "[]") as KnownMachine[];
  if (machines.length > 0) for (const tool of createMachineTools(host, json, machines)) if (allowed.includes(tool.name)) pi.registerTool(tool);
  // A person's own conversations; not background runs, which nobody watches.
  if (["main", "assistant", "session"].includes(process.env.GOOKO_KIND ?? "")) {
    setupSubagent(pi);
    // Unified background wake handler: claims all ready sources (notes, jobs, PR follow-up) synchronously while Pi is idle.
    pi.registerCommand("gooko-wake", {
      description: "Gooko: claim and deliver pending background updates",
      handler: async (_args, ctx) => {
        const claimed = await host<{
          messages?: { customType: string; content: string; display: boolean; details?: unknown }[];
        }>("wake_claim", { idle: ctx.isIdle() });
        const messages = claimed?.messages ?? [];
        for (let i = 0; i < messages.length; i += 1) {
          const msg = messages[i]!;
          const isLast = i === messages.length - 1;
          pi.sendMessage(
            { customType: msg.customType, content: msg.content, display: msg.display, details: msg.details },
            isLast ? { triggerTurn: true, deliverAs: "followUp" } : { triggerTurn: false },
          );
        }
      },
    });
  }
  if (process.env.GOOKO_KIND === "main") setupAssistantConversation(pi, { isMain: true });
  else if (process.env.GOOKO_KIND === "assistant") setupAssistantConversation(pi, { isMain: false });
  if (process.env.GOOKO_KIND === "main" || process.env.GOOKO_KIND === "assistant") setupLongTermMemory(pi, host, json);
  else if (process.env.GOOKO_KIND === "run") runConversation(pi);
  else if (process.env.GOOKO_KIND === "session") {
    compactAfterRuns(pi);
    hintAtHistory(pi);
    // A second read of a run that changed something, before it settles (off unless the owner turned it on).
    settleCheck(pi, host);
  }

  let lastClientSig: string | undefined;
  // Re-inject client context after compaction since compaction drops older hidden custom messages.
  pi.on("session_compact", () => {
    lastClientSig = undefined;
  });
  pi.on("before_agent_start", async (event, ctx) => {
    // A hidden tail message on the turns a person or Gooko's notes start (appended, so the cached prefix stays): the
    // reply language every time, the client context only when the device, host LAN or the date changes.
    const wake =
      event.messageType === "custom" &&
      (event.message.customType === "gooko-notes" ||
        event.message.customType === "gooko-greet" ||
        event.message.customType === "gooko-job" ||
        event.message.customType === "gooko-pr-follow");
    if (process.env.GOOKO_KIND !== "run" && (event.messageType === "user" || wake)) {
      const info = await host<ClientContextSnapshot>("client_context", {});
      if (!info) return undefined;
      let client: string | undefined;
      const sig = event.messageType === "user" ? clientSignature(info) : undefined;
      if (sig) {
        // A restarted conversation reads back what it was last given (the signature rides in the message's details).
        lastClientSig ??= lastClientSignature(ctx.sessionManager.getBranch());
        if (sig !== lastClientSig) {
          lastClientSig = sig;
          client = formatClientContext(info);
        }
      }
      const language = replyLanguageLine(info.replyLanguage);
      const delegation = event.messageType === "user" ? delegatedFollowUpLine(info.delegatedFollowUp) : undefined;
      const tail = [client, language, delegation].filter(Boolean).join("\n");
      return {
        message: client
          ? { customType: "gooko-client-context", content: tail, display: false, details: { sig } }
          : { customType: "gooko-reply-language", content: tail, display: false },
      };
    }
    return undefined;
  });

  // Last of the before_agent_start handlers, so the tools they chose are the ones listed.
  registerPreamble(pi);
}
