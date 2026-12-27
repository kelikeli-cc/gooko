// What some requests answer with, where nothing else on the server or in the apps has that shape by name already
// (src/protocol.ts). Read together with rpc-contracts.ts. No Node.js imports: the desktop app takes its types from here.
import type { ModelLoginView, ModelProvider, PiLinkState } from "../model-auth/types.ts";
import type {
  AutomationControlSettings,
  DevicePlatform,
  MacAppId,
  PersonPushSettings,
  PrInfo,
  PrTone,
  PushConfigView,
  QuietHoursSettings,
  SessionCommitInfo,
  SessionRunnerState,
  SessionStep,
  SessionStepKind,
  SessionWorkspace,
  SetupProgress,
  UserRole,
} from "../protocol.ts";
import type { UpdateCommit, UpdateRequester, UpdateStatus } from "../update/types.ts";

export interface ModelInfo {
  readonly id: string;
  readonly name?: string;
  readonly provider: string;
  readonly reasoning?: boolean;
  readonly contextWindow?: number;
  readonly cost?: { readonly input?: number; readonly output?: number };
  readonly thinkingLevels?: readonly string[];
  readonly thinkingLevelMap?: Readonly<Record<string, string | null | undefined>>;
}

/** A source folder on the host, offered for a project. */
export interface HostFolder {
  readonly path: string;
  readonly name: string;
  readonly git: boolean;
}

export interface SessionInfo {
  /** The workspace shown; `primaryCwd`: the session's own. */
  readonly cwd: string;
  readonly primaryCwd?: string;
  readonly branch: string | null;
  readonly base?: string;
  readonly worktree: boolean;
  readonly extraDirs: readonly string[];
  readonly workspaces: readonly SessionWorkspace[];
  readonly activeWorkspace: string;
  readonly availableRepos: readonly { readonly repo: string; readonly name: string; readonly base?: string }[];
  readonly error: string | null;
  readonly setupLog?: string;
  readonly setupProgress?: SetupProgress;
  readonly runner: SessionRunnerState;
  readonly hasSetupScript: boolean;
  readonly hasStartScript: boolean;
  /** The session's own folder holding its worktrees (sessions made before that layout have none). */
  readonly sessionDir?: string;
  /** First of the session's ports and how many it has. */
  readonly port?: number;
  readonly portSpan?: number;
  /** PR follow-up wakes the session on new feedback (off until its person turns it on). */
  readonly prFollow: boolean;
  /** What the work can go on with, the most pressing first, and the one to put forward. */
  readonly steps: readonly SessionStep[];
  readonly next?: SessionStepKind;
  readonly git?: {
    readonly branch?: string;
    readonly head?: string;
    readonly lastCommit?: string;
    readonly dirty?: number;
    readonly files?: readonly { readonly status: string; readonly path: string; readonly added?: number; readonly removed?: number }[];
    readonly insertions?: number;
    readonly deletions?: number;
    readonly ahead?: number;
    readonly behind?: number;
    readonly pr?: PrInfo & { readonly tone?: PrTone };
    readonly commits?: readonly SessionCommitInfo[];
  };
}

