// The client protocol (docs/architecture.md, "Client protocol"): per conversation, a snapshot and then numbered updates. A client that sees a
// gap in `seq` or a new `epoch` subscribes again and gets a fresh snapshot. Commands carry an idempotency key.
import type { ClientLanguage } from "./client-errors.ts";
import type { CuaInstallState } from "./shared/cua-driver.ts";
import type { DraftPart, DraftToolCall } from "./shared/draft-parts.ts";
import type { ToolReceipt } from "./shared/receipts.ts";
import type { SystemTrigger, TriggerLine } from "./shared/system-trigger.ts";
import type { ToolStep } from "./shared/tool-step.ts";

/** Unified file descriptor shared across protocol v12, storage projection, and HTTP APIs. */
export interface FileObject {
  /** 64-char lowercase hex SHA-256 content id. */
  readonly id: string;
  /** Display filename (e.g. "design.png", "report.pdf"). */
  readonly name: string;
  /** Standard MIME type (aligned with Vercel AI SDK FileUIPart.mediaType). */
  readonly mediaType: string;
  readonly size: number;
  readonly width?: number;
  readonly height?: number;
  readonly durationMs?: number;
  /** Video keyframe timestamps in ms (only for uploaded videos). */
  readonly frames?: readonly number[];
  /** Host real path at archive time (ONLY for host workspace files; never set for uploads or avatars). */
  readonly sourcePath?: string;
  /** Optional 1-based line number from a markdown link anchor (`#L42`). */
  readonly line?: number;
}

/** Client-supplied file reference on write requests (server validates ownership & hydrates full `FileObject`). */
export interface FileInputSpec {
  readonly id: string;
  readonly name?: string;
}

/** One file or screenshot produced by a tool result. */
export interface ToolFileItem {
  readonly file: FileObject;
  /** Distinguishes inline resized model-read images from path-referenced tool screenshots for dedup. */
  readonly source: "inline" | "path";
}

/** Who originated a conversation input (`commands.origin` & `entries.origin`). */
export type InputOrigin = "owner" | "system" | `assistant:${string}`;

/** What kind of turn-starting input this is (`commands.intent` & `entries.intent`). */
export type InputIntent = "chat" | "answer" | "handover" | "secret_resume" | "peer" | "job" | "pr_follow" | "notes_wake" | "greet";

export interface JobOutcomeDetail {
  readonly id: string;
  readonly description: string;
  readonly command?: string;
  readonly outcome: string;
  readonly duration?: string;
  readonly exitCode?: number;
  readonly failed: boolean;
  readonly logPath?: string;
  readonly tail?: string;
}

export interface SecretOutcomeDetail {
  readonly name: string;
  readonly action: "authorized" | "cancelled";
}

export interface AnswerItem {
  readonly header?: string;
  readonly question: string;
  readonly answer: string;
  readonly skipped?: boolean;
}

export type InputDetails =
  | { readonly kind: "job"; readonly jobs: readonly JobOutcomeDetail[]; readonly failed: boolean }
  | {
      readonly kind: "pr_follow";
      readonly prNumbers: readonly number[];
      readonly failedChecks: number;
      readonly hasConflict: boolean;
      readonly commentCount: number;
      readonly summaryBody: string;
    }
  | { readonly kind: "handover"; readonly taskId?: string; readonly title: string; readonly project?: string }
  | { readonly kind: "secret_resume"; readonly items: readonly SecretOutcomeDetail[] }
  | { readonly kind: "answer"; readonly request: string; readonly answers: readonly AnswerItem[]; readonly note?: string }
  | { readonly kind: "peer"; readonly assistantId: string; readonly conversationId: string; readonly name: string };

/** Server-recorded origin and intent used internally during projection. */
export interface EntryFrom {
  readonly origin: InputOrigin;
  readonly intent: InputIntent;
  readonly name?: string;
  readonly id?: string;
  readonly conversationId?: string;
}

export type ModelErrorKind = "quota" | "context_length" | "rate_limit" | "overloaded" | "auth" | "timeout" | "network" | "server" | "rejected";

/** Static per-entry abnormal stop state on an assistant entry (cross-entry `cut` is computed by clients from `expectingTools`). */
export type EntryStop =
  | {
      readonly kind: "aborted";
      readonly leakedToolCall?: string;
      /** The turn's calls whose failed result is the stop's doing, by call id (protocol 17, `src/shared/turn-tally.ts`): shown as broken off, not failed. */
      readonly brokenOff?: readonly string[];
    }
  | { readonly kind: "length" }
  | { readonly kind: "error"; readonly errorKind?: ModelErrorKind; readonly message: string; readonly raw: string };

/** One nested tool call trace inside a tool result (codemode `nestedCalls` or subagent `details.toolCalls`). */
export interface ProjectedNestedCall {
  readonly id: string;
  readonly name: string;
  readonly summary?: string;
  readonly argumentsBytes?: number;
  readonly status: "ok" | "error" | "unfinished";
  readonly durationMs?: number;
  readonly error?: string;
}

export interface ProjectedNestedCalls {
  readonly calls: readonly ProjectedNestedCall[];
  /** False when the host truncated a codemode call trace. */
  readonly complete: boolean;
}

/** Structured content parts inside a projected assistant entry. */
export type AssistantPart =
  | { readonly type: "thinking"; readonly text: string }
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "tool_call";
      readonly callId: string;
      readonly name: string;
      /** Cut for the wire (a `write`'s file body): what a row shows when opened. */
      readonly args: unknown;
      /** What the call does, as a step of the process: worked out on the server from its whole arguments. */
      readonly step: ToolStep;
      /** Pre-validated questions when `name === "ask_user"`, avoiding duplicated client schema parsing. */
      readonly questions?: readonly PendingDecisionQuestion[];
    };

export interface ProjectedNotesHeadline {
  readonly finding?: { readonly title: string; readonly text: string };
  readonly member?: { readonly person: string; readonly assistant: string };
}

export interface ProjectedNotesRest extends ProjectedNotesHeadline {
  readonly body: string;
  readonly preview: string;
  readonly count: number;
  readonly time?: string;
}

/** Server-projected custom notice entry (routine report, extension error, dream report, or background notes/cards). */
export type ProjectedNotice =
  | { readonly kind: "routine_result"; readonly name?: string; readonly conversationId?: string; readonly body: string }
  | { readonly kind: "extension_error"; readonly extensionPath?: string; readonly event?: string; readonly body: string }
  /** `preview`: the body on one line (protocol 17); the same as `body` when there is nothing more to open. */
  | { readonly kind: "dream"; readonly body: string; readonly preview?: string }
  | ({
      readonly kind: "notes";
      readonly count: number;
      readonly time?: string;
      readonly preview: string;
      readonly body: string;
      readonly suggestionIds?: readonly string[];
      readonly cards?: readonly RunResultCard[];
      /** Leftover notes beneath `cards`, already filtered by conversation kind and `suggestionIds`. */
      readonly rest?: ProjectedNotesRest;
    } & ProjectedNotesHeadline);

/**
 * What a message replies to (protocol 17): a passage of the same conversation, as its reader saw it, and the entry it
 * is from, to go back to. Cleaned, cut and put to the model by the server alone (`src/shared/message-quote.ts`).
 */
export interface MessageQuote {
  readonly text: string;
  readonly seq?: number;
}

interface ProjectedEntryBase {
  readonly seq: number;
  /** Stable Pi session entry id. */
  readonly id: string;
  /** Epoch milliseconds when Pi stored this entry. */
  readonly timestamp?: number;
}

/**
 * One stored entry of a conversation projected for clients (protocol v12): strict discriminated union by `kind`.
 * Raw Pi JSONL stays untouched in SQLite; hidden runtime plumbing emits a minimal `{ seq, id, kind: "hidden" }`
 * placeholder so clients keep contiguous `seq` range algebra in their local history caches.
 */
