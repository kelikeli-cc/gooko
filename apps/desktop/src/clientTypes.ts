// Shared protocol re-exports and renderer-side client interfaces for GookoClient.
import type { ConversationInfo, ConversationState, LiveDraft, ProjectedEntry, QueuedMessage, SearchResultKind } from "../../../src/protocol.ts";

export type {
  AssistantInfo,
  AutomationControlSettings,
  AutomationStatusResponse,
  AvatarSpec,
  ConversationInfo,
  CopyFilesPreview,
  DevicePlatform,
  DiscoveredMcpServer,
  DraftRecord,
  FileInputSpec,
  FileObject,
  HandoffMessage,
  KeepAwakeMode,
  McpExposure,
  McpImportPreview,
  McpOAuthConfig,
  McpProbeServer,
  McpRoleScope,
  McpServerConfig,
  McpSignInNotice,
  McpTransport,
  PendingNoteSummary,
  PendingSecretRequest,
  PermanentSecretInfo,
  PrInfo,
  ProjectDetail,
  ProjectFolderDetail,
  ProjectFolderInfo,
  ProjectInfo,
  QueuedMessage,
  QueuedSender,
  ScheduleDelivery,
  ScheduleInfo,
  ScheduleRunInfo,
  ScheduleRunStatus,
  SearchConversationHit,
  SearchEntityHit,
  SearchMessageHit,
  SearchResponse,
  SearchResultKind,
  SecretScope,
  SecretsSnapshot,
  SessionCommitInfo,
  SessionDiffFile,
  SessionDiffResponse,
  SessionFolderWorktreeInput,
  SessionRunnerState,
  SessionWorkspace,
  SetupProgress,
  SetupStepId,
  SkillDetail,
  SkillInfo,
  SkillScope,
  TemporarySecretInfo,
  ToolFileItem,
} from "../../../src/protocol.ts";

export interface LocalServerStatus {
  readonly running: boolean;
  readonly launchdInstalled: boolean;
  readonly hasCredential: boolean;
  readonly port: number;
  readonly waitingMount?: string;
  readonly recentLog?: string;
  /** This app carries a server it can set up as the Mac's background service (not over a checkout's). */
  readonly canInstall?: boolean;
  /** How the service here was set up: from this app, or from a checkout (scripts/launchd.sh). */
  readonly install?: "app" | "source";
  /** The app's server is being installed or updated: it cannot be removed meanwhile. */
  readonly updating?: boolean;
}

/** A step of setting up the app's server (electron/server-install.ts). */
export type LocalInstallStep = "copying" | "configuring" | "starting";

export interface SafePairLink {
  readonly link: string;
  readonly urls: readonly string[];
  readonly fp: string;
}

/** A short code (src/pairing-code.ts), and the server it was read off: an address as typed, or a found one's url. */
export interface PairByCode {
  readonly digits: string;
  readonly address: string;
}

export interface UnpairResult {
  readonly revokedOnServer: boolean;
  readonly deviceId?: string;
}

export interface ConversationView {
  readonly loaded: boolean;
  readonly epoch?: number;
  readonly mediaRev?: number;
  readonly fromCache?: boolean;
  readonly anchorHasNewer?: boolean;
  /** What it is, while it is not among the client's `conversations` (a finished task whose folder was put away, a run). */
  readonly info?: ConversationInfo;
  readonly entries: ProjectedEntry[];
  readonly total: number;
  readonly state: ConversationState;
  readonly draft: LiveDraft;
  readonly interrupted: readonly string[];
  readonly loadingHistory: boolean;
  readonly compactionError?: { readonly id: number; readonly message: string };
}

export interface SearchRequestParams {
  readonly query: string;
  readonly scope?: "all" | "conversation";
  readonly conversationId?: string;
  readonly kinds?: readonly SearchResultKind[];
  readonly includeArchived?: boolean;
  readonly project?: string;
  readonly site?: string;
  readonly role?: "user" | "assistant";
  readonly sinceMs?: number;
  readonly limit?: number;
}

