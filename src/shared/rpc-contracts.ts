// What each request of the apps takes and answers with (src/shared/methods.ts says who answers it and who may ask).
// The desktop app's `client.request` and the server's handlers (src/gooko/answers.ts) are both typed by it, so a change
// here has to compile on either side. These are types only: the server still checks what arrives, field by field, and
// the iOS app decodes what test/fixtures/protocol-samples.json holds. No Node.js imports.
import type { ModelLoginView, ModelTest } from "../model-auth/types.ts";
import type {
  AssistantInfo,
  AssistantMemory,
  AssistantMemoryFile,
  AssistantProfile,
  AutomationStatusResponse,
  AvatarArt,
  AvatarSpec,
  BackgroundJobInfo,
  ClientPresenceState,
  ClientPushStatus,
  ConversationRecordsResponse,
  CopyFilesPreview,
  DiscoveredMcpServer,
  DraftRecord,
  FileInputSpec,
  HistoryAroundResponse,
  KeepAwakeMode,
  MacAppId,
  MacAppsStatus,
  MachineInfo,
  McpExposure,
  McpImportPreview,
  McpOAuthConfig,
  McpProbeServer,
  McpRoleScope,
  McpServerConfig,
  McpTransport,
  MessageQuote,
  PrInfo,
  ProjectDetail,
  QueuedMessage,
  RecordKind,
  RegisterPushParams,
  ScheduleDelivery,
  ScheduleHistoryRun,
  ScheduleInfo,
  ScheduleKind,
  ScheduleRunInfo,
  ScheduleRunStatus,
  SearchResponse,
  SearchResultKind,
  SecretScope,
  SecretsSnapshot,
  SessionDiffResponse,
  SessionFolderWorktreeInput,
  SessionRunnerState,
  SkillDetail,
  SkillInfo,
  SkillScope,
  TaskInfo,
} from "../protocol.ts";
import type { DoctorCheck, OnboardingState, SetupStatus, SetupStep } from "../setup/types.ts";
import type { RequestMethod } from "./methods.ts";
import type {
  AddedSessionWorktree,
  AutomationControlChange,
  DeviceInfo,
  HostFolder,
  MacAppsChange,
  McpLoginView,
  MemberInfo,
  ModelInfo,
  ModelSignIns,
  PairingInvite,
  ProxyCheckResult,
  ServerUpdateState,
  SessionInfo,
  SettingsChange,
  SettingsSnapshot,
  UpdateRequestView,
} from "./rpc-results.ts";

type None = Readonly<Record<never, never>>;
/** An assistant, a job, a secret… of a conversation. */
type InConversation = { readonly conversationId: string };
type ById = { readonly id: string };
type McpLayerParam = { readonly layer?: "personal" | "shared" };
type InWorkspace = ById & { readonly workspace?: string };

/** An assistant's look, as its editor sends it: null is the usual one again. */
type LookChange = { readonly avatar?: AvatarSpec | null; readonly color?: string | null };

type QueueChange = {
  readonly ok: true;
  readonly alreadySent: boolean;
  readonly queue: readonly QueuedMessage[];
  readonly removed?: readonly QueuedMessage[];
};
type SetupChange = { readonly ok: true; readonly setup: string };