export type ProjectedEntry =
  | (ProjectedEntryBase & {
      readonly kind: "hidden";
    })
  | (ProjectedEntryBase & {
      readonly kind: "user";
      /** The key of the command that sent it, by which an app knows its own message is stored (protocol 19). */
      readonly key?: string;
      /** Clean user text projected from `commands.message` (when command-linked) with hidden markers and peer prefixes stripped. */
      readonly text: string;
      /** Unified uploaded images, videos, documents, and inline images. */
      readonly files?: readonly FileObject[];
      readonly quote?: MessageQuote;
      readonly peer?: { readonly id: string; readonly conversationId: string; readonly name: string };
      readonly answers?: readonly AnswerItem[];
    })
  | (ProjectedEntryBase & {
      readonly kind: "assistant";
      /** Text parts have archived local targets rewritten to `gooko://files/<id>[#L...]` and verified dirs/live files to `gooko://fs?path=...`. */
      readonly parts: readonly AssistantPart[];
      /** Metadata for every file referenced by this entry, keyed by `fileId`. */
      readonly files?: Readonly<Record<string, FileObject>>;
      /** Ordered `fileId` list embedded via Markdown images (`![](...)`), used for tool-image dedup and lightbox galleries. */
      readonly embeddedFileIds?: readonly string[];
      /** What the turn says the owner has to do next (`<!--gooko:todo …-->`), already cleaned and capped. */
      readonly todo?: string;
      /**
       * How long this message's thinking took, for its first thought: the time from the entry stored before it, by the
       * thought's share of what the message wrote (`src/shared/step-time.ts`). Absent without a thought or a time.
       */
      readonly thinkingMs?: number;
      /**
       * How long the turn had taken when this was stored (protocol 17, `src/shared/turn-tally.ts`): a settled turn took
       * what its last message or result says. Absent when it says nothing (under a second, over a day).
       */
      readonly turnMs?: number;
      readonly stop?: EntryStop;
      /** True when Pi stopped with `stopReason === "toolUse"` (clients compute `cut` when tools remain unanswered after streaming ends). */
      readonly expectingTools?: true;
      readonly tooLarge?: true;
    })
  | (ProjectedEntryBase & {
      readonly kind: "tool_result";
      readonly callId: string;
      readonly toolName?: string;
      /** True when the tool failed (`isError === true` or JSON body with `ok: false`). */
      readonly isError: boolean;
      readonly aborted?: true;
      /**
       * How long the call took: the time measured at `tool_execution_end`, otherwise from the message that called it
       * to this result when that says something (`src/shared/step-time.ts`). Clients show it as given.
       */
      readonly durationMs?: number;
      /** The turn's time so far, as on a message. */
      readonly turnMs?: number;
      /**
       * What the call changed for good (a memory file, a project, a skill…), in a person's own Gooko, joined with what
       * its turn changed of the same thing before (protocol 17): the last one of a `key` stands for the turn's.
       */
      readonly receipt?: ToolReceipt;
      /** An `ask_user` card answered while its turn waited (protocol 14): what was chosen, drawn where the call was. */
      readonly answers?: readonly AnswerItem[];
      readonly output?: string;
      readonly nestedCalls?: ProjectedNestedCalls;
      readonly files?: readonly ToolFileItem[];
      readonly tooLarge?: true;
    })
  | (ProjectedEntryBase & {
      readonly kind: "trigger";
      /** As on a user's message. */
      readonly key?: string;
      readonly intent: "job" | "pr_follow" | "handover" | "secret_resume";
      readonly name: string;
      /** True when folded into the following assistant turn's process header (`turn-trigger`); false for standalone `quiet-line`. */
      readonly absorb: boolean;
      /** What it says as one line, for the apps to word (protocol 17, `src/shared/system-trigger.ts`). */
      readonly line: TriggerLine;
      /**
       * What the turn's wake-ups up to this one say together, when it is not the turn's first (protocol 17,
       * `src/shared/turn-tally.ts`): the last one's stands for the turn.
       */
      readonly lines?: readonly TriggerLine[];
      /** A job's outcomes are drawn from it. The rest of it only an app from before `line` reads. */
      readonly details?: InputDetails;
      /** Markdown that opens under the line; empty when there is no more to say. */
      readonly body: string;
    })
  | (ProjectedEntryBase & {
      readonly kind: "notice";
      readonly notice: ProjectedNotice;
    })
  | (ProjectedEntryBase & {
      readonly kind: "compaction";
      readonly summary: string;
    });

export interface ConversationPrSummary {
  readonly number: number;
  readonly url: string;
  readonly state: string;
  readonly draft: boolean;
  readonly checks?: "pass" | "fail" | "pending";
}

/**
 * The one state a pull request shows, wherever it shows: its color and its word. Worked out by the server
 * (src/shared/pr-tone.ts): merged or closed first, then its checks, then whether it is a draft.
 */
export type PrTone = "open" | "draft" | "closed" | "merged" | "failed" | "pending";

/** A session's pull request as the apps get it. */
export interface PrBadge extends ConversationPrSummary {
  readonly tone: PrTone;
}

export type SetupStepId = "fetch" | "worktree" | "copy" | "setup";
export type SetupStepState = "pending" | "running" | "done" | "failed" | "skipped";

export interface SetupStepProgress {
  readonly id: SetupStepId;
  /** The source folder a `copy` or `setup` step runs for (its name), when the session has several worktrees. */
  readonly folder?: string;
  readonly state: SetupStepState;
  readonly startedAt?: number;
  readonly finishedAt?: number;
  readonly detail?: string;
}

export interface SetupProgress {
  readonly steps: readonly SetupStepProgress[];
  readonly queued?: boolean;
  readonly warmed?: boolean;
  readonly log?: string;
  readonly canRetry: boolean;
  readonly canSkip: boolean;
  readonly canCancel: boolean;
}

export interface SessionRunnerState {
  readonly configured: boolean;
  readonly status: "idle" | "running" | "exited" | "stopped";
  readonly startedAt?: number;
  readonly finishedAt?: number;
  readonly exitCode?: number | null;
  readonly urls: readonly string[];
  readonly log: string;
}

export interface PrCheckItem {
  readonly name: string;
  readonly status: "pass" | "fail" | "pending";
  readonly url?: string;
}

export interface PrInfo {
  readonly number: number;
  readonly url: string;
  readonly title?: string;
  readonly state: string;
  readonly draft: boolean;
  readonly baseRef?: string;
  readonly headRef?: string;
  readonly mergeable?: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  readonly mergeStateStatus?: string;
  readonly reviewDecision?: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | "";
  readonly commentCount?: number;
  readonly author?: string;
  /** The PR's head commit (when it was merged: the last commit GitHub took). */
  readonly headSha?: string;
  readonly additions?: number;
  readonly deletions?: number;
  readonly checks?: {
    readonly total: number;
    readonly passed: number;
    readonly failed: number;
    readonly pending: number;
    readonly items: readonly PrCheckItem[];
  };
}

/**
 * What a session's work can go on with, from its folder, its pull request and its task (src/sessions/next-steps.ts):
 * `resolve_conflicts`, `fix_ci`, `address_reviews` and `open_pr` are messages to the assistant, `merge` merges the pull
 * request, `finish` marks the task done.
 */
export type SessionStepKind = "resolve_conflicts" | "fix_ci" | "address_reviews" | "merge" | "open_pr" | "finish";

export interface SessionStep {
  readonly kind: SessionStepKind;
  /** The message to send as the person's own, in the language they read the app in. None: the app does the step itself. */
  readonly prompt?: string;
  /** Why it is offered, when the button alone does not say (what the assistant wrote as it proposed to finish). */
  readonly note?: string;
}

export interface SessionCommitInfo {
  readonly hash: string;
  readonly shortHash: string;
  readonly subject: string;
  readonly body?: string;
  readonly author: string;
  readonly timestamp: number;
  readonly files?: number;
  readonly added?: number;
  readonly removed?: number;
}

export interface SessionDiffFile {
  readonly status: string;
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly binary?: boolean;
}

export interface SessionDiffResponse {
  readonly scope: "working" | "branch";
  readonly files: readonly SessionDiffFile[];
  readonly totalAdded: number;
  readonly totalRemoved: number;
  readonly selectedFile?: string;
  readonly patch?: string;
  readonly binary?: boolean;
  readonly truncated?: boolean;
}

export interface SessionWorkspace {
  readonly repo: string;
  readonly name: string;
  /** Key of the project source folder it belongs to (`GOOKO_DIR_<key>`); unset for folders attached ad hoc. */
  readonly folder?: string;
  readonly path: string;
  readonly git: boolean;
  readonly worktree: boolean;
  readonly branch?: string;
  readonly base?: string;
  readonly primary?: boolean;
}

export interface SessionFolderWorktreeInput {
  readonly repo: string;
  readonly worktree: boolean;
  readonly base?: string;
  readonly branch?: string;
}

export interface ConversationInfo {
  readonly id: string;
  readonly kind: "main" | "assistant" | "session" | "run";
  readonly title: string;
  readonly cwd: string;
  readonly project?: string;
  readonly branch?: string;
  /** Who opened it: the owner, or Gooko. */
  readonly origin: "owner" | "gooko";
  /** Session setup: worktree and dependencies being prepared, ready, or failed. */
  /** `archived`: not among `conversations` (a finished task whose folder was put away, a run that ended). */
  readonly setup: "preparing" | "ready" | "failed" | "archived";
  /** A session is a task: when it was finished. */
  readonly doneAt?: number;
  readonly setupStage?: SetupStepId;
  readonly error?: string;
  /** Running a turn now. */
  readonly running: boolean;
  /**
   * When that run opened (ms, the server's clock). For an app before protocol 19, which counts a live turn from it;
   * later ones have `ConversationState.turnStartedAt`. Goes when MIN_CLIENT_PROTOCOL reaches 19.
   */
  readonly runStartedAt?: number;
  /** Background shell commands running in this conversation now (`src/jobs/jobs.ts`). */
  readonly runningJobs?: number;
  /** Finished background commands waiting to be handed to the model (deferred while busy or awaiting input). */
  readonly pendingJobs?: number;
  readonly createdAt: number;
  readonly extraDirs: readonly string[];
  readonly workspaces?: readonly SessionWorkspace[];
  /** provider/model. */
  readonly model?: string;
  /** Finished a run the owner has not looked at. */
  readonly unread: boolean;
  /** The first message, when it was never handed to the agent (to resend). */
  readonly unsentMessage?: string;
  readonly unsentFiles?: readonly FileObject[];
  /** Last stored activity (ms), or creation time. */
  readonly updatedAt: number;
  /** The newest message, one line. */
  readonly preview?: string;
  /** The person it belongs to; the server sends each device only its person's (docs/multi-user.md). */
  readonly userId: string;
  /** A person's own Gooko with an avatar of its own (left out: the default Gooko). */
  readonly avatar?: AvatarSpec;
  /** Device that most recently sent a message/command to this conversation (for multi-device notification routing). */
  readonly lastClientDeviceId?: string;
  /** Last known PR status for this session (populated asynchronously when inspected). */
  readonly pr?: PrBadge;
}

