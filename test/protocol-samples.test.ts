// Samples of what the server sends, typed against src/protocol.ts and kept in test/fixtures/protocol-samples.json. The
// iOS app has its own copy of these shapes (apps/ios/Gooko/Network/ProtocolModels.swift): its tests decode every sample
// here, so a field added, removed or made optional on one side and not the other fails a test instead of a device.
// Each list-shaped message comes twice: with every optional field, and with none.
//
// After changing a sample (or the protocol): GOOKO_UPDATE_FIXTURES=1 node --test test/protocol-samples.test.ts
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import {
  type AssistantInfo,
  type ConversationInfo,
  type ConversationRecordsResponse,
  type InputDetails,
  type LiveEvent,
  type MessageQuote,
  PROTOCOL_VERSION,
  type ProjectedEntry,
  type ProjectInfo,
  type ServerMessage,
  type SuggestionInfo,
  type TaskInfo,
} from "../src/protocol.ts";
import { receiptOf } from "../src/shared/receipts.ts";
import { systemTriggerOf } from "../src/shared/system-trigger.ts";
import { toolStepOf } from "../src/shared/tool-step.ts";

const FIXTURE = new URL("./fixtures/protocol-samples.json", import.meta.url);
const art = { v: 1, bg: "#192532", mirror: false, shapes: [{ kind: "circle", cx: 160, cy: 160, r: 40, fill: "#FFFFFF" }] } as const;

const sampleImageFile = {
  id: "a".repeat(64),
  name: "shot.png",
  mediaType: "image/png",
  size: 1024,
  width: 640,
  height: 480,
} as const;

const sampleReportFile = {
  id: "b".repeat(64),
  name: "report.md",
  mediaType: "text/markdown",
  size: 2048,
  sourcePath: "/tmp/report.md",
  line: 3,
} as const;

const sampleTextFile = {
  id: "c".repeat(64),
  name: "a.txt",
  mediaType: "text/plain",
  size: 3,
} as const;

const conversationFull = {
  id: "s-1",
  kind: "session",
  title: "Fix login",
  cwd: "/Users/me/worktrees/s-1/app",
  project: "app",
  branch: "me/fix-login",
  origin: "gooko",
  setup: "preparing",
  setupStage: "worktree",
  error: "setup failed",
  running: true,
  runStartedAt: 1_765_000_090_000,
  createdAt: 1_765_000_000_000,
  extraDirs: ["/Users/me/Code/docs"],
  workspaces: [
    {
      repo: "/Users/me/Code/app",
      name: "app",
      folder: "APP",
      path: "/Users/me/worktrees/s-1/app",
      git: true,
      worktree: true,
      branch: "me/fix-login",
      base: "origin/main",
      primary: true,
    },
  ],
  model: "anthropic/claude-example",
  unread: true,
  unsentMessage: "please fix the login page",
  unsentFiles: [sampleImageFile],
  updatedAt: 1_765_000_100_000,
  preview: "Working on it",
  userId: "u1",
  avatar: { kind: "art", art },
  lastClientDeviceId: "dev-1",
  pr: { number: 12, url: "https://github.com/acme/app/pull/12", state: "open", draft: false, checks: "pending", tone: "pending" },
  runningJobs: 1,
  pendingJobs: 2,
} satisfies ConversationInfo;

const conversationMinimal = {
  id: "main_u1",
  kind: "main",
  title: "Gooko",
  cwd: "/Users/me/.gooko/users/u1/gooko",
  origin: "owner",
  setup: "ready",
  running: false,
  createdAt: 1_765_000_000_000,
  extraDirs: [],
  unread: false,
  updatedAt: 1_765_000_000_000,
  userId: "u1",
} satisfies ConversationInfo;

const projectFull = {
  userId: "u1",
  id: "app",
  title: "App",
  path: "/Users/me/Code/app",
  folders: [
    {
      path: "/Users/me/Code/app",
      name: "app",
      key: "APP",
      git: true,
      primary: true,
      base: "origin/main",
      defaultWorktree: true,
      copyFiles: [".env"],
      setupFile: "setup.sh",
      archiveFile: "archive.sh",
    },
    { path: "/Users/me/Code/docs", name: "docs", key: "DOCS", git: false, primary: false, defaultWorktree: false, copyFiles: [] },
  ],
  git: true,
  hasGit: true,
  worktree: true,
  base: "origin/main",
  branchPrefix: "me/",
  startFile: "start.sh",
  warmPool: true,
  warmReady: false,
  env: { NODE_ENV: "development" },
  instructions: "Run the tests before you finish.",
} satisfies ProjectInfo;

const projectMinimal = {
  userId: "u1",
  id: "notes",
  title: "Notes",
  path: "/Users/me/notes",
  folders: [{ path: "/Users/me/notes", name: "notes", key: "NOTES", git: false, primary: true, defaultWorktree: false, copyFiles: [] }],
  git: false,
  hasGit: false,
  worktree: false,
  branchPrefix: "",
  env: {},
} satisfies ProjectInfo;