export interface RpcContracts {
  // Conversations
  "conversations.search": {
    params: {
      readonly query: string;
      readonly scope?: "all" | "conversation";
      readonly conversationId?: string;
      readonly kinds?: readonly SearchResultKind[];
      readonly includeArchived?: boolean;
      readonly projectId?: string;
      readonly site?: string;
      readonly role?: "user" | "assistant";
      readonly sinceMs?: number;
      readonly limit?: number;
    };
    result: SearchResponse;
  };
  "conversations.records.list": {
    params: ById & {
      readonly kind: RecordKind;
      readonly query?: string;
      readonly sinceMs?: number;
      readonly untilMs?: number;
      readonly cursor?: string;
      readonly limit?: number;
    };
    result: ConversationRecordsResponse;
  };
  "conversations.history.getAround": {
    params: ById & { readonly seq?: number; readonly before?: number; readonly after?: number };
    result: HistoryAroundResponse;
  };
  /** `pending`: this device is away, so it stays unread until someone is at one. */
  "conversations.markRead": { params: ById; result: { readonly pending?: true } };
  "conversations.setModel": { params: ById & { readonly model: string; readonly thinking?: string }; result: None };
  "conversations.draft.save": {
    params: ById & {
      readonly text: string;
      readonly updatedAt?: number;
      readonly fileIds?: readonly FileInputSpec[];
      readonly quote?: MessageQuote;
    };
    /** `applied: false`: a newer draft is there, and it is this one. */
    result: DraftRecord & { readonly applied: boolean };
  };
  "conversations.unsent.dismiss": { params: ById & { readonly keys: readonly string[] }; result: None };
  "conversations.queue.edit": {
    params: ById & { readonly itemId: string; readonly text: string; readonly fileIds?: readonly FileInputSpec[] };
    result: QueueChange;
  };
  "conversations.queue.delete": { params: ById & { readonly itemId: string }; result: QueueChange };
  "conversations.queue.reorder": { params: ById & { readonly itemIds: readonly string[] }; result: QueueChange };
  /** Into the turn that runs, now. */
  "conversations.queue.sendNow": { params: ById & { readonly itemId: string }; result: QueueChange };
  "conversations.queue.clear": { params: ById & { readonly keepSteer?: boolean }; result: QueueChange };
  "jobs.list": { params: InConversation; result: { readonly jobs: readonly BackgroundJobInfo[] } };
  "jobs.stop": { params: InConversation & { readonly id: string }; result: { readonly ok: true; readonly jobs: readonly BackgroundJobInfo[] } };

  // Tasks with code
  "sessions.create": {
    params: {
      readonly projectId?: string;
      /** Whose list its task goes on: an assistant's conversation. */
      readonly assistantConversationId?: string;
      readonly title?: string;
      readonly message?: string;
      readonly worktree?: boolean;
      readonly base?: string;
      readonly branch?: string;
      readonly folderWorktrees?: readonly SessionFolderWorktreeInput[];
      readonly skipSetup?: boolean;
      readonly fileIds?: readonly FileInputSpec[];
      readonly extraDirs?: readonly string[];
      readonly model?: string;
      readonly thinking?: string;
    };
    result: { readonly id: string };
  };
  "sessions.rename": { params: ById & { readonly title: string }; result: None };
  "sessions.get": { params: InWorkspace; result: SessionInfo };
  "sessions.diff.get": {
    params: InWorkspace & { readonly scope?: "working" | "branch"; readonly file?: string; readonly fileOnly?: boolean };
    result: SessionDiffResponse;
  };
  "sessions.setup.retry": { params: ById; result: SetupChange };
  "sessions.setup.skip": { params: ById; result: SetupChange };
  "sessions.setup.cancel": { params: ById; result: SetupChange };
  "sessions.script.get": { params: ById; result: { readonly runner: SessionRunnerState } };
  "sessions.script.start": { params: ById; result: { readonly runner: SessionRunnerState } };
  "sessions.script.stop": { params: ById; result: { readonly runner: SessionRunnerState } };
  "sessions.pr.merge": {
    params: InWorkspace & { readonly method?: "squash" | "merge" | "rebase"; readonly deleteBranch?: boolean };
    result: { readonly merged: true; readonly pr?: PrInfo };
  };
  /** `pr`: the pull request shown beside the switch; left out, the session's own. */
  "sessions.pr.setFollowed": { params: ById & { readonly enabled: boolean; readonly pr?: string }; result: { readonly prFollow: boolean } };
  "sessions.base.sync": { params: InWorkspace & { readonly mode?: "rebase" | "merge" }; result: { readonly ok: true; readonly summary: string } };
  "sessions.worktrees.add": {
    params: ById & { readonly repo: string; readonly base?: string; readonly branch?: string };
    result: AddedSessionWorktree;
  };

  // Tasks and suggestions
  "tasks.complete": { params: ById; result: { readonly task: TaskInfo } };
  "tasks.reopen": { params: ById; result: { readonly task: TaskInfo } };
  "tasks.park": { params: ById & { readonly until?: number; readonly note?: string }; result: { readonly task: TaskInfo } };
  "tasks.unpark": { params: ById; result: { readonly task: TaskInfo } };
  "tasks.history.list": {
    params: { readonly limit?: number; readonly after?: { readonly doneAt: number; readonly id: string } };
    result: { readonly tasks: readonly TaskInfo[]; readonly more: boolean };
  };
  "suggestions.accept": { params: ById; result: { readonly conversationId: string } };
  /** `reason` may only be left out for one its person asked for. */
  "suggestions.dismiss": { params: ById & { readonly reason?: "irrelevant" | "handled" | "later" }; result: { readonly ok: true } };