/** A sign-in to an MCP server as the app sees it. */
export interface McpLoginView {
  readonly state: "starting" | "waiting" | "done" | "error";
  readonly authUrl?: string;
  readonly message: string;
  readonly initiatorDeviceId?: string;
  readonly isLocal?: boolean;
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

/** One target of a proxy connection test. */
export interface ProxyCheckResult {
  readonly name: string;
  readonly url: string;
  readonly ok: boolean;
  /** The HTTP status when there was an answer. */
  readonly status?: number;
  readonly error?: string;
  readonly ms: number;
  /** Checked without the proxy although there is one: the proxy is for conversations only and this is no model provider. */
  readonly direct?: true;
}

export interface ModelSignIns {
  readonly providers: readonly ModelProvider[];
  readonly piLink: PiLinkState;
  /** Providers whose sign-in failed two checks in a row. */
  readonly failing: readonly string[];
  /** One in progress. */
  readonly login?: ModelLoginView;
}

/** A device of the person's that still works. */
export interface DeviceInfo {
  readonly id: string;
  readonly name: string;
  readonly userId: string;
  readonly createdAt: number;
  readonly lastSeenAt: number | null;
  readonly online: boolean;
  readonly isLocal?: boolean;
  readonly platform?: DevicePlatform;
}

export interface MemberInfo {
  readonly id: string;
  readonly name: string;
  readonly role: UserRole;
  readonly status: "invited" | "active" | "disabled";
  readonly createdAt: number;
  /** Devices that still work. */
  readonly devices: number;
  readonly lastSeenAt: number | null;
}

export interface PairingInvite {
  readonly link: string;
  readonly code: string;
  /** 6 digits to type instead of the link (src/pairing-code.ts). */
  readonly shortCode: string;
  readonly urls: readonly string[];
  readonly fingerprint: string;
  readonly expiresAt: number;
}

export interface UsageAmount {
  readonly tokens: number;
  /** In dollars, estimated from the tokens. */
  readonly cost: number;
}

export interface UsageDay extends UsageAmount {
  readonly day: string;
}

/** The part of the settings the apps read or change (src/settings.ts `Settings` has it all). */
export interface AppSettings {
  readonly branchPrefix: string;
  readonly worktreeRoot: string;
  readonly browseRoots: readonly string[];
  readonly model: string;
  readonly mainModel?: string;
  readonly mainThinkingLevel?: string;
  readonly thinkingLevel?: string;
  readonly assistantModel?: string;
  readonly assistantThinkingLevel?: string;
  readonly models: readonly string[];
  readonly publicUrls: readonly string[];
  /** Whether the server's own requests take the HTTP proxy as conversations do: `all`, or `conversations`. */
  readonly httpProxyScope: "all" | "conversations";
  /** Other devices may reach the server (it listens on the network), not only this Mac. */
  readonly listenOnNetwork: boolean;
  /** Memory work in the background. */
  readonly memoryCapture: { readonly enabled: boolean };
  readonly memoryRecall: { readonly enabled: boolean };
  readonly memoryDream: { readonly enabled: boolean };
  /** A second read of a task's run before it finishes. */
  readonly settleCheck: { readonly enabled: boolean };
}

/** Today's, and over the days of `usageHistory`. */
export interface PersonUsage extends UsageAmount {
  readonly id: string;
  readonly name: string;
  readonly role: UserRole;
  readonly recent: UsageAmount;
}

/** What Settings shows a person. */
export interface SettingsSnapshot {
  readonly settings: AppSettings;
  /** The caller's profile: USER.md. */
  readonly userContext: string;
  /** The address the server listens on now (`settings.listenOnNetwork` says what it is to be). */
  readonly listenAddress: string;
  /** Today's. */
  readonly usage: UsageAmount;
  readonly usageHistory: readonly UsageDay[];
  readonly quietHours: QuietHoursSettings;
  /** An assistant may mark a notification time-sensitive on its own judgment (default on). */
  readonly aiTimeSensitive: boolean;
  /** This person's pull requests are followed without asking (default off). */
  readonly autoFollowPrs: boolean;
  /** Pushes to this person's phone: on at all, also while they are at a Mac, and when a task asks them something. */
  readonly push: PersonPushSettings;
  readonly pushConfig?: PushConfigView;
  /** The language this person named for replies; absent: the one they write in. */
  readonly replyLanguage?: string;
  /** This person put all their scheduled tasks on hold. */
  readonly routinesPaused: boolean;
  readonly devices: readonly DeviceInfo[];
  /** The proxy's address (no password). */
  readonly httpProxy?: string;
  /** Where the proxy comes from: the host's GOOKO_HTTP_PROXY, the owner's setting, a chosen direct connection, or not asked yet. */
  readonly httpProxySource: "env" | "settings" | "direct" | "unset";
  /** What decides `listenOnNetwork`: GOOKO_BIND on the host (Settings cannot change it), or the owner's setting. */
  readonly listenOnNetworkSource: "env" | "settings";
  /** A member's own model defaults (the rest follows the owner's). */
  readonly ownDefaults: Readonly<Record<string, string>>;
  /** The owner's view: each person's usage. */
  readonly people?: readonly PersonUsage[];
}

/** A change to the settings: only what it names. */
export interface SettingsChange {
  readonly branchPrefix?: string;
  readonly worktreeRoot?: string;
  readonly browseRoots?: readonly string[];
  readonly model?: string;
  readonly mainModel?: string;
  readonly mainThinkingLevel?: string;
  readonly thinkingLevel?: string;
  readonly assistantModel?: string;
  readonly assistantThinkingLevel?: string;
  readonly models?: readonly string[];
  readonly publicUrls?: readonly string[];
  /** `""`: a direct connection. */
  readonly httpProxy?: string;
  readonly httpProxyScope?: "all" | "conversations";
  readonly listenOnNetwork?: boolean;
  readonly memoryCapture?: { readonly enabled: boolean };
  readonly memoryRecall?: { readonly enabled: boolean };
  readonly memoryDream?: { readonly enabled: boolean };
  readonly settleCheck?: { readonly enabled: boolean };
  /** null: the one they write in. */
  readonly replyLanguage?: string | null;
  readonly userContext?: string;
  readonly routinesPaused?: boolean;
  readonly quietHours?: Partial<QuietHoursSettings>;
  readonly aiTimeSensitive?: boolean;
  readonly autoFollowPrs?: boolean;
  readonly push?: Partial<PersonPushSettings>;
}

/** A change to browser or computer control, or to one of the Mac's apps: what it leaves out stays. */
export interface AutomationControlChange {
  readonly enabled?: boolean;
  readonly scopes?: Partial<AutomationControlSettings["scopes"]>;
}

export type MacAppsChange = { readonly [A in MacAppId]?: AutomationControlChange };

export interface UpdateCheck {
  readonly from: string;
  readonly to: string;
  /** The version of `to`, when `to` is a commit. */
  readonly toVersion?: string;
  readonly source: string;
  /** How many changes to the server `to` has. 0 with another `to`: only the apps or the docs changed, nothing to update. */
  readonly behind: number;
  readonly commits: readonly UpdateCommit[];
  readonly checkedAt: number;
}

export interface UpdateRunView {
  readonly id: string;
  readonly status: UpdateStatus;
  readonly step?: string;
  readonly from?: string;
  readonly to?: string;
  readonly error?: string;
  readonly waiting?: readonly string[];
  /** Until when it waits for idle before holding anyway (epoch ms). */
  readonly deadline?: number;
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly requester: UpdateRequester["kind"];
}

export interface ServerUpdateState {
  /** The release this server process started from (src/release.ts): a commit, or `version+build` for a packaged copy. */
  readonly commit: string;
  /** Its version, also for a commit. */
  readonly version: string;
  /** How it was installed: from a checkout (updates from git), as a Mac's `Gooko Server.app`, or as a Linux package. */
  readonly mode: "app" | "standalone" | "source";
  /** Where the last check looked, for a Mac's copy: a newer app on that Mac, or the release feed. */
  readonly via?: "app" | "release";
  readonly check?: UpdateCheck;
  /** Why an update cannot be started or checked (no service manager, local changes, no upstream…). */
  readonly unavailable?: string;
  /** The latest run, running or ended. */
  readonly run?: UpdateRunView;
}

export interface UpdateRequestView {
  readonly request: string;
  readonly from: string;
  readonly to: string;
  readonly source: string;
  readonly behind: number;
  readonly commits: readonly UpdateCommit[];
}