const assistantFull = {
  userId: "u1",
  id: "a1",
  conversationId: "assistant_u1_a1",
  name: "Alice",
  description: "Keeps the release notes",
  soul: "Short and exact.",
  avatar: { kind: "preset", id: "starlight" },
  color: "green",
  tint: {
    light: { bubble: "#1c5b35", bubbleHover: "#286a40", send: "#1c5b35", onSend: "#ffffff" },
    dark: { bubble: "#1a3d26", bubbleHover: "#254e32", send: "#89da9b", onSend: "#081d0f" },
  },
  model: "anthropic/claude-example",
  thinking: "medium",
  createdAt: 1_765_000_000_000,
  updatedAt: 1_765_000_000_000,
} satisfies AssistantInfo;

const assistantMinimal = {
  userId: "u1",
  id: "a2",
  conversationId: "assistant_u1_a2",
  name: "Bob",
  description: "",
  soul: "",
  createdAt: 1_765_000_000_000,
  updatedAt: 1_765_000_000_000,
} satisfies AssistantInfo;

const device = {
  deviceId: "dev-1",
  deviceName: "Mac",
  isLocal: true,
  platform: "macos",
  state: "focused",
  connectedAt: 1_765_000_000_000,
  lastActiveAt: 1_765_000_050_000,
} as const;
const hiddenEntry = {
  seq: 1,
  id: "h1",
  kind: "hidden",
} satisfies ProjectedEntry;
const sampleQuote: MessageQuote = { text: "All green\nShip it?", seq: 1 };
const userEntry = {
  seq: 2,
  id: "e1",
  timestamp: 1_765_440_000_000,
  kind: "user",
  key: "k-1",
  text: "hi",
  quote: sampleQuote,
} satisfies ProjectedEntry;
const mediaEntry = {
  seq: 3,
  id: "e2",
  timestamp: 1_765_440_005_000,
  kind: "assistant",
  parts: [
    { type: "thinking", text: "checking screenshots" },
    { type: "text", text: `![shot](gooko://files/${"a".repeat(64)}) [report](gooko://files/${"b".repeat(64)}#L3)` },
    {
      type: "tool_call",
      callId: "ask-1",
      name: "ask_user",
      args: { questions: [{ question: "Ship now?" }] },
      step: toolStepOf("ask_user", { questions: [{ question: "Ship now?" }] }),
      questions: [
        {
          id: "ask-1:0",
          callId: "ask-1",
          index: 0,
          header: "Scope",
          question: "Ship now?",
          kind: "decision",
          multiSelect: false,
          options: [
            { id: "opt-0", title: "Ship", recommended: true },
            { id: "opt-1", title: "Hold" },
          ],
        },
      ],
    },
  ],
  files: { ["a".repeat(64)]: sampleImageFile, ["b".repeat(64)]: sampleReportFile },
  embeddedFileIds: ["a".repeat(64)],
  todo: "Verify screenshot",
  thinkingMs: 1800,
  turnMs: 5000,
  stop: { kind: "error", errorKind: "rate_limit", message: "Rate limited", raw: "429 Too Many Requests" },
  expectingTools: true,
} satisfies ProjectedEntry;
// Calls as the server words them: every field a step label can carry is on one of these.
const stepCalls: readonly [string, unknown][] = [
  ["bash", { description: "Clear the build output", command: "rm -rf dist && git reset --hard HEAD~1" }],
  ["read", { path: "/Users/me/app/src/index.ts" }],
  ["note_project", { project: "acme-app", note: "Postgres listens on 5433." }],
  ["tool_search", { query: "issue tracker" }],
  ["mcp__acme__search_issues", { query: "login" }],
];
const stepsEntry = {
  seq: 17,
  id: "e-steps",
  timestamp: 1_765_440_020_000,
  kind: "assistant",
  parts: stepCalls.map(([name, args], at) => ({ type: "tool_call" as const, callId: `step-${at}`, name, args, step: toolStepOf(name, args) })),
  expectingTools: true,
} satisfies ProjectedEntry;
// Results of maintenance calls as the server sends them: every field a receipt can carry is on one of these.
const receiptCalls: readonly [string, unknown, string][] = [
  [
    "edit",
    {
      path: "memory/preferences.md",
      edits: [
        { oldText: "- Tabs", newText: "- Spaces" },
        { oldText: "", newText: "- Helix" },
        { oldText: "- Vim", newText: "" },
      ],
    },
    "ok",
  ],
  ["save_user_context", { content: "# Owner\n- Prefers short answers" }, JSON.stringify({ chars: 31 })],
  ["save_project", { project: "acme-app" }, JSON.stringify({ changed: ["env"], summary: "env: +API_URL" })],
  ["delete_action", { project: "acme-app", name: "review" }, JSON.stringify({ deleted: true })],
];
const receiptEntries = receiptCalls.map(
  ([toolName, args, output], at) =>
    ({
      seq: 18 + at,
      id: `e-receipt-${at}`,
      timestamp: 1_765_440_030_000 + at,
      kind: "tool_result",
      callId: `keep-${at}`,
      toolName,
      isError: false,
      durationMs: 20,
      turnMs: 30_000 + at,
      receipt: receiptOf(toolName, args, { text: output })!,
      output,
    }) satisfies ProjectedEntry,
);
const leakedStopAssistant = {
  seq: 4,
  id: "e2b",
  kind: "assistant",
  parts: [{ type: "text", text: "partial" }],
  stop: { kind: "aborted", leakedToolCall: "ask_user", brokenOff: ["call-1"] },
  tooLarge: true,
} satisfies ProjectedEntry;
const toolResultEntry = {
  seq: 5,
  id: "tr1",
  timestamp: 1_765_440_008_000,
  kind: "tool_result",
  callId: "ask-1",
  toolName: "subagent",
  isError: false,
  aborted: true,
  durationMs: 1250,
  output: "All checks green",
  nestedCalls: {
    complete: true,
    calls: [{ id: "ask-1/sub-1", name: "grep", summary: "auth", argumentsBytes: 42, status: "ok", durationMs: 12 }],
  },
  files: [
    {
      file: sampleImageFile,
      source: "inline",
    },
  ],
} satisfies ProjectedEntry;
const answerEntry = {
  seq: 6,
  id: "e3",
  timestamp: 1_765_440_010_000,
  kind: "user",
  text: "Replied: Scope (Ship now?): Ship\n\nLooks good",
  files: [sampleImageFile],
  answers: [{ header: "Scope", question: "Ship now?", answer: "Ship", skipped: false }],
} satisfies ProjectedEntry;
const answerDetails = {
  kind: "answer" as const,
  request: "ask-1",
  answers: [{ header: "Scope", question: "Ship now?", answer: "Ship", skipped: false }],
  note: "Looks good",
};
const jobDetails = {
  kind: "job",
  failed: false,
  jobs: [
    {
      id: "job_1234abcd",
      description: "Run tests",
      command: "pnpm test",
      outcome: "exited with code 0 after 12s",
      duration: "12s",
      exitCode: 0,
      failed: false,
      logPath: "/Users/me/.gooko/users/u1/jobs/s-1/job_1234abcd.log",
      tail: "all green",
    },
  ],
} satisfies InputDetails;
const prFollowDetails = {
  kind: "pr_follow",
  prNumbers: [42],
  failedChecks: 1,
  hasConflict: false,
  commentCount: 2,
  summaryBody: "PR #42 failing lint",
} satisfies InputDetails;
const handoverDetails = { kind: "handover", taskId: "task_1", title: "Ship v11", project: "App" } satisfies InputDetails;
const secretDetails = { kind: "secret_resume", items: [{ name: "API_KEY", action: "authorized" }] } satisfies InputDetails;
const jobEntry = {
  seq: 7,
  id: "e4",
  timestamp: 1_765_440_015_000,
  kind: "trigger",
  key: "k-2",
  intent: "job",
  name: "Background command",
  absorb: true,
  details: jobDetails,
  ...systemTriggerOf({ details: jobDetails, text: "A background command you started ended." }),
} satisfies ProjectedEntry;
const peerEntry = {
  seq: 8,
  id: "e5",
  timestamp: 1_765_440_020_000,
  kind: "user",
  text: "Please check the diff",
  peer: { id: "a1", conversationId: "assistant_u1_a1", name: "Alice" },
} satisfies ProjectedEntry;
const prFollowEntry = {
  seq: 9,
  id: "e6",
  timestamp: 1_765_440_025_000,
  kind: "trigger",
  intent: "pr_follow",
  name: "PR follow-up",
  absorb: true,
  details: prFollowDetails,
  ...systemTriggerOf({ details: prFollowDetails, text: "New activity on your PR" }),
  lines: [
    { label: "jobs", count: 2, failed: true },
    { label: "pr", number: 42 },
  ],
} satisfies ProjectedEntry;
const handoverEntry = {
  seq: 10,
  id: "e7",
  timestamp: 1_765_440_030_000,
  kind: "trigger",
  intent: "handover",
  name: "Task handed over",
  absorb: false,
  details: handoverDetails,
  ...systemTriggerOf({ details: handoverDetails, text: "From the task page: “Ship v11” is yours to do" }),
} satisfies ProjectedEntry;
const secretResumeEntry = {
  seq: 11,
  id: "e8",
  timestamp: 1_765_440_035_000,
  kind: "trigger",
  intent: "secret_resume",
  name: "Secret",
  absorb: true,
  details: secretDetails,
  ...systemTriggerOf({ details: secretDetails, text: "Authorized secret API_KEY" }),
} satisfies ProjectedEntry;
const notesNoticeEntry = {
  seq: 12,
  id: "n1",
  timestamp: 1_765_440_040_000,
  kind: "notice",
  notice: {
    kind: "notes",
    count: 1,
    time: "08:00",
    preview: "",
    body: "",
    suggestionIds: ["sug_1"],
    cards: [
      {
        kind: "session",
        conversationId: "s-1",
        title: "Fix login",
        state: "done",
        at: 1_765_440_040_000,
        reply: `All green ![shot](gooko://files/${"a".repeat(64)})`,
        files: { ["a".repeat(64)]: sampleImageFile },
        embeddedFileIds: ["a".repeat(64)],
        galleryIds: ["a".repeat(64)],
        expanded: true,
      },
      {
        kind: "session",
        conversationId: "s-2",
        title: "Tidy docs",
        state: "error",
        at: 1_765_440_041_000,
        reply: `**Stopped** at the second page, see [the shot](gooko://files/${"a".repeat(64)})`,
        files: { ["a".repeat(64)]: sampleImageFile },
        embeddedFileIds: [],
        galleryIds: [],
        preview: "Stopped at the second page, see the shot",
      },
    ],
    rest: {
      finding: { title: "Nightly", text: "1 check failed" },
      body: "[Routine: Nightly] 1 check failed",
      preview: "1 check failed",
      count: 1,
      time: "08:00",
    },
  },
} satisfies ProjectedEntry;
const routineNoticeEntry = {
  seq: 13,
  id: "n2",
  kind: "notice",
  notice: { kind: "routine_result", name: "Daily digest", conversationId: "run-1", body: "Summary ready" },
} satisfies ProjectedEntry;
const extensionErrorNoticeEntry = {
  seq: 14,
  id: "n3",
  kind: "notice",
  notice: { kind: "extension_error", extensionPath: "/ext/a.ts", event: "turn_end", body: "Hook crashed" },
} satisfies ProjectedEntry;
const dreamNoticeEntry = {
  seq: 15,
  id: "n4",
  kind: "notice",
  notice: { kind: "dream", body: "Organized 3 notes", preview: "Organized 3 notes" },
} satisfies ProjectedEntry;
const compactionEntry = {
  seq: 16,
  id: "c1",
  timestamp: 1_765_440_050_000,
  kind: "compaction",
  summary: "Earlier discussion summarized.",
} satisfies ProjectedEntry;