  // Assistants
  "assistants.save": {
    params: LookChange & {
      readonly id?: string;
      readonly name: string;
      readonly description?: string;
      readonly soul?: string;
      readonly model?: string;
      readonly thinking?: string;
    };
    result: { readonly assistant: AssistantInfo };
  };
  "assistants.delete": { params: ById; result: { readonly ok: true } };
  "assistants.profile.get": { params: InConversation; result: AssistantProfile };
  "assistants.profile.save": {
    /** `soulBefore`: the text the change was made to; refused when it is no longer that. */
    params: InConversation & LookChange & { readonly name?: string; readonly description?: string; readonly soul?: string; readonly soulBefore?: string };
    result: AssistantProfile;
  };
  /** With `file`, that one file's text. */
  "assistants.memory.list": { params: InConversation; result: AssistantMemory };
  /** The text of one of its files. */
  "assistants.memory.get": { params: InConversation & { readonly file: string }; result: AssistantMemoryFile };
  /** Avatars to choose from, drawn in Gooko's style. */
  "assistants.avatars.suggest": { params: { readonly seed?: string }; result: { readonly seed: string; readonly options: readonly AvatarArt[] } };

  // Projects
  "projects.browse": { params: { readonly path?: string }; result: { readonly path?: string; readonly folders: readonly HostFolder[] } };
  "projects.get": { params: ById; result: ProjectDetail };
  "projects.save": {
    params: {
      readonly id?: string;
      readonly path?: string;
      readonly folders?: readonly (string | { readonly path: string; readonly base?: string; readonly worktree?: boolean })[];
      readonly title?: string;
      readonly worktree?: boolean;
      readonly warmPool?: boolean;
      readonly base?: string;
      readonly branchPrefix?: string;
      readonly folder?: string;
      readonly setupScript?: string;
      readonly setupFrom?: string;
      readonly startScript?: string;
      readonly archiveScript?: string;
      readonly archiveFrom?: string;
      readonly copyFiles?: readonly string[];
      readonly env?: Readonly<Record<string, string>>;
      readonly instructions?: string;
      /** null: as the person's own setting has it. */
      readonly autoFollowPrs?: boolean | null;
    };
    result: { readonly id: string };
  };
  "projects.remove": { params: ById; result: None };
  "projects.branches.list": {
    params: { readonly id: string; readonly repo?: string };
    result: { readonly current?: string; readonly branches: readonly string[]; readonly base?: string; readonly repo: string };
  };
  "projects.copyFiles.preview": { params: { readonly id: string; readonly repo?: string; readonly patterns?: readonly string[] }; result: CopyFilesPreview };
  "projects.secrets.set": {
    params: ById & { readonly names: readonly string[] };
    result: { readonly id: string; readonly secrets: readonly string[]; readonly snapshot: SecretsSnapshot };
  };

  // Scheduled tasks
  "schedules.list": { params: None; result: { readonly schedules: readonly ScheduleInfo[] } };
  "schedules.save": {
    params: {
      readonly id?: string;
      readonly name: string;
      readonly description?: string;
      readonly enabled?: boolean;
      readonly kind: ScheduleKind;
      readonly cronExpr?: string;
      readonly runAt?: number;
      readonly untilAt?: number;
      readonly timezone?: string;
      readonly projectId?: string;
      readonly assistantId?: string;
      readonly prompt?: string;
      readonly precheckScript?: string;
      readonly model?: string;
      readonly thinking?: string;
      readonly delivery?: ScheduleDelivery;
      readonly timeoutMinutes?: number;
      readonly notifyLimit?: number;
      readonly timeSensitive?: boolean;
      readonly secrets?: readonly string[];
    };
    result: { readonly schedule: ScheduleInfo };
  };
  "schedules.delete": { params: ById; result: { readonly deleted: string } };
  /** Starts it and answers at once; `wait` for its end, `precheckOnly` for what its script says. */
  "schedules.run": {
    params: ById & { readonly precheckOnly?: boolean; readonly wait?: boolean };
    result:
      | { readonly started: true; readonly id: string }
      | { readonly runId: number; readonly status: ScheduleRunStatus; readonly summary?: string }
      | { readonly status: "error" | "proceed" | "skip"; readonly exitCode: number | null; readonly output: string };
  };
  "schedules.setEnabled": { params: ById & { readonly enabled: boolean }; result: { readonly schedule: ScheduleInfo } };
  "schedules.runs.list": { params: ById & { readonly limit?: number }; result: { readonly runs: readonly ScheduleRunInfo[] } };
  "schedules.runs.get": { params: { readonly runId: number }; result: { readonly run: ScheduleRunInfo } };
  "schedules.runs.listRecent": { params: { readonly since?: number }; result: { readonly runs: readonly ScheduleHistoryRun[] } };
  "schedules.secrets.allow": { params: ById & { readonly names: readonly string[] }; result: { readonly schedule: ScheduleInfo } };