export type UserRole = "owner" | "member";

/** One shape of an avatar, in a 320 × 320 square (src/avatar.ts). */
export type AvatarShape =
  | { readonly kind: "path"; readonly d: string; readonly fill: string }
  | { readonly kind: "circle"; readonly cx: number; readonly cy: number; readonly r: number; readonly fill: string }
  | {
      readonly kind: "ellipse";
      readonly cx: number;
      readonly cy: number;
      readonly rx: number;
      readonly ry: number;
      /** Degrees around its own center. */
      readonly rotate?: number;
      readonly fill: string;
    };

/** An avatar in Gooko's style: a background and a few flat shapes, drawn by every app (src/avatar.ts). */
export interface AvatarArt {
  readonly v: 1;
  readonly bg: string;
  /** Drawn mirrored left to right. */
  readonly mirror?: boolean;
  readonly shapes: readonly AvatarShape[];
}

/** The pictures that come with Gooko: `gooko` is only a person's own Gooko's. */
export type AvatarPresetId = "gooko" | "starlight";

/**
 * How Gooko or an assistant looks (src/avatar-spec.ts). Left out: the default, Gooko's picture for a person's own
 * Gooko and the initials for an assistant.
 */
export type AvatarSpec =
  | { readonly kind: "preset"; readonly id: AvatarPresetId }
  | { readonly kind: "art"; readonly art: AvatarArt }
  /** A picture the person chose, kept in the unified files store: a PNG, square, at most 512 px. */
  | { readonly kind: "image"; readonly fileId: string }
  | { readonly kind: "monogram" };

/**
 * The wire protocol's version. The server sends it in `welcome` (`host.protocol`), a client in `hello`; raise it when a
 * change needs the other side to know it. The apps and the server are updated separately: an app that meets a server of
 * another version says so (apps/desktop/src/protocolCompat.ts) instead of working around it.
 */
export const PROTOCOL_VERSION = 19;

/**
 * The oldest app protocol the server still sends conversations to (docs/guardrails/protocol-and-projection.md, I8). An
 * app below it is welcomed and answered, but sent no conversation: it could not read one. Kept below PROTOCOL_VERSION
 * only while what the server sends still reads as every version from it: fields the apps always got still sent, with
 * the same JSON type, and no value of a closed set they do not know. `test/protocol-window.test.ts` holds the server
 * to each version's frozen samples and values (`test/fixtures/protocol-samples-p<N>.json`, `protocol-values-p<N>.json`).
 * Raise it, up to PROTOCOL_VERSION, for a change an older app cannot read.
 */
export const MIN_CLIENT_PROTOCOL = 16;

/**
 * Whether an app that says `protocol` in its `hello` is sent conversations (snapshots, updates, history). One that names
 * none predates the handshake (the desktop app before it, the iOS app before 0.2.1), and is sent them as before.
 */
export function clientReadsConversations(protocol: number | undefined, min: number = MIN_CLIENT_PROTOCOL): boolean {
  return protocol === undefined || protocol >= min;
}

/** The person a connected device belongs to, sent in `welcome`. */
export interface UserInfo {
  readonly id: string;
  readonly name: string;
  readonly role: UserRole;
}

export type DevicePlatform = "macos" | "ios" | "android" | "windows" | "linux" | "web" | "unknown";

/**
 * A notification the server decided this desktop should show (src/push/routing.ts): the same event an iPhone gets as a
 * push, with the same title and body. The app only draws it (its avatar, by the conversation) and opens the conversation.
 */
export interface DesktopNotification {
  readonly conversationId: string;
  readonly title: string;
  readonly body: string;
  readonly kind: "reply" | "routine" | "ask_user";
  /** In the person's quiet hours: shown without a sound, as the phone gets it silently (an older app ignores it). */
  readonly quiet?: boolean;
  /** An emergency an agent marked: with a sound at any hour, and shown with Gooko in front too unless this conversation
   * is the one on screen (an older app shows it as any other). */
  readonly timeSensitive?: boolean;
}

/** OS-level presence state reported by desktop (via powerMonitor + window focus) and iOS clients. */
export type ClientPresenceState = "focused" | "present" | "away";

/** Server-authoritative identity of one connected client socket. */
export interface ClientContext {
  readonly deviceId: string;
  /** The language the client asked for, for errors it shows (src/client-errors.ts). */
  readonly language?: ClientLanguage;
  /** The client's PROTOCOL_VERSION, from its `hello` (missing: an app from before the handshake). */
  readonly protocol?: number;
  /** The person the device belongs to (src/accounts.ts). */
  readonly userId: string;
  readonly role: UserRole;
  readonly deviceName: string;
  /**
   * The app runs on the host itself: its socket comes from the host and its `hello` showed the host's local
   * credential. A device that reaches the host through a tunnel ending there is not local.
   */
  readonly isLocal: boolean;
  readonly platform: DevicePlatform;
  readonly remoteAddress: string;
  readonly connectedAt: number;
  readonly lastActiveAt: number;
}

/** Host push capability advertised in `welcome.host.push`. */
export interface HostPushInfo {
  readonly modes: readonly ("direct" | "relay")[];
  readonly directTopics?: readonly string[];
  readonly relayUrl?: string;
}

/** Calling device's push registration status advertised in `welcome.self.push`. */
export interface ClientPushStatus {
  readonly status: "active" | "missing" | "refresh_required" | "error";
  readonly mode?: "direct" | "relay";
  readonly keyVersion?: number;
  readonly tokenHash?: string;
  readonly expiresAt?: number;
  readonly lastError?: string;
}

/** Instance APNs configuration view (private key is never returned). */
export interface PushConfigView {
  readonly available: boolean;
  readonly modes: readonly ("direct" | "relay")[];
  readonly keyId?: string;
  readonly teamId?: string;
  readonly defaultTopic?: string;
  readonly hasPrivateKey?: boolean;
}

/** Per-person iOS push preferences (`users/<id>/settings.json`). */
export interface PersonPushSettings {
  readonly enabled: boolean;
  readonly alwaysPushToPhone: boolean;
  readonly sessionAskUser: boolean;
}

export interface RegisterPushParams {
  readonly mode: "direct" | "relay";
  readonly environment?: "production" | "sandbox";
  readonly token?: string;
  readonly topic?: string;
  readonly relayUrl?: string;
  readonly relayToken?: string;
  readonly pushKeyBase64: string;
  readonly keyVersion: number;
}

/** Client's own server-verified connection identity, sent in `welcome`. */
export interface ClientSelfInfo {
  readonly deviceId: string;
  readonly user: UserInfo;
  readonly deviceName: string;
  readonly isLocal: boolean;
  readonly platform: DevicePlatform;
  readonly push?: ClientPushStatus;
}

/** Server host metadata, sent in `welcome`. */
export interface HostInfo {
  /**
   * Changes when stored history was rewritten on the server (kv `history_generation`, set by hand after such a change):
   * a device that cached history under another value drops its cache.
   */
  readonly historyGeneration: string;
  /** The server's PROTOCOL_VERSION (missing: a server from before the handshake). */
  readonly protocol?: number;
  readonly name: string;
  readonly platform: string;
  readonly lanAddresses: readonly string[];
  /**
   * The port the server listens on, which `lanAddresses` are reached at.
   * A device connected through a public name on another port must not take that port for them.
   */
  readonly port?: number;
  readonly publicUrls: readonly string[];
  readonly push?: HostPushInfo;
  /** What a person may attach (missing: a server from before the field, which still refuses what is over its own). */
  readonly uploads?: UploadLimits;
}

/** What the server takes as attachments, so an app can refuse a file before sending it. No app has numbers of its own. */
export interface UploadLimits {
  /** The size of one file, of whatever type. */
  readonly maxFileBytes: number;
  /** How many files go with one message. */
  readonly maxFiles: number;
}

/** One currently connected device, broadcast in `welcome` and `presence`. */
export interface OnlineDeviceInfo {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly isLocal: boolean;
  readonly platform: DevicePlatform;
  readonly state?: ClientPresenceState;
  readonly connectedAt: number;
  readonly lastActiveAt: number;
}

/** The colors of one theme in an assistant's chat, each `#rrggbb`. */
export interface AssistantShades {
  /** The person's own messages, at rest and hovered; their text is near white in both themes. */
  readonly bubble: string;
  readonly bubbleHover: string;
  /** The send button and the arrow on it. */
  readonly send: string;
  readonly onSend: string;
}

/** The colors of an assistant's chat, worked out by the server (src/shared/assistant-color.ts), so every app shows the same. */
export interface AssistantTint {
  readonly light: AssistantShades;
  readonly dark: AssistantShades;
}