const taskFull = {
  id: "s-1",
  userId: "u1",
  list: "assistant_u1_a1",
  title: "Quarterly report",
  summary: "Draft is written; the numbers in section 3 are not checked yet.",
  attention: "parked",
  reason: "parked",
  word: "parked",
  row: { line: "Dana: the numbers in section 3", until: 1_765_800_000_000 },
  line: "Look at the draft",
  activity: "checks",
  project: "app",
  parkedAt: 1_765_200_000_000,
  parkUntil: 1_765_800_000_000,
  parkNote: "Dana: the numbers in section 3",
  resources: [
    { kind: "pr", name: "#12 Report generator", link: "https://example.com/acme/app/pull/12" },
    { kind: "file", name: "report.md" },
  ],
  doneAt: 1_765_400_000_000,
  doneNote: "PR #12 merged",
  auto: true,
  createdAt: 1_765_000_000_000,
  updatedAt: 1_765_300_000_000,
} satisfies TaskInfo;
const taskMinimal = {
  id: "s-2",
  userId: "u1",
  list: "main_u1",
  title: "Renew the domain",
  attention: "quiet",
  reason: "idle",
  word: "idle",
  row: {},
  createdAt: 1_765_000_000_000,
  updatedAt: 1_765_000_000_000,
} satisfies TaskInfo;