  // Skills
  "skills.list": { params: None; result: { readonly skills: readonly SkillInfo[] } };
  "skills.get": { params: ById; result: { readonly skill: SkillDetail } };
  "skills.save": {
    params: {
      readonly scope: Exclude<SkillScope, "builtin">;
      readonly projectId?: string;
      readonly name: string;
      readonly description: string;
      readonly body: string;
      readonly disableModelInvocation?: boolean;
      readonly previousId?: string;
    };
    result: { readonly skill?: SkillInfo };
  };
  "skills.delete": { params: ById; result: { readonly deleted: string } };
  "skills.setEnabled": { params: ById & { readonly enabled: boolean }; result: { readonly id: string; readonly enabled: boolean } };

  // Integrations and the Mac's apps
  "mcp.list": { params: None; result: { readonly servers: readonly McpServerConfig[] } };
  "mcp.save": {
    params: McpLayerParam & {
      readonly name: string;
      readonly previousName?: string;
      readonly previousLayer?: "personal" | "shared";
      /** A new one: refused when there is one of this name. */
      readonly create?: boolean;
      /** Only which conversations may use it: everything but `scopes` stays as it is. */
      readonly scopesOnly?: boolean;
      readonly transport?: McpTransport;
      readonly enabled?: boolean;
      readonly exposure?: McpExposure;
      readonly description?: string;
      readonly url?: string;
      readonly headers?: Readonly<Record<string, string>>;
      readonly command?: string;
      readonly args?: readonly string[];
      readonly env?: Readonly<Record<string, string>>;
      readonly cwd?: string;
      readonly timeout?: number;
      readonly oauth?: McpOAuthConfig;
      readonly toolExposure?: Readonly<Record<string, McpExposure>>;
      readonly scopes?: Partial<McpRoleScope>;
    };
    result: { readonly server?: McpServerConfig };
  };
  "mcp.delete": { params: McpLayerParam & { readonly name: string }; result: { readonly deleted: string } };
  "mcp.setEnabled": {
    params: McpLayerParam & { readonly name: string; readonly enabled: boolean };
    result: { readonly name: string; readonly enabled: boolean };
  };
  "mcp.probe": { params: None; result: { readonly servers: readonly McpProbeServer[]; readonly errors: readonly string[] } };
  "mcp.discover": { params: McpLayerParam; result: { readonly candidates: readonly DiscoveredMcpServer[] } };
  "mcp.parseImport": { params: McpLayerParam & { readonly text: string }; result: { readonly servers: readonly McpImportPreview[] } };
  "mcp.import": {
    params: McpLayerParam & { readonly ids?: readonly string[]; readonly text?: string };
    result: { readonly imported: readonly McpServerConfig[]; readonly servers: readonly McpServerConfig[] };
  };
  "mcp.login.start": { params: { readonly name: string }; result: McpLoginView & { readonly loginId: string } };
  "mcp.login.complete": { params: { readonly loginId: string; readonly redirectUrl: string }; result: McpLoginView };
  "mcp.login.get": { params: { readonly loginId: string }; result: McpLoginView };
  "mcp.login.cancel": { params: { readonly loginId: string }; result: { readonly cancelled: boolean } };
  "mcp.logout": { params: { readonly name: string }; result: { readonly loggedOut: true } };
  "mcp.login.dismiss": { params: InConversation & { readonly server: string }; result: { readonly dismissed: true } };
  "macApps.get": { params: None; result: MacAppsStatus };
  "macApps.update": { params: MacAppsChange; result: MacAppsStatus };
  "macApps.grant": { params: { readonly app: MacAppId }; result: MacAppsStatus };
  "macApps.shortcuts.distrust": { params: ById; result: MacAppsStatus };