export interface LocalCacheSearchResult {
  readonly query: string;
  readonly tookMs: number;
  readonly messages: readonly {
    readonly conversationId: string;
    readonly seq: number;
    readonly entryId: string;
    readonly role: "user" | "assistant" | "notice";
    readonly timestampMs: number;
    readonly snippet: string;
    readonly highlights: readonly (readonly [number, number])[];
  }[];
  readonly totalMessages?: number;
}

export interface LinkPreview {
  readonly url: string;
  readonly host: string;
  readonly siteName?: string;
  readonly title?: string;
  readonly description?: string;
  readonly image?: string;
  readonly favicon?: string;
}

export interface CachedHistorySlice {
  readonly epoch: number;
  readonly total: number;
  readonly mediaRev?: number;
  readonly entries: ProjectedEntry[];
}

export type ConnectionStatus = "unpaired" | "connecting" | "connected" | "offline" | "revoked" | "unauthorized" | "fingerprint" | "no-bridge";

export interface ConnectionInfo {
  readonly deviceId?: string;
  readonly urls: readonly string[];
  readonly activeUrl?: string;
}

export type CommandResult =
  /** `dropped`: a Stop's answer, the person's own messages that were still waiting and went with it. */
  { status: "accepted" | "duplicate"; error?: string; dropped?: readonly QueuedMessage[] } | { status: "failed" | "unknown"; error: string; unsent?: true };

export interface DesktopDeltaInfo {
  readonly manifestPath: string;
  readonly manifestSha256: string;
  readonly manifestSize: number;
  readonly packPath: string;
  readonly packSize: number;
  readonly blockSize: number;
}

/** A desktop release as the public release feed's latest.json gives it (apps/desktop/electron/public-release.ts). */
export interface DesktopReleaseInfo {
  readonly version: string;
  readonly build: number;
  readonly arch: "arm64" | "x64";
  readonly platform: "darwin";
  readonly sha256: string;
  readonly size: number;
  /** Release notes in English; the fallback for a language `localizedNotes` lacks. */
  readonly notes: string;
  /** The same notes in other languages, by BCP 47 tag (e.g. "zh-CN"). */
  readonly localizedNotes?: Readonly<Record<string, string>>;
  readonly publishedAt: string;
  /** The full archive's https:// address. */
  readonly zipPath: string;
  /** Apple Archive full package (`aa`), preferred over the zip by newer updaters when delta is unavailable. */
  readonly aarPath?: string;
  readonly aarSha256?: string;
  readonly aarSize?: number;
  /** Content-addressed block delta manifest + pack for ~3-5 MB incremental updates against the installed app. */
  readonly delta?: DesktopDeltaInfo;
  readonly dmgPath?: string;
}

export type DesktopUpdatePhase = "idle" | "checking" | "available" | "downloading" | "verifying" | "extracting" | "installing" | "error";

export type DesktopInstallBlockReason = "not_packaged" | "unsupported_platform" | "translocated" | "mounted_volume" | "not_writable";

/** Which releases the app offers: Stable's, or Stable's and the betas' (whichever is newer). */
export type DesktopUpdateChannel = "stable" | "beta";

export interface DesktopUpdateState {
  readonly phase: DesktopUpdatePhase;
  readonly channel: DesktopUpdateChannel;
  /** The feed has a Beta channel beside it (a GitHub release feed): the person may choose it. */
  readonly betaOffered: boolean;
  readonly current: {
    readonly version: string;
    readonly build: number;
    readonly arch: "arm64" | "x64";
    readonly platform: string;
  };
  readonly release?: DesktopReleaseInfo;
  readonly available: boolean;
  readonly dismissed: boolean;
  readonly downloadedBytes: number;
  readonly totalBytes: number;
  readonly canInstallInPlace: boolean;
  readonly installBlockReason?: DesktopInstallBlockReason;
  readonly error?: string;
  readonly lastCheckedAt?: number;
}