const taskWorded = {
  ...taskMinimal,
  id: "s-3",
  attention: "yours",
  reason: "woke",
  line: "Waiting on the invoice",
  word: "woke",
  row: { word: "woke", line: "Waiting on the invoice" },
} satisfies TaskInfo;

const suggestionFull = {
  id: "sug_1",
  userId: "u1",
  list: "assistant_u1_a1",
  title: "Review the retry change",
  why: "Waiting since Monday",
  noticed: "Sam asked for a review twice in #dev.",
  plan: "1. Read the diff\n2. Run the tests\n3. Leave a review",
  project: "app",
  sourceApp: "github",
  sourceLink: "https://example.com/acme/app/pull/12",
  fromRoutine: true,
  createdAt: 1_765_000_000_000,
  expiresAt: 1_765_432_000_000,
} satisfies SuggestionInfo;
const suggestionMinimal = {
  id: "sug_2",
  userId: "u1",
  list: "main_u1",
  title: "Tidy the release notes",
  asked: true,
  createdAt: 1_765_000_000_000,
} satisfies SuggestionInfo;

// Every kind of `live` event but the dock (sampled on its own below), as one run sends them. A kind added to
// `LiveEvent` must be added to `LIVE_KINDS`, and the test at the end asks for a sample of each.
const LIVE_KINDS: { readonly [K in LiveEvent["type"]]: true } = {
  agent_start: true,
  agent_settled: true,
  message_start: true,
  message_update: true,
  tool_execution_start: true,
  tool_execution_update: true,
  tool_execution_end: true,
  compaction_start: true,
  compaction_end: true,
  gooko_dock: true,
};