  // Models
  "models.list": {
    /** `all`: also those the owner did not put on the list. */
    params: { readonly all?: boolean };
    result: {
      readonly models: readonly ModelInfo[];
      readonly default: string;
      readonly thinking?: string;
      /** What an assistant that names none of its own uses. */
      readonly assistantDefault: string;
      readonly assistantThinking: string;
    };
  };
  "models.test": { params: { readonly model?: string }; result: ModelTest };
  "models.auth.list": { params: None; result: ModelSignIns };
  "models.auth.start": { params: { readonly provider: string; readonly method: "oauth" | "api_key" }; result: ModelLoginView };
  "models.auth.get": { params: { readonly loginId: string }; result: ModelLoginView };
  "models.auth.answer": { params: { readonly loginId: string; readonly promptId: number; readonly value: string }; result: ModelLoginView };
  "models.auth.cancel": { params: { readonly loginId: string }; result: ModelLoginView };
  "models.auth.logout": { params: { readonly provider: string }; result: ModelSignIns };
  "models.auth.linkPi": { params: None; result: ModelSignIns };
  "models.auth.unlinkPi": { params: None; result: ModelSignIns };
  // Secrets
  "secrets.list": { params: Partial<InConversation>; result: SecretsSnapshot };
  "secrets.submit": {
    params: Partial<InConversation> & {
      readonly name: string;
      readonly value?: string;
      readonly useExisting?: boolean;
      readonly scope?: SecretScope;
      readonly label?: string;
      readonly note?: string;
      readonly requestId?: string;
      readonly notifyAgent?: boolean;
      /** Also allow the scheduled task, or every task of the project, that the card names. */
      readonly scheduleId?: string;
      readonly projectId?: string;
    };
    result: {
      readonly ok: true;
      readonly name: string;
      readonly scope: SecretScope;
      readonly scheduleId?: string;
      readonly projectId?: string;
      readonly snapshot: SecretsSnapshot;
    };
  };
  "secrets.requests.cancel": {
    params: InConversation & { readonly requestId?: string; readonly notifyAgent?: boolean };
    result: { readonly ok: true; readonly cancelled: boolean };
  };
  "secrets.delete": {
    params: Partial<InConversation> & { readonly name: string; readonly scope?: "permanent" | "temporary" };
    result: { readonly ok: true; readonly snapshot: SecretsSnapshot };
  };
  "secrets.revoke": {
    params: Partial<InConversation> & { readonly name?: string; readonly scope?: "temporary" | "all" };
    result: { readonly ok: true; readonly revoked: number; readonly snapshot: SecretsSnapshot };
  };

  // Settings, setup, browser and computer
  "settings.get": { params: None; result: SettingsSnapshot };
  "settings.update": { params: SettingsChange; result: SettingsSnapshot };
  "automation.get": { params: None; result: AutomationStatusResponse };
  "automation.update": {
    params: { readonly browserControl?: AutomationControlChange; readonly computerControl?: AutomationControlChange; readonly keepAwake?: KeepAwakeMode };
    result: AutomationStatusResponse;
  };
  /** An address before it is saved (`""`: a direct connection), else the one in use. */
  "proxy.check": {
    params: { readonly httpProxy?: string; readonly httpProxyScope?: "all" | "conversations" };
    result: { readonly results: readonly ProxyCheckResult[] };
  };
  "setup.get": { params: None; result: SetupStatus };
  /** Only `git` and `model` can be skipped. */
  "setup.setSkipped": { params: { readonly step: SetupStep; readonly skip?: boolean }; result: SetupStatus };
  "setup.setModel": { params: { readonly model?: string }; result: SetupStatus };
  /** `export`: the text of the diagnostics file too. */
  "setup.diagnose": { params: { readonly export?: boolean }; result: { readonly checks: readonly DoctorCheck[]; readonly diagnostics?: string } };
  "onboarding.get": { params: None; result: OnboardingState };
  "onboarding.dismiss": { params: None; result: OnboardingState };
  "browser.openLogin": { params: None; result: AutomationStatusResponse };
  "browser.stop": { params: None; result: AutomationStatusResponse };
  "computer.install": { params: None; result: AutomationStatusResponse };
  "computer.grant": { params: None; result: AutomationStatusResponse };