export interface AssistantInfo {
  /** Whose assistant it is. */
  readonly userId: string;
  readonly id: string;
  readonly conversationId: string;
  readonly name: string;
  readonly description: string;
  readonly soul: string;
  readonly avatar?: AvatarSpec;
  /** The color its person chose, a name in `ASSISTANT_COLORS`; left out, it follows the avatar. */
  readonly color?: string;
  /** The colors `color` or the avatar gives its chat (left out by a server from before 0.3.6). */
  readonly tint?: AssistantTint;
  readonly model?: string;
  readonly thinking?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/**
 * A long-term conversation's assistant as its panel shows it (`assistant_profile`), the person's own Gooko or another
 * one alike. `save_assistant_profile` takes any of the fields and answers with the whole.
 */
export interface AssistantProfile {
  readonly conversationId: string;
  /** Its id, as a routine names it (`ScheduleInfo.assistant`); left out for the person's own Gooko, as there. */
  readonly assistant?: string;
  readonly name: string;
  /** Left out for the person's own Gooko, which has none. */
  readonly description?: string;
  /** SOUL.md. */
  readonly soul: string;
  readonly avatar?: AvatarSpec;
  readonly color?: string;
  readonly tint?: AssistantTint;
}

/** What an assistant remembers (`assistant_memory`). */
export interface AssistantMemory {
  /** From its conversations lately, not yet sorted into a file; newest first. */
  readonly notes: readonly MemoryNote[];
  /** Last changed first. */
  readonly files: readonly { readonly path: string; readonly title: string; readonly updatedAt: number }[];
}

export interface MemoryNote {
  readonly text: string;
  /** `YYYY-MM-DD`. */
  readonly day?: string;
  /** The message it came from. */
  readonly seq?: number;
}

/** One of them, with `file` (`assistant_memory`). */
export interface AssistantMemoryFile {
  readonly path: string;
  readonly title: string;
  /** Markdown. */
  readonly text: string;
}

export interface ProjectFolderInfo {
  readonly path: string;
  readonly name: string;
  /** Unique within the project, upper case: scripts and sessions see the folder as `GOOKO_DIR_<key>`. */
  readonly key: string;
  readonly git: boolean;
  readonly primary: boolean;
  readonly base?: string;
  /** Whether new sessions create a worktree for this git folder by default. */
  readonly defaultWorktree: boolean;
  /** Git-ignored file globs copied into this folder's new worktrees (empty: its `.worktreeinclude`, if any). */
  readonly copyFiles: readonly string[];
  /** Setup script file run in this folder's new worktrees. */
  readonly setupFile?: string;
  /** Archive script file run in this folder's worktrees before they are removed. */
  readonly archiveFile?: string;
}

export interface ProjectFolderDetail extends ProjectFolderInfo {
  readonly scripts: {
    readonly setup: ProjectScriptDetail;
    readonly archive: ProjectScriptDetail;
  };
}

export interface ProjectInfo {
  /** Whose project it is. */
  readonly userId: string;
  readonly id: string;
  readonly title: string;
  /** Primary folder path (folders[0].path). */
  readonly path: string;
  /** Ordered source folders (index 0 is Primary). */
  readonly folders: readonly ProjectFolderInfo[];
  /** Whether the primary folder is a git repo. */
  readonly git: boolean;
  /** Whether any source folder in this project is a git repo. */
  readonly hasGit: boolean;
  /** New sessions get a worktree by default. */
  readonly worktree: boolean;
  readonly base?: string;
  /** The project's own branch prefix ("": the settings' one applies). */
  readonly branchPrefix: string;
  /** A start/dev script file is configured (on-demand per session). */
  readonly startFile?: string;
  /** Background pre-warmed worktree pool enabled for this git project. */
  readonly warmPool?: boolean;
  /** Whether a pre-warmed worktree is currently ready to claim. */
  readonly warmReady?: boolean;
  readonly env: Readonly<Record<string, string>>;
  readonly instructions?: string;
}

export interface ProjectScriptDetail {
  readonly content: string;
  readonly path?: string;
  readonly source: "file" | "inline" | "none";
  readonly sharedWith: readonly string[];
}

export interface ProjectNotesInfo {
  readonly path: string;
  readonly count: number;
  readonly updatedAt?: number;
}

export interface ProjectDetail {
  readonly id: string;
  readonly title: string;
  /** Primary folder path (folders[0].path). */
  readonly path: string;
  /** Ordered source folders (index 0 is Primary), each with its own setup and archive scripts. */
  readonly folders: readonly ProjectFolderDetail[];
  /** Whether the primary folder is a git repo. */
  readonly git: boolean;
  /** Whether any source folder in this project is a git repo. */
  readonly hasGit: boolean;
  readonly worktree: boolean;
  readonly warmPool: boolean;
  readonly warmReady?: boolean;
  readonly base?: string;
  readonly branchPrefix: string;
  readonly worktrees: string;
  readonly env: Readonly<Record<string, string>>;
  readonly instructions?: string;
  readonly scripts: {
    readonly start: ProjectScriptDetail;
  };
  readonly notes?: ProjectNotesInfo;
  /** Whether its pull requests are followed without asking; absent: as `inherited` says. */
  readonly autoFollowPrs?: boolean;
  readonly inherited: {
    readonly branchPrefix: string;
    readonly worktreeRoot: string;
    readonly autoFollowPrs: boolean;
  };
}

export interface CopyFilesPreview {
  /** Set when the folder has no rules and these come from its `.worktreeinclude`. */
  readonly source?: "worktreeinclude";
  readonly files: readonly { readonly path: string; readonly size: number }[];
  readonly totalFiles: number;
  readonly totalBytes: number;
  readonly truncated: boolean;
  readonly overLimit?: string;
}

/**
 * `manual`: no schedule, runs only when started by hand. `watch`: a follow-up, checked from `runAt` on with growing
 * gaps until it has something to tell its person or `untilAt` passes.
 */
/**
 * Where a task stands for its person: the one place it is listed in. Worked
 * out by the server (src/tasks/state.ts `attentionOf`), first that holds: blocked, parked, yours, running, news, quiet.
 * A client only draws it; it never works one out from other fields.
 */
export type TaskAttention = "blocked" | "yours" | "news" | "running" | "parked" | "quiet" | "done";

/**
 * Why a task is where it is, and what its row says. `blocked`: question, failed. `yours`: todo, ready (can be
 * finished), woke (set aside until a time that came). `news`: reply. `running`: running. `parked`: parked. `quiet`:
 * idle. `done`: done.
 */
export type TaskReason = "question" | "failed" | "todo" | "ready" | "woke" | "reply" | "running" | "parked" | "idle" | "done";

/** The few words for where a task stands, as a key the apps word: its reason, or what it is busy with or waits for. */
export type TaskWord = TaskReason | "queued" | "preparing" | "jobs" | "checks" | "handing_back";

/**
 * The one muted line of a task's row, ready to be put together: `word: line` when there are both, else the one there
 * is (nothing when there is neither), then until when. What each says is decided by the server
 * (src/shared/task-view.ts); the apps word the key and write the time their person's way.
 */
export interface TaskRowText {
  readonly word?: TaskWord;
  readonly line?: string;
  /** `parked`: until when. */
  readonly until?: number;
}

/** How many tasks are stopped on their person (`blocked`), and how many have a reply they have not read: the numbers beside "For you". */
export interface TaskCounts {
  readonly waiting: number;
  readonly news: number;
}

/**
 * A task as the apps show it: a session, by where it stands for its person. The open ones come with every update, each
 * finished one until some days after (the older ones: `task_history`); its conversation, name and folder are the
 * session's (`ConversationInfo`), which is not listed any more once its folder was put away but opens all the same.
 */
export interface TaskInfo {
  /** Its conversation's id. */
  readonly id: string;
  readonly userId: string;
  /** The conversation whose list it is on: the person's Gooko or one of their assistants. */
  readonly list: string;
  readonly title: string;
  readonly summary?: string;
  readonly attention: TaskAttention;
  readonly reason: TaskReason;
  /** Where it stands in a few words (`handing_back`: to the assistant whose list it is on). */
  readonly word: TaskWord;
  /** What its row says under the title. */
  readonly row: TaskRowText;
  /**
   * What was said for its reason, which `row` words: the question, what went wrong, the to-do, the result. `woke`: the note
   * it was set aside with. `parked`: the to-do it was set aside with, if any (the note itself is `parkNote`). `idle`: who
   * or what the work waits on, if it was said.
   */
  readonly line?: string;
  /**
   * `running`: what keeps it busy (`handing_back`: its result is on its way to the assistant). `idle`: `checks` while its
   * pull request's checks run.
   */
  readonly activity?: "running" | "queued" | "preparing" | "jobs" | "checks" | "handing_back";
  /** The project it belongs to; none for work that is not in a project (grouped by its assistant instead). */
  readonly project?: string;
  /** `parked`: when its person set it aside, */
  readonly parkedAt?: number;
  /** until when, */
  readonly parkUntil?: number;
  /** and their one line on why. */
  readonly parkNote?: string;
  readonly resources?: readonly { readonly kind: string; readonly name: string; readonly link?: string }[];
  readonly doneAt?: number;
  readonly doneNote?: string;
  /** `done`: the server finished it after a week nobody touched it, not anyone's hand. */
  readonly auto?: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/**
 * Work that waits for its person to start it: what a routine or an assistant noticed, which goes away by itself when they
 * leave it, or (`asked`) what they asked to have noted, which waits. `suggestion_accept` opens the session it becomes.
 */
export interface SuggestionInfo {
  readonly id: string;
  readonly userId: string;
  /** The conversation whose list it would go on. */
  readonly list: string;
  readonly title: string;
  /** Why now. */
  readonly why?: string;
  /** What was seen. */
  readonly noticed?: string;
  /** How it would be gone about, a few steps as plain text. */
  readonly plan?: string;
  /** The person asked to have it noted for later. */
  readonly asked?: boolean;
  /** The project it is about. */
  readonly project?: string;
  /** The app its source is in (github, slack, jira…), and its address there. */
  readonly sourceApp?: string;
  readonly sourceLink?: string;
  /** A routine hung it out (else an assistant, in a conversation). */
  readonly fromRoutine?: boolean;
  readonly createdAt: number;
  /** When it goes by itself if nobody answers it (not `asked`). */
  readonly expiresAt?: number;
}

export type ScheduleKind = "cron" | "once" | "manual" | "watch";
export type ScheduleRunStatus = "running" | "ok" | "notified" | "skipped" | "blocked" | "error";
/** Where a routine's result goes: posted into its conversation, a note only when it found something, or kept in its runs. */
export type ScheduleDelivery = "conversation" | "findings" | "record";

export interface ScheduleInfo {
  readonly id: string;
  /** Whose routine it is. */
  readonly userId: string;
  readonly name: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly kind: ScheduleKind;
  readonly cronExpr?: string;
  /** When a one-time routine runs; a follow-up's first check. */
  readonly runAt?: number;
  /** A follow-up: when it stops checking if nothing came of it. */
  readonly untilAt?: number;
  readonly timezone: string;
  readonly project?: string;
  /** Optional specialist assistant slug; omitted runs as main Gooko. */
  readonly assistant?: string;
  /** Empty: the routine only runs its script, no model. */
  readonly prompt: string;
  readonly precheckScript?: string;
  readonly model?: string;
  /** Pi's thinking level for its runs; omitted: the assistant's. */
  readonly thinking?: string;
  readonly delivery: ScheduleDelivery;
  /** The most notes a day it may send its person (`findings`); omitted: no limit. */
  readonly notifyLimit?: number;
  /** Its person asked to hear from it at once: what it sends them is time-sensitive. */
  readonly timeSensitive?: boolean;
  /** Saved secret names the routine may use (its script gets them as env vars; its run through run_with_secrets). */
  readonly secrets?: readonly string[];
  /** Saved secrets its prompt or script names that it is not allowed to use (listed to the app only). */
  readonly missingSecrets?: readonly string[];
  /** The conversation whose assistant created or last edited it. */
  readonly editedIn?: string;
  readonly timeoutMinutes: number;
  readonly builtin?: string;
  readonly nextRunAt: number | null;
  /** It will not run again by itself: its one time has passed, or it is a follow-up that told its person or reached its last day (listed only). */
  readonly ended?: boolean;
  /** The next few run times (listed only); for a paused routine, when it would run once turned on. */
  readonly upcoming?: readonly number[];
  readonly lastRunAt: number | null;
  readonly lastStatus?: ScheduleRunStatus;
  readonly lastSummary?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ScheduleRunInfo {
  readonly id: number;
  readonly scheduleId: string;
  readonly conversationId?: string;
  readonly startedAt: number;
  readonly finishedAt: number | null;
  readonly status: ScheduleRunStatus;
  readonly summary?: string;
  readonly notified: boolean;
  /** The slot it was due at (scheduled runs; a late catch-up starts after it). */
  readonly scheduledAt?: number;
  readonly manual?: boolean;
  /** The conversation the result was posted into. */
  readonly deliveredTo?: string;
  /** The full result (one run's detail only). */
  readonly result?: string;
}

/** One finished run of any of a person's routines (`schedule_history`). */
export interface ScheduleHistoryRun {
  readonly schedule: string;
  readonly at: number;
  /** It failed or was blocked. */
  readonly amiss?: true;
}

export type SkillScope = "assistant" | "shared" | "project" | "builtin";

export interface SkillInfo {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly scope: SkillScope;
  readonly project?: string;
  readonly sourceLabel?: string;
  readonly enabled: boolean;
  readonly editable: boolean;
  readonly disableModelInvocation: boolean;
  readonly hasScripts: boolean;
  readonly hasReferences: boolean;
  readonly filePath: string;
  /** Another skill of this name is used instead, by its id: where both apply, only one is listed to the model. */
  readonly shadowedBy?: string;
  /** Why Pi does not load it (`enabled` is false then): its `SKILL.md` says no description, or its frontmatter cannot be read. */
  readonly problem?: "no-description" | "unreadable";
}

export interface SkillDetail extends SkillInfo {
  readonly body: string;
}

export type McpExposure = "deferred" | "codemode" | "direct" | "hidden";
export type McpTransport = "http" | "stdio";

export interface McpRoleScope {
  readonly main: boolean;
  readonly session: boolean;
  readonly run: boolean;
}

export interface AutomationControlSettings {
  readonly enabled: boolean;
  readonly scopes: McpRoleScope;
}

/** The apps of the server's Mac that conversations can use (src/mac-apps). */
export type MacAppId = "reminders" | "calendar" | "shortcuts";

/** What macOS lets Gooko do with an app: `undecided` was never asked for, `restricted` is not the person's to give. */
export type MacAppAccess = "granted" | "undecided" | "denied" | "restricted";

export interface MacAppStatus {
  readonly settings: AutomationControlSettings;
  /** Missing where macOS did not say. */
  readonly access?: MacAppAccess;
  /** macOS shows its question on the server's screen now. */
  readonly asking?: boolean;
}

export interface MacAppsStatus {
  /** The computer the server runs on: the one whose apps these are, and where macOS asks. */
  readonly host: string;
  /** Why there are none: `mac`: the server does not run on one; `app`: its Gooko.app has no part that reads them. */
  readonly unavailable?: "mac" | "app";
  readonly apps: Readonly<Record<MacAppId, MacAppStatus>>;
  /** The shortcuts that run without asking first. */
  readonly trustedShortcuts: readonly TrustedShortcut[];
}

/** A shortcut its owner chose to always let run, as it was named then. */
export interface TrustedShortcut {
  readonly id: string;
  readonly name: string;
}

/** A computer a person's agents may work on, beside the one Gooko runs on: a device of theirs whose Gooko app lets them in. */
export interface MachineInfo {
  readonly id: string;
  readonly name: string;
  /** Whether its Gooko app is connected now. */
  readonly online: boolean;
}

export type KeepAwakeMode = "off" | "running" | "always";

export interface AutomationLeaseView {
  readonly holder: string;
  readonly holderTitle?: string;
  readonly expiresAt: number;
}

export interface AutomationStatusResponse {
  readonly host: {
    readonly name: string;
    readonly platform: string;
    readonly keepAwake: {
      readonly mode: KeepAwakeMode;
      readonly active: boolean;
      readonly supported: boolean;
    };
  };
  readonly browser: {
    readonly settings: AutomationControlSettings;
    readonly available: boolean;
    /** A browser cua-driver can use (Google Chrome, Microsoft Edge or Brave) is on the host. */
    readonly chrome: boolean;
    readonly running: boolean;
    readonly profileDir: string;
    readonly tabCount: number;
    readonly lease?: AutomationLeaseView;
    readonly error?: string;
  };
  readonly computer: {
    readonly settings: AutomationControlSettings;
    readonly installed: boolean;
    readonly binaryPath?: string;
    readonly connected: boolean;
    readonly version?: string;
    readonly latestVersion?: string;
    readonly updateAvailable?: boolean;
    readonly healthOverall?: "ok" | "degraded" | "failed";
    readonly healthHints?: readonly string[];
    readonly accessibility?: boolean;
    readonly screenRecording?: boolean;
    readonly permissionsDetail?: string;
    /** The server installs the driver and asks for its permissions itself (`computer_install`, `computer_grant`); missing from one that does not. */
    readonly setup?: {
      readonly granting: boolean;
      readonly install?: CuaInstallState;
      /** macOS 27.3 and later: Accessibility is System & App Protection Override, where the person adds the driver themselves. */
      readonly addByHand?: boolean;
      /** This driver (an old one, or not the app) cannot be asked for: its person switches the permissions on. */
      readonly manual?: boolean;
    };
    readonly toolCount: number;
    readonly lease?: AutomationLeaseView;
    readonly error?: string;
  };
}

export interface McpOAuthConfig {
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly callbackPort?: number;
  readonly callbackUrl?: string;
  readonly clientRegistration?: "auto" | "dcr" | "cimd";
  readonly scope?: string;
}

/** What a client is given in place of a credential in an MCP server's settings; saved back, it means the stored one. */
export const MCP_VALUE_KEPT = "••••••••";

/**
 * Whether a person signs in to a server: `none` (a local command, or it has an Authorization header of its own),
 * `out` (not signed in; whether it asks for it shows when it is probed), `needed` (set up to sign in, and not done), `in`.
 */
export type McpSignIn = "none" | "out" | "needed" | "in";

export interface McpServerConfig {
  readonly name: string;
  readonly transport: McpTransport;
  readonly enabled: boolean;
  readonly exposure: McpExposure;
  readonly description: string;
  readonly url?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
  readonly timeout?: number;
  readonly oauth?: McpOAuthConfig;
  readonly toolExposure?: Readonly<Record<string, McpExposure>>;
  readonly scopes: McpRoleScope;
  readonly hasOAuthToken?: boolean;
  /** Shared (the owner's to change, everyone's to use) or the person's own. */
  readonly layer?: "shared" | "personal";
  /** One of the person's own that stands in for a shared server of the same name. */
  readonly replacesShared?: true;
  /** Where it points, as it may be shown: the URL without its query, or the command with credential-like arguments masked. */
  readonly summary?: string;
  readonly signIn?: McpSignIn;
  /** The saved secrets it reads when it connects. */
  readonly secretNames?: readonly string[];
}

export interface McpProbeTool {
  readonly name: string;
  readonly description?: string;
  readonly exposure?: McpExposure;
}

export interface McpProbeServer {
  readonly name: string;
  readonly state: string;
  readonly enabled: boolean;
  readonly exposure: McpExposure;
  readonly transport?: string;
  /** What went wrong, in the words of Pi or the server. */
  readonly error?: string;
  /** The same as a kind a client has words for (`src/mcp/problems.ts`); missing for one it does not know. */
  readonly problem?: McpProblem;
  readonly tools: readonly McpProbeTool[];
}

export interface McpProblem {
  readonly kind:
    | "command-missing"
    | "stopped"
    | "unreachable"
    | "timeout"
    | "key-refused"
    | "wrong-address"
    | "server-error"
    | "secret-missing"
    | "env-missing"
    | "value-failed"
    /** The GitHub CLI is not installed or not signed in: its login is the header's value. */
    | "gh-login";
  /** The command, the secret or the variable it is about. */
  readonly name?: string;
}

/** A server an import would add, as the app previews it: no value that may hold a credential. */
export interface McpImportPreview {
  readonly name: string;
  readonly transport: McpTransport | "sse";
  /** The URL without its query, or the command and its arguments with credential-like ones masked. */
  readonly summary: string;
  readonly envKeys: readonly string[];
  readonly headerKeys: readonly string[];
  /** The header and env names (and `clientSecret`) whose values the import saves as the person's secrets. */
  readonly secretKeys: readonly string[];
  /** The layer it would go to has one of this name, which the import replaces. */
  readonly alreadyConfigured?: boolean;
}

export interface DiscoveredMcpServer extends McpImportPreview {
  readonly id: string;
  readonly source: string;
  readonly sourcePath: string;
  readonly unsupported?: string;
  readonly alreadyConfigured: boolean;
}

export type SearchEntityKind = "link" | "pr" | "ticket" | "file";
export type SearchResultKind = "conversation" | "message" | SearchEntityKind;

export interface SearchConversationHit {
  readonly id: string;
  readonly kind: "main" | "assistant" | "session";
  readonly title: string;
  readonly project?: string;
  readonly branch?: string;
  readonly archived: boolean;
  readonly updatedAt: number;
  readonly preview?: string;
  readonly pr?: PrBadge;
}

export interface SearchEntityHit {
  readonly kind: SearchEntityKind;
  readonly key: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly url?: string;
  readonly iconKind?: string;
  readonly conversationId: string;
  readonly conversationTitle: string;
  readonly conversationKind: "main" | "assistant" | "session";
  readonly project?: string;
  readonly archived: boolean;
  readonly seq: number;
  readonly entryId: string;
  readonly timestampMs: number;
  readonly count: number;
  readonly prTone?: PrTone;
  readonly prNumber?: number;
}

export interface SearchMessageHit {
  readonly conversationId: string;
  readonly conversationTitle: string;
  readonly conversationKind: "main" | "assistant" | "session";
  readonly project?: string;
  readonly archived: boolean;
  readonly seq: number;
  readonly entryId: string;
  readonly role: "user" | "assistant" | "notice" | "tool";
  readonly timestampMs: number;
  readonly snippet: string;
  readonly highlights: readonly (readonly [number, number])[];
}

export interface SearchResponse {
  readonly query: string;
  readonly tookMs: number;
  readonly indexing?: { readonly done: number; readonly total: number };
  readonly conversations: readonly SearchConversationHit[];
  readonly entities: readonly SearchEntityHit[];
  readonly messages: readonly SearchMessageHit[];
  readonly totalMessages?: number;
}

/** What of one conversation `conversation_records` lists. */
export type RecordKind = "message" | "media" | "file" | "link";

interface RecordBase {
  /** Where it is in the conversation (`history_around` goes there). */
  readonly seq: number;
  readonly entryId: string;
  readonly timestampMs: number;
}

export interface MessageRecord extends RecordBase {
  readonly kind: "message";
  readonly role: SearchMessageHit["role"];
  /** Who wrote a `user` message that another assistant sent. */
  readonly senderName?: string;
  readonly snippet: string;
  readonly highlights: readonly (readonly [number, number])[];
}

/** A picture or a video that was sent or shown in the conversation. */
export interface MediaRecord extends RecordBase {
  readonly kind: "media";
  readonly file: FileObject;
}

/** Any other file that was. */
export interface FileRecord extends RecordBase {
  readonly kind: "file";
  readonly file: FileObject;
}

export interface LinkRecord extends RecordBase {
  readonly kind: "link";
  readonly url: string;
  readonly title: string;
  readonly host: string;
  readonly iconKind?: string;
}

export type ConversationRecord = MessageRecord | MediaRecord | FileRecord | LinkRecord;

/**
 * One conversation's records of one kind, newest first. A file or a link that came up more than once is listed once,
 * where it came up last. `cursor` (absent: that was all) asks for the ones before.
 */
export interface ConversationRecordsResponse {
  readonly records: readonly ConversationRecord[];
  readonly cursor?: string;
  readonly indexing?: SearchResponse["indexing"];
}

export interface HistoryAroundResponse {
  readonly conversation: string;
  readonly epoch: number;
  readonly total: number;
  readonly anchorSeq: number;
  readonly entries: readonly ProjectedEntry[];
  readonly hasOlder: boolean;
  readonly hasNewer: boolean;
  readonly archived: boolean;
  readonly info?: ConversationInfo;
}

/** Non-streaming requests (answered with `response`): the rows of src/shared/methods.ts. */
import type { RequestMethod } from "./shared/methods.ts";

export type { RequestMethod };

export interface QuietHoursSettings {
  readonly enabled: boolean;
  /** Local 24-hour wall-clock `HH:MM`, e.g. `"22:00"`. */
  readonly start: string;
  /** Local 24-hour wall-clock `HH:MM`, e.g. `"09:00"`. */
  readonly end: string;
}

export type SecretScope = "session" | "hour" | "permanent";

export interface PendingSecretRequest {
  readonly id: string;
  readonly callId?: string;
  readonly conversationId: string;
  readonly name: string;
  readonly label?: string;
  readonly reason?: string;
  readonly suggestedScope: SecretScope;
  /** A secret of this name is saved (the name is the wire's from when they were kept in the Keychain). */
  readonly existsInKeychain: boolean;
  /** A routine the owner may allow to use this secret from the card (asked by the assistant, granted only by the owner). */
  readonly routine?: { readonly id: string; readonly name: string; readonly rev?: string };
  /** The coding session's project: the owner may let all its sessions use the secret from the card (saved ones only). */
  readonly project?: { readonly id: string; readonly title: string };
  readonly createdAt: number;
  /** How many more prompts wait behind this one (shown one after another). */
  readonly more?: number;
}

/** An MCP server of the person that needs a sign-in before this conversation can use it (a refused call, or just set up). */
export interface McpSignInNotice {
  readonly server: string;
  readonly at: number;
  /** The conversation goes on by itself once the person has signed in. */
  readonly resumes?: boolean;
}

/** A routine made or last edited in this conversation that names saved secrets it is not allowed to use. */
export interface RoutineSecretNotice {
  readonly routine: string;
  readonly name: string;
  readonly secrets: readonly string[];
}

export interface PermanentSecretInfo {
  readonly name: string;
  readonly label?: string;
  readonly note?: string;
  /** Projects whose coding sessions may use it without asking (ids). */
  readonly projects?: readonly string[];
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly lastUsedAt?: number;
}

export interface TemporarySecretInfo {
  readonly name: string;
  readonly scope: "session" | "hour";
  readonly conversationId: string;
  readonly conversationTitle?: string;
  readonly label?: string;
  readonly createdAt: number;
  readonly expiresAt?: number;
}

export interface SecretsSnapshot {
  readonly permanent: readonly PermanentSecretInfo[];
  readonly temporary: readonly TemporarySecretInfo[];
  readonly authorizedForConversation?: readonly string[];
}

export interface DraftRecord {
  readonly text: string;
  readonly updatedAt: number;
  /** Uploaded files already in the host files store, so the draft continues on another device whole. */
  readonly files?: readonly FileObject[];
  readonly quote?: MessageQuote;
}

export interface QueuedSender {
  readonly kind: "assistant" | "system";
  readonly id: string;
  readonly conversationId: string;
  readonly name: string;
  /** Only in messages from before avatars were looked up by conversation (a preset written by name). */
  readonly avatar?: AvatarSpec;
}

export type QueueMode = "steer" | "follow_up";

export interface QueuedMessage {
  /** The key of the command that sent it. */
  readonly id: string;
  readonly mode: QueueMode;
  readonly text: string;
  readonly files?: readonly FileObject[];
  readonly quote?: MessageQuote;
  readonly sender?: QueuedSender;
  readonly intent?: InputIntent;
  readonly details?: InputDetails;
  readonly answers?: readonly AnswerItem[];
  /** Set when it is Gooko waking the agent, not a message: drawn as the trigger it will be (protocol 17). */
  readonly trigger?: SystemTrigger;
  readonly createdAt: number;
}

/**
 * A message Gooko took for a conversation that its agent does not have yet (waiting out a compaction, Pi starting, an
 * earlier message): every device shows it waiting until it is stored, queued, or dropped. `mode`: where it will be,
 * "prompt" when it starts a turn. `key` is the sending command's, so the device that sent it draws it only once.
 * Its entry carries the same key (`ProjectedEntry.key`), so a client can tell it is stored before the host says so.
 * `afterSeq`: the newest stored entry when it was taken, for an app before protocol 19 to tell it by.
 */
export interface HandoffMessage {
  readonly id: string;
  readonly key: string;
  readonly mode: "prompt" | QueueMode;
  readonly afterSeq: number;
  readonly text: string;
  readonly files?: readonly FileObject[];
  readonly quote?: MessageQuote;
  readonly sender?: QueuedSender;
  readonly intent?: InputIntent;
  readonly details?: InputDetails;
  readonly answers?: readonly AnswerItem[];
  /** As on a queued message. */
  readonly trigger?: SystemTrigger;
  readonly createdAt: number;
}

/**
 * How a session or a delegated assistant ended, for the person to read where its assistant was told (a `gooko-notes`
 * entry's `details.cards`; the model never sees details): its last reply (with `gooko://files/<id>` URIs) and its pictures.
 */
export interface RunResultCard {
  readonly kind: "session" | "assistant";
  readonly conversationId: string;
  readonly title: string;
  readonly state: "done" | "asking" | "error" | "stopped";
  /** When the run ended (ms). */
  readonly at: number;
  readonly reply: string;
  /** The reply was longer and is cut here; the conversation has all of it. */
  readonly cut?: boolean;
  /** Metadata for all files referenced by `reply` or `galleryIds`, keyed by `fileId`. */
  readonly files?: Readonly<Record<string, FileObject>>;
  /** Ordered `fileId`s embedded directly inside `reply` Markdown. */
  readonly embeddedFileIds?: readonly string[];
  /** Screenshots the run's tools returned that `reply` does not embed, newest last: shown on a card that stands open. */
  readonly galleryIds?: readonly string[];
  readonly questions?: readonly string[];
  /** It stands open: it waits on the person (protocol 17). Set as it is sent, like `preview` (`src/run-card-view.ts`). */
  readonly expanded?: true;
  /** What a closed card says of its reply, on one line. */
  readonly preview?: string;
}

export interface BackgroundJobInfo {
  readonly id: string;
  readonly description: string;
  readonly command: string;
  readonly state: "running" | "exited" | "stopped" | "timed_out" | "lost";
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly timeoutMs: number;
  readonly exitCode?: number;
  readonly reason?: string;
  readonly logPath: string;
  readonly tail?: string;
  readonly pendingDelivery?: boolean;
}

export interface PendingNoteSummary {
  readonly id: number;
  readonly subject?: string;
  readonly text: string;
  readonly priority: "action" | "info";
  readonly createdAt: number;
  /** Set when the note is from a routine (a finding, or its runs failing): the routine's name. */
  readonly routine?: string;
  readonly suggestionId?: string;
}

export interface PendingDecisionOption {
  readonly id: string;
  readonly title: string;
  readonly summary?: string;
  readonly recommended?: boolean;
}

export interface PendingDecisionFact {
  readonly label: string;
  readonly value: string;
}

export interface PendingDecisionQuestion {
  readonly id: string;
  readonly callId: string;
  readonly index: number;
  readonly header?: string;
  readonly question: string;
  readonly context?: string;
  readonly kind: "decision" | "approval";
  readonly multiSelect: boolean;
  readonly options: readonly PendingDecisionOption[];
  readonly facts?: readonly PendingDecisionFact[];
}

export interface PendingUpdateCard {
  readonly request: string;
  readonly from: string;
  readonly to: string;
  readonly source?: string;
  readonly behind: number;
  readonly subject?: string;
}

export type AttentionKind = "question" | "update" | "secret";

export type AttentionResolution = "answered" | "superseded" | "cancelled" | "expired" | "retired";

export interface QuestionAttentionPayload {
  readonly callId: string;
  readonly questions: readonly PendingDecisionQuestion[];
  /** The agent goes on with what does not depend on the answer: nothing waits on the card, and the answer comes as a message. */
  readonly keepsWorking?: true;
}

/** One unresolved owner-attention item in `Dock.attention` (persisted in SQLite `attention` table). */
export type AttentionItem =
  | {
      readonly id: string;
      readonly kind: "question";
      readonly createdAt: number;
      /** True while an owner's `answer` command is handing off to Pi (blocks duplicate submissions across devices). */
      readonly submitting?: boolean;
      /**
       * The card waits inside its running turn (protocol 14): the answer is the call's result and the turn goes on with
       * it. Shown while the turn runs; the conversation waits on its person rather than works. Also set, to be shown,
       * on a card the turn goes on without (`payload.keepsWorking`).
       */
      readonly inTurn?: true;
      readonly payload: QuestionAttentionPayload;
    }
  | {
      readonly id: string;
      readonly kind: "update";
      readonly createdAt: number;
      readonly expiresAt?: number;
      readonly submitting?: boolean;
      readonly payload: PendingUpdateCard;
    }
  | {
      readonly id: string;
      readonly kind: "secret";
      readonly createdAt: number;
      readonly expiresAt?: number;
      readonly payload: PendingSecretRequest;
    };

/** Non-blocking configuration notices docked above the composer (they never block turns or wake gates). */
export type DockNotice =
  | { readonly kind: "routine_secret"; readonly routine: string; readonly name: string; readonly secrets: readonly string[] }
  | { readonly kind: "mcp_signin"; readonly server: string; readonly at: number; readonly resumes?: boolean };

/** Unified composer dock state replaced atomically on `snapshot` and `gooko_dock` live events. */
export interface Dock {
  readonly queue: readonly QueuedMessage[];
  readonly handoff: readonly HandoffMessage[];
  readonly notes: readonly PendingNoteSummary[];
  /** Unresolved attention items (`question` / `update` before `secret`, one with `keepsWorking` after the others); while a turn runs only the questions marked `inTurn`. */
  readonly attention: readonly AttentionItem[];
  /** Non-blocking notices (routine missing secrets, MCP sign-ins). */
  readonly notices: readonly DockNotice[];
  /**
   * The quick replies the turn's last reply offers (its `wrap_up` call), while a tap still answers it: nothing runs or
   * waits, nothing came after that reply. Without it an app shows the reply's `todo` without buttons.
   */
  readonly next?: DockNext;
}

/** `Dock.next`: tapping a reply sends its text as a `prompt` naming `callId` (`Command.next`). */
export interface DockNext {
  readonly callId: string;
  readonly replies: readonly string[];
}

/** Server-authoritative unanswered `ask_user` or `request_update` card shape (derived from `Dock.attention`). */
export interface PendingDecision {
  readonly callId: string;
  readonly questions: readonly PendingDecisionQuestion[];
  readonly update?: PendingUpdateCard;
  readonly submitting?: boolean;
  /** Shown while the turn runs (`AttentionItem.inTurn`), which waits on it unless it `keepsWorking`. */
  readonly inTurn?: boolean;
  readonly keepsWorking?: boolean;
}

export type { DraftPart, DraftToolCall };

/**
 * What is streaming now and the composer dock (not stored; for clients that subscribe mid-run). `parts` has the shape of
 * a stored message's: the thoughts and text being written in order, and each running tool as a `tool_call` where it started.
 */
export interface LiveDraft {
  readonly parts: readonly DraftPart[];
  readonly dock?: Dock;
}

export type CompactionReason = "manual" | "threshold" | "overflow";

export interface RetryStatus {
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly delayMs: number;
  readonly errorMessage: string;
}

export interface ConversationState {
  /** Its agent process is there. */
  readonly running: boolean;
  /** The agent is at work. */
  readonly streaming: boolean;
  /**
   * A turn is going on, from the moment the server takes a message that starts one until all of it is stored, and has
   * been since then (ms, the server's clock): the one word on whether the conversation is at work (protocol 19).
   */
  readonly turnStartedAt?: number;
  readonly compacting?: boolean;
  readonly compactionReason?: CompactionReason;
  readonly retry?: RetryStatus;
  readonly model?: string;
  readonly thinkingLevel?: string;
}

/**
 * What a `live` message carries: one step of a run that is not stored (the stored entry replaces it). The streaming
 * shapes are Pi's session events cut down to what an app reads (`projectLiveEvent`, src/conversation-fit.ts);
 * `gooko_*` are the server's own. Each kind has a sample in test/fixtures/protocol-samples.json.
 */
export type LiveEvent =
  | { readonly type: "agent_start" | "agent_settled" }
  /** A new assistant message begins: what was streamed of the previous one is over. */
  | { readonly type: "message_start"; readonly message: { readonly role: "assistant" } }
  | {
      readonly type: "message_update";
      readonly assistantMessageEvent: {
        /** `*_delta` appends `delta` to the block at `contentIndex`; `*_end` may carry the block whole in `content`. */
        readonly type: "text_start" | "text_delta" | "text_end" | "thinking_start" | "thinking_delta" | "thinking_end";
        readonly contentIndex: number;
        readonly delta?: string;
        readonly content?: string;
      };
    }
  /** `args` are cut to a size fit for the wire; `undefined` when nothing of them fits. */
  | { readonly type: "tool_execution_start"; readonly toolCallId: string; readonly toolName: string; readonly args?: unknown; readonly step: ToolStep }
  /** The last line a running tool printed so far. */
  | { readonly type: "tool_execution_update"; readonly toolCallId: string; readonly tail: string }
  | { readonly type: "tool_execution_end"; readonly toolCallId: string; readonly durationMs?: number }
  | { readonly type: "compaction_start"; readonly reason: CompactionReason }
  | { readonly type: "compaction_end"; readonly reason: CompactionReason; readonly aborted: boolean; readonly errorMessage?: string }
  /** The composer dock, whole, whenever something in it changed. */
  | { readonly type: "gooko_dock"; readonly dock: Dock };

export interface SubscribeSpec {
  readonly conversation: string;
  readonly since?: { readonly seq: number; readonly entryId: string; readonly mediaRev?: number };
}

export type ClientMessage =
  | {
      readonly t: "hello";
      readonly token: string;
      readonly platform?: DevicePlatform;
      readonly subscribe?: SubscribeSpec;
      /** The interface language, for the errors and notices the server writes (`en` unless `zh…`). */
      readonly language?: string;
      /** OS presence state (`focused` | `present` | `away`); a connection that reports none is `away`. */
      readonly state?: ClientPresenceState;
      /** Currently viewed conversation when `state === "focused"`. */
      readonly conversationId?: string;
      /** Whether this client has local OS notification popups enabled (default true). */
      readonly canNotify?: boolean;
      /** The client's PROTOCOL_VERSION. */
      readonly protocol?: number;
      /**
       * The secret of the host's 0600 `local.json`, from an app that runs on the host and can read it; empty from a
       * desktop app that holds none. It is what makes the connection `isLocal`; the address a socket comes from is
       * not enough.
       */
      readonly localSecret?: string;
      /**
       * The device's IANA time zone (`Europe/Berlin`). The server keeps the latest per person, so quiet hours and the
       * day that counts judged emergencies follow the person's clock, not the host's; one `Intl` does not know is ignored.
       */
      readonly timeZone?: string;
    }
  /** First contact of a new device: a one-time code from `gooko pair`. Answered with a device token, once. */
  | { readonly t: "pair"; readonly code: string; readonly name: string }
  /**
   * Pairing with a short code instead (src/pairing-code.ts): `sid` and `share` are this device's start of the
   * exchange (base64url). Answered with `pair_share`, or `pair_failed`.
   */
  | { readonly t: "pair_code"; readonly sid: string; readonly share: string }
  /** The device's proof that it has the code, on the same connection. Answered as `pair` is. */
  | { readonly t: "pair_proof"; readonly proof: string; readonly name: string }
  /** Loopback auto-pairing using the server's 0600 local credential. Answered with a normal device token. */
  | { readonly t: "pair_local"; readonly secret: string; readonly name: string }
  /**
   * A connection of its own that carries no conversations: this device's person lets their agents work on this
   * computer (`on`), or no longer does. What follows is src/machines/link.ts.
   */
  | { readonly t: "machine"; readonly token: string; readonly on: boolean }
  | { readonly t: "subscribe"; readonly conversation: string; readonly since?: { readonly seq: number; readonly entryId: string; readonly mediaRev?: number } }
  | { readonly t: "unsubscribe"; readonly conversation: string }
  | { readonly t: "history"; readonly conversation: string; readonly beforeSeq: number; readonly limit?: number }
  /** `language` on a command or request: the interface language now (the desktop app can switch without reconnecting). */
  | { readonly t: "command"; readonly key: string; readonly conversation: string; readonly command: Command; readonly language?: string }
  | {
      readonly t: "request";
      readonly key: string;
      readonly method: RequestMethod;
      readonly params: Readonly<Record<string, unknown>>;
      readonly language?: string;
    };

export type Command =
  | {
      readonly type: "prompt";
      readonly message: string;
      readonly fileIds?: readonly FileInputSpec[];
      readonly quote?: MessageQuote;
      /** A tapped quick reply: the `Dock.next` call it answers. Refused once that call is no longer `Dock.next`. */
      readonly next?: string;
    }
  | { readonly type: "steer"; readonly message: string; readonly fileIds?: readonly FileInputSpec[]; readonly quote?: MessageQuote }
  | { readonly type: "follow_up"; readonly message: string; readonly fileIds?: readonly FileInputSpec[]; readonly quote?: MessageQuote }
  | { readonly type: "answer"; readonly request: string; readonly answers: readonly AnswerItem[]; readonly note?: string }
  | { readonly type: "abort" };

export type ServerMessage =
  | {
      readonly t: "welcome";
      readonly conversations: readonly ConversationInfo[];
      readonly projects: readonly ProjectInfo[];
      readonly assistants?: readonly AssistantInfo[];
      /** The person's tasks that are not finished, and the ones finished in the last days, in the order they are listed. */
      readonly tasks?: readonly TaskInfo[];
      readonly taskCounts?: TaskCounts;
      /** What the app icon counts (`badge`). */
      readonly badge?: number;
      /** What waits for the person among their suggestions. */
      readonly suggestions?: readonly SuggestionInfo[];
      readonly drafts?: Readonly<Record<string, DraftRecord>>;
      readonly host?: HostInfo;
      readonly self?: ClientSelfInfo;
      readonly onlineDevices?: readonly OnlineDeviceInfo[];
    }
  | { readonly t: "presence"; readonly onlineDevices: readonly OnlineDeviceInfo[] }
  | { readonly t: "notify"; readonly notification: DesktopNotification }
  | {
      readonly t: "draft";
      readonly conversation: string;
      readonly text: string;
      readonly updatedAt: number;
      readonly files?: readonly FileObject[];
      readonly quote?: MessageQuote;
      readonly sourceDeviceId?: string;
    }
  /** The list, whole: a conversation came, went or moved. */
  | { readonly t: "conversations"; readonly conversations: readonly ConversationInfo[] }
  /** The rows of that list that are not as this app was told them, each in the place it has (protocol 19, `src/server-conversations.ts`). */
  | { readonly t: "conversations_changed"; readonly conversations: readonly ConversationInfo[] }
  | { readonly t: "projects"; readonly projects: readonly ProjectInfo[] }
  | { readonly t: "assistants"; readonly assistants: readonly AssistantInfo[] }
  /**
   * The person's tasks and waiting suggestions, whole, whenever something a card shows changed. The tasks come in the
   * order they are listed (src/shared/task-view.ts): an app filters them, it does not sort them.
   */
  | { readonly t: "tasks"; readonly tasks: readonly TaskInfo[]; readonly suggestions?: readonly SuggestionInfo[]; readonly taskCounts?: TaskCounts }
  /**
   * What the app icon counts on this device, whenever it changes: the same number the pushes carry (src/push/service.ts),
   * less the conversation this device has on screen.
   */
  | { readonly t: "badge"; readonly badge: number }
  | { readonly t: "response"; readonly key: string; readonly result?: unknown; readonly error?: string }
  | { readonly t: "error"; readonly message: string }
  | { readonly t: "paired"; readonly deviceId: string; readonly token: string }
  | { readonly t: "pair_failed"; readonly reason: string }
  /** The server's half of a short code exchange for each code open there, with its proof that it has it (base64url). */
  | { readonly t: "pair_share"; readonly offers: readonly { readonly share: string; readonly proof: string }[] }
  | {
      readonly t: "snapshot";
      readonly conversation: string;
      readonly epoch: number;
      readonly seq: number;
      /** Monotonic revision incremented on each async `entry_updated` rewrite (used by delta reconnects). */
      readonly mediaRev?: number;
      readonly entries: readonly ProjectedEntry[];
      readonly total: number;
      readonly state: ConversationState;
      readonly draft: LiveDraft;
      /** What it is, for one that is not among `conversations`: a finished task whose folder was put away, a routine's run. */
      readonly info?: ConversationInfo;
      /**
       * The person's own messages that no agent got and nothing will send: a Stop took them out of the queue, or the
       * agent went away first. `id` is the sending command's key. Each stays until a device takes it back into its
       * composer or dismisses it (`dismiss_interrupted` with its id).
       */
      readonly unsent: readonly QueuedMessage[];
      /** Always empty; an app before protocol 18 cannot read a snapshot without it. Goes when MIN_CLIENT_PROTOCOL reaches 18. */
      readonly interrupted: readonly string[];
      /** When true, `entries` contains only entries strictly after `baseSeq` (client appends to its local tail). */
      readonly delta?: boolean;
      readonly baseSeq?: number;
    }
  | { readonly t: "entry"; readonly conversation: string; readonly epoch: number; readonly seq: number; readonly entry: ProjectedEntry }
  /** In-place replacement of an already-broadcast entry after delayed file archiving completes. */
  | {
      readonly t: "entry_updated";
      readonly conversation: string;
      readonly epoch: number;
      readonly seq: number;
      readonly mediaRev: number;
      readonly entry: ProjectedEntry;
    }
  /** Not stored: streaming deltas, tool progress, run start / settle. Replaced by entries once Pi stores the message. */
  | { readonly t: "live"; readonly conversation: string; readonly epoch: number; readonly seq: number; readonly event: LiveEvent }
  | { readonly t: "state"; readonly conversation: string; readonly epoch: number; readonly seq: number; readonly state: ConversationState }
  | { readonly t: "history"; readonly conversation: string; readonly entries: readonly ProjectedEntry[] }
  // `restarting`: refused only because the server is restarting, nothing recorded under the key; a client sends the
  // command again with the same key once the server answers. Inside the server it is `failed` with `restarting`.
  | {
      readonly t: "ack";
      readonly key: string;
      readonly status: "accepted" | "duplicate" | "failed" | "restarting";
      readonly error?: string;
      readonly restarting?: true;
      /** Refused for now because too many conversations or sessions are running: worth sending again later. */
      readonly busy?: true;
      /** How Pi handled a message command (`started` a new turn, `queued` after current, or `steered` into current). */
      readonly disposition?: "started" | "queued" | "steered";
      /**
       * A Stop's answer: the person's own messages that were still waiting and went with it. The device that stopped
       * puts them back in its composer and then says it has them (`dismiss_interrupted`); until one does, they stay in
       * the snapshot's `unsent`.
       */
      readonly dropped?: readonly QueuedMessage[];
    };