const liveSamples: readonly LiveEvent[] = [
  { type: "agent_start" },
  { type: "message_start", message: { role: "assistant" } },
  { type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } },
  { type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "The tests " } },
  { type: "message_update", assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "The tests come first." } },
  {
    type: "tool_execution_start",
    toolCallId: "call-1",
    toolName: "bash",
    args: { command: "pnpm test", description: "Run the tests" },
    step: toolStepOf("bash", { command: "pnpm test", description: "Run the tests" }),
  },
  { type: "tool_execution_start", toolCallId: "call-2", toolName: "read", step: toolStepOf("read", undefined) },
  { type: "tool_execution_update", toolCallId: "call-1", tail: "ok 12 - login" },
  { type: "tool_execution_end", toolCallId: "call-1", durationMs: 4200 },
  { type: "tool_execution_end", toolCallId: "call-2" },
  { type: "message_start", message: { role: "assistant" } },
  { type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } },
  { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "All " } },
  { type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "All green." } },
  { type: "compaction_start", reason: "threshold" },
  { type: "compaction_end", reason: "threshold", aborted: false },
  { type: "compaction_end", reason: "manual", aborted: false, errorMessage: "The summary could not be written" },
  { type: "compaction_end", reason: "threshold", aborted: true },
  { type: "agent_settled" },
];

function liveSampleName(event: LiveEvent): string {
  const at = liveSamples.indexOf(event) + 1;
  const kind = event.type === "message_update" ? `message_update ${event.assistantMessageEvent.type}` : event.type;
  return `${at} ${kind}`;
}

/** One record of each kind: a page holds only one kind, but the clients read them all with one decoder. */
const conversationRecords = {
  records: [
    {
      kind: "message",
      seq: 42,
      entryId: "e-42",
      timestampMs: 1_765_000_000_000,
      role: "user",
      senderName: "Release notes",
      snippet: "Ship it on Friday",
      highlights: [[0, 4]],
    },
    { kind: "message", seq: 41, entryId: "e-41", timestampMs: 1_765_000_000_000, role: "assistant", snippet: "Done.", highlights: [] },
    { kind: "media", seq: 40, entryId: "e-40", timestampMs: 1_765_000_000_000, file: sampleImageFile },
    { kind: "file", seq: 39, entryId: "e-39", timestampMs: 1_765_000_000_000, file: sampleReportFile },
    {
      kind: "link",
      seq: 38,
      entryId: "e-38",
      timestampMs: 1_765_000_000_000,
      url: "https://github.com/acme/app/pull/12",
      title: "acme/app#12",
      host: "github.com",
      iconKind: "github",
    },
    { kind: "link", seq: 37, entryId: "e-37", timestampMs: 1_765_000_000_000, url: "https://example.com/a", title: "Guide", host: "example.com" },
  ],
  cursor: "37:5",
  indexing: { done: 3, total: 10 },
} satisfies ConversationRecordsResponse;