  // Devices, people and this connection
  "devices.createPairing": { params: None; result: PairingInvite };
  "devices.rename": { params: ById & { readonly name: string }; result: { readonly devices: readonly DeviceInfo[] } };
  "devices.revoke": { params: ById; result: { readonly devices: readonly DeviceInfo[] } };
  "machines.list": { params: None; result: { readonly machines: readonly MachineInfo[] } };
  "members.list": { params: None; result: { readonly members: readonly MemberInfo[] } };
  "members.create": { params: { readonly name: string }; result: { readonly members: readonly MemberInfo[]; readonly invite: PairingInvite } };
  "members.invite": { params: ById; result: { readonly members: readonly MemberInfo[]; readonly invite: PairingInvite } };
  "members.rename": { params: ById & { readonly name: string }; result: { readonly members: readonly MemberInfo[] } };
  "members.setEnabled": { params: ById & { readonly enabled: boolean }; result: { readonly members: readonly MemberInfo[] } };
  "push.register": { params: RegisterPushParams; result: { readonly push: ClientPushStatus } };
  "push.test": { params: { readonly deviceId?: string }; result: { readonly sent: number; readonly errors: readonly string[] } };
  "client.setState": {
    params: { readonly state: ClientPresenceState; readonly conversationId?: string | null; readonly canNotify?: boolean };
    result: { readonly ok: true; readonly state: ClientPresenceState };
  };
  "server.update.get": { params: None; result: ServerUpdateState };
  "server.update.check": { params: None; result: ServerUpdateState };
  "server.update.start": {
    params: { readonly requestId?: string; readonly to?: string; readonly force?: boolean; readonly by?: string };
    /** `started`: the run it began. */
    result: ServerUpdateState & { readonly started: string };
  };
  /** What an assistant asked for, while it waits for an answer. */
  "server.update.getPending": { params: { readonly requestId: string }; result: { readonly pending: UpdateRequestView | null } };
  /** The proxy this host's own traffic takes; null for an app on another machine. */
  "server.update.getProxy": { params: None; result: { readonly proxy: string | null } };
}

export type RpcParams<M extends RequestMethod> = RpcContracts[M]["params"];
export type RpcResult<M extends RequestMethod> = RpcContracts[M]["result"];

type KeysOfEach<T> = T extends unknown ? keyof T & string : never;
/** The names a request's params may have. */
export type ParamName<M extends RequestMethod> = KeysOfEach<RpcParams<M>>;

/** The names that say a param is an id. A new one that is none of these reads as something else: call it `…Id`. */
type IdName = "id" | "ids" | "extraDirs" | `${string}Id` | `${string}Ids`;
type IdNames<P> = Extract<KeysOfEach<P>, IdName>;
type MayBeLeftOut<P, K extends string> = P extends unknown
  ? K extends keyof P
    ? null extends P[K]
      ? true
      : undefined extends P[K]
        ? true
        : false
    : true
  : never;

/** What a row of the table has to say about the ids in params `P`; without any, it says nothing. */
export type IdParams<P, Kind> = [IdNames<P>] extends [never]
  ? { readonly ids?: never }
  : { readonly ids: { readonly [K in IdNames<P> as true extends MayBeLeftOut<P, K> ? `${K}?` : K]: Kind } };

/**
 * Params `P` without a name the contract does not have. The compiler refuses such a name only in a plain literal, not in
 * a variable or a spread, and the server would leave it unread: a task without its project.
 */
export type Exactly<M extends RequestMethod, P> = P & { readonly [K in Exclude<KeysOfEach<P>, ParamName<M>>]: never };

/** What follows the method in a request: its params (left out when it needs none), its key and how long to wait. */
export type RequestArgs<M extends RequestMethod, P> =
  None extends RpcParams<M> ? [params?: Exactly<M, P>, key?: string, timeoutMs?: number] : [params: Exactly<M, P>, key?: string, timeoutMs?: number];