const samples: { readonly name: string; readonly message: ServerMessage }[] = [
  {
    name: "welcome, everything set",
    message: {
      t: "welcome",
      conversations: [conversationFull, conversationMinimal],
      projects: [projectFull, projectMinimal],
      assistants: [assistantFull, assistantMinimal],
      tasks: [taskFull, taskMinimal],
      suggestions: [suggestionFull, suggestionMinimal],
      taskCounts: { waiting: 2, news: 1 },
      badge: 3,
      drafts: {
        main_u1: {
          text: "half a thought",
          updatedAt: 1_765_000_000_000,
          files: [sampleTextFile],
          quote: sampleQuote,
        },
      },
      host: {
        historyGeneration: "g1",
        protocol: PROTOCOL_VERSION,
        name: "host.local",
        platform: "darwin",
        lanAddresses: ["192.168.1.2"],
        port: 4801,
        publicUrls: ["wss://host.example.com:4801"],
        push: { modes: ["direct"], directTopics: ["com.example.gooko"] },
        uploads: { maxFileBytes: 524_288_000, maxFiles: 12 },
      },
      self: {
        deviceId: "dev-2",
        user: { id: "u1", name: "Alice", role: "owner" },
        deviceName: "iPhone",
        isLocal: false,
        platform: "ios",
        push: {
          status: "active",
          mode: "direct",
          keyVersion: 1,
          tokenHash: "0123456789abcdef0123456789abcdef",
          expiresAt: 1_775_000_000_000,
          lastError: "none",
        },
      },
      onlineDevices: [device],
    },
  },
  { name: "welcome, nothing optional", message: { t: "welcome", conversations: [], projects: [] } },
  { name: "conversations", message: { t: "conversations", conversations: [conversationFull, conversationMinimal] } },
  { name: "conversations_changed", message: { t: "conversations_changed", conversations: [conversationMinimal] } },
  { name: "projects", message: { t: "projects", projects: [projectFull, projectMinimal] } },
  { name: "assistants", message: { t: "assistants", assistants: [assistantFull, assistantMinimal] } },
  {
    name: "tasks",
    message: { t: "tasks", tasks: [taskFull, taskWorded, taskMinimal], suggestions: [suggestionFull, suggestionMinimal], taskCounts: { waiting: 1, news: 0 } },
  },
  { name: "badge", message: { t: "badge", badge: 3 } },
  { name: "tasks, none", message: { t: "tasks", tasks: [] } },
  {
    name: "presence",
    message: {
      t: "presence",
      onlineDevices: [device, { deviceId: "dev-3", deviceName: "Old Mac", isLocal: false, platform: "macos", connectedAt: 1, lastActiveAt: 1 }],
    },
  },
  {
    name: "draft, with files",
    message: {
      t: "draft",
      conversation: "main_u1",
      text: "hello",
      updatedAt: 1_765_000_000_000,
      files: [sampleTextFile],
      quote: sampleQuote,
      sourceDeviceId: "dev-1",
    },
  },
  { name: "draft, text only", message: { t: "draft", conversation: "main_u1", text: "", updatedAt: 1_765_000_000_000 } },
  {
    name: "snapshot, running",
    message: {
      t: "snapshot",
      conversation: "s-1",
      epoch: 3,
      seq: 2,
      entries: [
        hiddenEntry,
        userEntry,
        mediaEntry,
        leakedStopAssistant,
        toolResultEntry,
        answerEntry,
        jobEntry,
        peerEntry,
        prFollowEntry,
        handoverEntry,
        secretResumeEntry,
        notesNoticeEntry,
        routineNoticeEntry,
        extensionErrorNoticeEntry,
        dreamNoticeEntry,
        compactionEntry,
      ],
      total: 16,
      state: {
        running: true,
        streaming: true,
        compacting: true,
        compactionReason: "threshold",
        retry: { attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: "overloaded" },
        model: "anthropic/claude-example",
        thinkingLevel: "high",
      },
      draft: {
        parts: [
          { type: "thinking", text: "…", done: true },
          { type: "text", text: "On it" },
          {
            type: "tool_call",
            callId: "t1",
            name: "bash",
            args: { command: "pnpm test" },
            step: toolStepOf("bash", { command: "pnpm test" }),
            startedAt: 1_765_000_000_000,
            tail: "ok",
          },
        ],
        dock: {
          queue: [
            {
              id: "q-ans",
              mode: "follow_up",
              text: "Replied: Scope (Ship now?): Ship",
              quote: sampleQuote,
              intent: "answer",
              details: answerDetails,
              answers: answerEntry.answers,
              createdAt: 1_765_000_000_000,
            },
          ],
          handoff: [
            {
              id: "h-ho",
              key: "k-ho",
              mode: "prompt",
              afterSeq: 8,
              text: "From the task page: “Ship v10” is yours to do",
              quote: sampleQuote,
              sender: { kind: "system", id: "task-handover", conversationId: "s-1", name: "Task handed over" },
              intent: "handover",
              details: handoverEntry.details,
              trigger: { line: handoverEntry.line, body: handoverEntry.body },
              createdAt: 1_765_000_000_000,
            },
          ],
          notes: [],
          attention: [],
          notices: [],
        },
      },
      unsent: [
        {
          id: "k9",
          mode: "follow_up",
          text: "and then deploy it",
          files: [{ id: "f".repeat(64), name: "plan.pdf", mediaType: "application/pdf", size: 2048 }],
          quote: { text: "All green.", seq: 3 },
          createdAt: 1_765_000_000_000,
        },
      ],
      interrupted: [],
      mediaRev: 2,
      delta: true,
      baseSeq: 0,
    },
  },
  {
    name: "snapshot, idle with pending decision",
    message: {
      t: "snapshot",
      conversation: "main_u1",
      epoch: 1,
      seq: 2,
      entries: [],
      total: 0,
      state: { running: false, streaming: false },
      draft: {
        parts: [],
        dock: {
          queue: [],
          handoff: [],
          notes: [],
          attention: [
            {
              id: "ask-1",
              kind: "question",
              createdAt: 1_765_000_000_000,
              payload: {
                callId: "ask-1",
                questions: [
                  {
                    id: "ask-1:0",
                    callId: "ask-1",
                    index: 0,
                    header: "Scope",
                    question: "Ship now?",
                    context: "All checks passed.",
                    kind: "decision",
                    multiSelect: false,
                    options: [
                      { id: "opt-0", title: "Ship", summary: "Publish now", recommended: true },
                      { id: "opt-1", title: "Hold" },
                    ],
                    facts: [{ label: "Version", value: "v10" }],
                  },
                ],
              },
            },
          ],
          notices: [
            { kind: "routine_secret", routine: "nightly-check", name: "Nightly check", secrets: ["API_TOKEN"] },
            { kind: "mcp_signin", server: "github", at: 1_765_000_000_000, resumes: true },
          ],
        },
      },
      unsent: [],
      interrupted: [],
    },
  },
  {
    name: "snapshot, a finished task whose folder was put away",
    message: {
      t: "snapshot",
      conversation: "s-old",
      epoch: 0,
      seq: 0,
      entries: [],
      total: 0,
      state: { running: false, streaming: false },
      draft: { parts: [] },
      info: {
        id: "s-old",
        kind: "session",
        title: "Fix the export",
        cwd: "/Users/me/gooko/worktrees/s-old",
        project: "app",
        branch: "task/fix-export",
        origin: "owner",
        setup: "archived",
        doneAt: 1_765_000_000_000,
        running: false,
        createdAt: 1_764_000_000_000,
        extraDirs: [],
        unread: false,
        updatedAt: 1_765_000_000_000,
        userId: "u1",
      },
      unsent: [],
      interrupted: [],
    },
  },
  {
    name: "snapshot, idle with update decision",
    message: {
      t: "snapshot",
      conversation: "main_u1",
      epoch: 1,
      seq: 3,
      entries: [],
      total: 0,
      state: { running: false, streaming: false },
      draft: {
        parts: [],
        dock: {
          queue: [],
          handoff: [],
          notes: [],
          attention: [
            {
              id: "req-1",
              kind: "update",
              createdAt: 1_765_000_000_000,
              expiresAt: 1_765_001_800_000,
              payload: {
                request: "req-1",
                from: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                to: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                source: "origin/main",
                behind: 2,
                subject: "feat: protocol v10",
              },
            },
            {
              id: "sec-1",
              kind: "secret",
              createdAt: 1_765_000_000_000,
              expiresAt: 1_765_000_600_000,
              payload: {
                id: "sec-1",
                callId: "call-sec-1",
                conversationId: "main_u1",
                name: "API_TOKEN",
                label: "API Token",
                reason: "Needed for deploy check",
                suggestedScope: "session",
                existsInKeychain: true,
                more: 1,
                routine: { id: "r-1", name: "Nightly check" },
                project: { id: "p-1", title: "App" },
                createdAt: 1_765_000_000_000,
              },
            },
          ],
          notices: [],
        },
      },
      unsent: [],
      interrupted: [],
    },
  },
  {
    name: "snapshot, idle",
    message: {
      t: "snapshot",
      conversation: "main_u1",
      epoch: 1,
      seq: 0,
      entries: [],
      total: 0,
      state: { running: false, streaming: false },
      draft: { parts: [] },
      unsent: [],
      interrupted: [],
    },
  },
  {
    name: "live, dock attention set",
    message: {
      t: "live",
      conversation: "main_u1",
      epoch: 1,
      seq: 4,
      event: {
        type: "gooko_dock",
        dock: {
          queue: [],
          handoff: [],
          notes: [],
          attention: [
            {
              id: "ask-2",
              kind: "question",
              createdAt: 1_765_000_000_000,
              submitting: true,
              payload: {
                callId: "ask-2",
                questions: [{ id: "ask-2:0", callId: "ask-2", index: 0, question: "Approve?", kind: "approval", multiSelect: false, options: [] }],
              },
            },
          ],
          notices: [],
        },
      },
    },
  },
  {
    name: "live, dock shows the card its running turn waits on",
    message: {
      t: "live",
      conversation: "main_u1",
      epoch: 1,
      seq: 5,
      event: {
        type: "gooko_dock",
        dock: {
          queue: [],
          handoff: [],
          notes: [],
          attention: [
            {
              id: "ask-3",
              kind: "question",
              createdAt: 1_765_000_000_000,
              inTurn: true,
              payload: {
                callId: "ask-3",
                questions: [
                  {
                    id: "ask-3:0",
                    callId: "ask-3",
                    index: 0,
                    question: "Which branch?",
                    kind: "decision",
                    multiSelect: false,
                    options: [
                      { id: "ask-3:0:0", title: "main" },
                      { id: "ask-3:0:1", title: "dev" },
                    ],
                  },
                ],
              },
            },
            {
              id: "ask-4",
              kind: "question",
              createdAt: 1_765_000_000_001,
              inTurn: true,
              payload: {
                callId: "ask-4",
                questions: [{ id: "ask-4:0", callId: "ask-4", index: 0, question: "Release today?", kind: "approval", multiSelect: false, options: [] }],
                keepsWorking: true,
              },
            },
          ],
          notices: [],
        },
      },
    },
  },
  {
    name: "live, dock offers the last reply's quick replies",
    message: {
      t: "live",
      conversation: "main_u1",
      epoch: 1,
      seq: 5,
      event: {
        type: "gooko_dock",
        dock: { queue: [], handoff: [], notes: [], attention: [], notices: [], next: { callId: "call-9", replies: ["继续 P1", "先停一下"] } },
      },
    },
  },
  {
    name: "live, dock cleared",
    message: {
      t: "live",
      conversation: "main_u1",
      epoch: 1,
      seq: 5,
      event: {
        type: "gooko_dock",
        dock: { queue: [], handoff: [], notes: [], attention: [], notices: [] },
      },
    },
  },
  // One run as a watching app gets it, in order: a thought, a tool with its output, the answer.
  ...liveSamples.map((event, at) => ({
    name: `live, ${liveSampleName(event)}`,
    message: { t: "live" as const, conversation: "s-1", epoch: 3, seq: 10 + at, event },
  })),
  { name: "entry", message: { t: "entry", conversation: "s-1", epoch: 3, seq: 2, entry: mediaEntry } },
  { name: "entry, tool calls with their step labels", message: { t: "entry", conversation: "s-1", epoch: 3, seq: 17, entry: stepsEntry } },
  ...receiptEntries.map((entry) => ({
    name: `entry, a result with its receipt (${entry.receipt.kind})`,
    message: { t: "entry" as const, conversation: "main_u1", epoch: 3, seq: entry.seq, entry },
  })),
  {
    name: "entry, an ask_user result answered in its turn",
    message: {
      t: "entry",
      conversation: "main_u1",
      epoch: 3,
      seq: 30,
      entry: {
        seq: 30,
        id: "e-ask-answered",
        timestamp: 1_765_440_040_000,
        kind: "tool_result",
        callId: "ask-3",
        toolName: "ask_user",
        isError: false,
        durationMs: 41_000,
        answers: [{ question: "Which branch?", answer: "dev" }],
        output: '{"ok":true,"status":"answered","answers":[{"question":"Which branch?","answer":"dev"}]}',
      },
    },
  },
  { name: "entry_updated", message: { t: "entry_updated", conversation: "s-1", epoch: 3, seq: 3, mediaRev: 2, entry: mediaEntry } },
  {
    name: "state",
    message: { t: "state", conversation: "s-1", epoch: 3, seq: 2, state: { running: true, streaming: true, turnStartedAt: 1_765_000_090_400 } },
  },
  { name: "history", message: { t: "history", conversation: "s-1", entries: [userEntry] } },
  { name: "ack, accepted", message: { t: "ack", key: "k1", status: "accepted", disposition: "started" } },
  { name: "ack, refused while busy", message: { t: "ack", key: "k2", status: "failed", error: "Too many sessions are running", busy: true } },
  {
    name: "ack, a stop that took waiting messages with it",
    message: {
      t: "ack",
      key: "k3",
      status: "accepted",
      dropped: [
        {
          id: "q-1",
          mode: "steer",
          text: "look at this",
          files: [sampleImageFile],
          createdAt: 1765432100000,
        },
        { id: "q-2", mode: "follow_up", text: "then that", createdAt: 1765432200000 },
      ],
    },
  },
  { name: "response", message: { t: "response", key: "r1", result: { ok: true } } },
  { name: "response, conversation records", message: { t: "response", key: "r3", result: conversationRecords } },
  { name: "response, failed", message: { t: "response", key: "r2", error: "Not found" } },
  { name: "error", message: { t: "error", message: "bad request" } },
  { name: "paired", message: { t: "paired", deviceId: "dev-9", token: "t".repeat(40) } },
  { name: "pair_failed", message: { t: "pair_failed", reason: "expired" } },
  { name: "pair_share", message: { t: "pair_share", offers: [{ share: "s".repeat(43), proof: "p".repeat(86) }] } },
];

test("the protocol samples the iOS tests decode are the ones written here", () => {
  const text = `${JSON.stringify(samples, null, 2)}\n`;
  if (process.env.GOOKO_UPDATE_FIXTURES === "1") writeFileSync(FIXTURE, text);
  // Compared as values: the formatter may lay the file out differently.
  assert.deepEqual(
    JSON.parse(readFileSync(FIXTURE, "utf8")),
    JSON.parse(text),
    "test/fixtures/protocol-samples.json is stale: GOOKO_UPDATE_FIXTURES=1 node --test test/protocol-samples.test.ts",
  );
  assert.equal(new Set(samples.map((s) => s.name)).size, samples.length);
});

test("every kind of live event has a sample", () => {
  const sampled = new Set(samples.flatMap((s) => (s.message.t === "live" ? [s.message.event.type] : [])));
  assert.deepEqual([...sampled].sort(), Object.keys(LIVE_KINDS).sort());
  const updates = new Set(
    samples.flatMap((s) => (s.message.t === "live" && s.message.event.type === "message_update" ? [s.message.event.assistantMessageEvent.type] : [])),
  );
  assert.deepEqual([...updates].sort(), ["text_delta", "text_end", "text_start", "thinking_delta", "thinking_end", "thinking_start"]);
});
