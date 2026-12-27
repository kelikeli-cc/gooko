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
type InConversation = { readonly conversation: string };
type ById = { readonly id: string };
type McpLayerParam = { readonly layer?: "personal" | "shared" };
type InWorkspace = InConversation & { readonly workspace?: string };

/** An assistant's look, as its editor sends it: null is the usual one again. */
type LookChange = { readonly avatar?: AvatarSpec | null; readonly color?: string | null };

export interface RpcContracts {
  // Conversations
  search: {
    params: {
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
    };
    result: SearchResponse;
  };
  conversation_records: {
    params: InConversation & {
      readonly kind: RecordKind;
      readonly query?: string;
      readonly sinceMs?: number;
      readonly untilMs?: number;
      readonly cursor?: string;
      readonly limit?: number;
    };
    result: ConversationRecordsResponse;
  };
  history_around: {
    params: InConversation & { readonly seq?: number; readonly before?: number; readonly after?: number };
    result: HistoryAroundResponse;
  };
  /** `pending`: this device is away, so it stays unread until someone is at one. */
  mark_read: { params: InConversation; result: { readonly pending?: true } };
  set_model: { params: InConversation & { readonly model: string; readonly thinking?: string }; result: None };
  save_draft: {
    params: InConversation & {
      readonly text: string;
      readonly updatedAt?: number;
      readonly fileIds?: readonly FileInputSpec[];
      readonly quote?: MessageQuote;
    };
    /** `applied: false`: a newer draft is there, and it is this one. */
    result: DraftRecord & { readonly applied: boolean };
  };
  dismiss_interrupted: { params: InConversation & { readonly keys: readonly string[] }; result: None };
  update_queue: {
    params: InConversation &
      (
        | { readonly action: "delete" | "steer_now"; readonly itemId: string }
        | { readonly action: "reorder"; readonly itemIds: readonly string[] }
        | { readonly action: "edit"; readonly itemId: string; readonly text: string; readonly fileIds?: readonly FileInputSpec[] }
        | { readonly action: "clear_all"; readonly keepSteer?: boolean }
      );
    result: { readonly ok: true; readonly alreadySent: boolean; readonly queue: readonly QueuedMessage[]; readonly removed?: readonly QueuedMessage[] };
  };
  list_jobs: { params: InConversation; result: { readonly jobs: readonly BackgroundJobInfo[] } };
  stop_job: { params: InConversation & { readonly jobId: string }; result: { readonly ok: true; readonly jobs: readonly BackgroundJobInfo[] } };

  // Tasks with code
  create_session: {
    params: {
      readonly project?: string;
      /** Whose list its task goes on: an assistant's conversation. */
      readonly list?: string;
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
    result: { readonly conversation: string };
  };
  rename_session: { params: InConversation & { readonly title: string }; result: None };
  session_info: { params: InWorkspace; result: SessionInfo };
  session_diff: {
    params: InWorkspace & { readonly scope?: "working" | "branch"; readonly file?: string; readonly fileOnly?: boolean };
    result: SessionDiffResponse;
  };
  session_setup_action: { params: InConversation & { readonly action: "retry" | "skip" | "cancel" }; result: { readonly ok: true; readonly setup: string } };
  session_run_script: { params: InConversation & { readonly action: "status" | "start" | "stop" }; result: { readonly runner: SessionRunnerState } };
  session_merge_pr: {
    params: InWorkspace & { readonly method?: "squash" | "merge" | "rebase"; readonly deleteBranch?: boolean };
    result: { readonly merged: true; readonly pr?: PrInfo };
  };
  /** `pr`: the pull request shown beside the switch; left out, the session's own. */
  session_pr_follow: { params: InConversation & { readonly enabled: boolean; readonly pr?: string }; result: { readonly prFollow: boolean } };
  session_sync_base: { params: InWorkspace & { readonly mode?: "rebase" | "merge" }; result: { readonly ok: true; readonly summary: string } };
  session_add_worktree: {
    params: InConversation & { readonly repo: string; readonly base?: string; readonly branch?: string };
    result: AddedSessionWorktree;
  };

  // Tasks and suggestions
  task_done: { params: ById; result: { readonly task: TaskInfo } };
  task_reopen: { params: ById; result: { readonly task: TaskInfo } };
  task_park: { params: ById & { readonly until?: number; readonly note?: string }; result: { readonly task: TaskInfo } };
  task_unpark: { params: ById; result: { readonly task: TaskInfo } };
  task_history: {
    params: { readonly limit?: number; readonly after?: { readonly doneAt: number; readonly id: string } };
    result: { readonly tasks: readonly TaskInfo[]; readonly more: boolean };
  };
  suggestion_accept: { params: ById; result: { readonly conversation: string } };
  /** `reason` may only be left out for one its person asked for. */
  suggestion_dismiss: { params: ById & { readonly reason?: "irrelevant" | "handled" | "later" }; result: { readonly ok: true } };

  // Assistants
  save_assistant: {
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
  delete_assistant: { params: ById; result: { readonly ok: true } };
  assistant_profile: { params: InConversation; result: AssistantProfile };
  save_assistant_profile: {
    /** `soulBefore`: the text the change was made to; refused when it is no longer that. */
    params: InConversation & LookChange & { readonly name?: string; readonly description?: string; readonly soul?: string; readonly soulBefore?: string };
    result: AssistantProfile;
  };
  /** With `file`, that one file's text. */
  assistant_memory:
    | { params: InConversation & { readonly file?: undefined }; result: AssistantMemory }
    | { params: InConversation & { readonly file: string }; result: AssistantMemoryFile };
  /** Avatars to choose from, drawn in Gooko's style. */
  design_avatars: { params: { readonly seed?: string }; result: { readonly seed: string; readonly options: readonly AvatarArt[] } };

  // Projects
  browse: { params: { readonly path?: string }; result: { readonly path?: string; readonly folders: readonly HostFolder[] } };
  get_project: { params: ById; result: ProjectDetail };
  save_project: {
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
  remove_project: { params: ById; result: None };
  project_branches: {
    params: { readonly project: string; readonly repo?: string };
    result: { readonly current?: string; readonly branches: readonly string[]; readonly base?: string; readonly repo: string };
  };
  project_copy_preview: { params: { readonly project: string; readonly repo?: string; readonly patterns?: readonly string[] }; result: CopyFilesPreview };
  set_project_secrets: {
    params: ById & { readonly names: readonly string[] };
    result: { readonly id: string; readonly secrets: readonly string[]; readonly snapshot: SecretsSnapshot };
  };

  // Scheduled tasks
  list_schedules: { params: None; result: { readonly schedules: readonly ScheduleInfo[] } };
  save_schedule: {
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
      readonly project?: string;
      readonly assistant?: string;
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
  delete_schedule: { params: ById; result: { readonly deleted: string } };
  /** Starts it and answers at once; `wait` for its end, `precheckOnly` for what its script says. */
  run_schedule: {
    params: ById & { readonly precheckOnly?: boolean; readonly wait?: boolean };
    result:
      | { readonly started: true; readonly id: string }
      | { readonly runId: number; readonly status: ScheduleRunStatus; readonly summary?: string }
      | { readonly status: "error" | "proceed" | "skip"; readonly exitCode: number | null; readonly output: string };
  };
  set_schedule_enabled: { params: ById & { readonly enabled: boolean }; result: { readonly schedule: ScheduleInfo } };
  schedule_runs: { params: ById & { readonly limit?: number }; result: { readonly runs: readonly ScheduleRunInfo[] } };
  schedule_run: { params: { readonly run: number }; result: { readonly run: ScheduleRunInfo } };
  schedule_history: { params: { readonly since?: number }; result: { readonly runs: readonly ScheduleHistoryRun[] } };
  allow_schedule_secrets: { params: ById & { readonly names: readonly string[] }; result: { readonly schedule: ScheduleInfo } };

  // Skills
  list_skills: { params: None; result: { readonly skills: readonly SkillInfo[] } };
  get_skill: { params: ById; result: { readonly skill: SkillDetail } };
  save_skill: {
    params: {
      readonly scope: Exclude<SkillScope, "builtin">;
      readonly project?: string;
      readonly name: string;
      readonly description: string;
      readonly body: string;
      readonly disableModelInvocation?: boolean;
      readonly previousId?: string;
    };
    result: { readonly skill?: SkillInfo };
  };
  delete_skill: { params: ById; result: { readonly deleted: string } };
  toggle_skill: { params: ById & { readonly enabled: boolean }; result: { readonly id: string; readonly enabled: boolean } };

  // Integrations and the Mac's apps
  list_mcp: { params: None; result: { readonly servers: readonly McpServerConfig[] } };
  save_mcp: {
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
  delete_mcp: { params: McpLayerParam & { readonly name: string }; result: { readonly deleted: string } };
  toggle_mcp: {
    params: McpLayerParam & { readonly name: string; readonly enabled: boolean };
    result: { readonly name: string; readonly enabled: boolean };
  };
  probe_mcp: { params: None; result: { readonly servers: readonly McpProbeServer[]; readonly errors: readonly string[] } };
  discover_mcp: { params: McpLayerParam; result: { readonly candidates: readonly DiscoveredMcpServer[] } };
  parse_mcp_import: { params: McpLayerParam & { readonly text: string }; result: { readonly servers: readonly McpImportPreview[] } };
  import_mcp: {
    params: McpLayerParam & { readonly ids?: readonly string[]; readonly text?: string };
    result: { readonly imported: readonly McpServerConfig[]; readonly servers: readonly McpServerConfig[] };
  };
  mcp_login_start: { params: { readonly name: string }; result: McpLoginView & { readonly loginId: string } };
  mcp_login_complete: { params: { readonly loginId: string; readonly redirectUrl: string }; result: McpLoginView };
  mcp_login_status: { params: { readonly loginId: string }; result: McpLoginView };
  mcp_login_cancel: { params: { readonly loginId: string }; result: { readonly cancelled: boolean } };
  mcp_logout: { params: { readonly name: string }; result: { readonly loggedOut: true } };
  dismiss_mcp_signin: { params: InConversation & { readonly server: string }; result: { readonly dismissed: true } };
  get_mac_apps: { params: None; result: MacAppsStatus };
  save_mac_apps: { params: MacAppsChange; result: MacAppsStatus };
  grant_mac_app: { params: { readonly app: MacAppId }; result: MacAppsStatus };
  distrust_shortcut: { params: ById; result: MacAppsStatus };

  // Models
  list_models: {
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
  model_auth:
    | { params: { readonly action: "list" | "link_pi" | "unlink_pi" } | { readonly action: "logout"; readonly provider: string }; result: ModelSignIns }
    | {
        params:
          | { readonly action: "start"; readonly provider: string; readonly method: "oauth" | "api_key" }
          | { readonly action: "status" | "cancel"; readonly loginId: string }
          | { readonly action: "answer"; readonly loginId: string; readonly promptId: number; readonly value: string };
        result: ModelLoginView;
      }
    | { params: { readonly action: "test"; readonly model?: string }; result: ModelTest };

  // Secrets
  list_secrets: { params: Partial<InConversation>; result: SecretsSnapshot };
  submit_secret: {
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
      readonly routine?: string;
      readonly project?: string;
    };
    result: {
      readonly ok: true;
      readonly name: string;
      readonly scope: SecretScope;
      readonly routine?: string;
      readonly project?: string;
      readonly snapshot: SecretsSnapshot;
    };
  };
  cancel_secret_request: {
    params: InConversation & { readonly requestId?: string; readonly notifyAgent?: boolean };
    result: { readonly ok: true; readonly cancelled: boolean };
  };
  delete_secret: {
    params: Partial<InConversation> & { readonly name: string; readonly scope?: "permanent" | "temporary" };
    result: { readonly ok: true; readonly snapshot: SecretsSnapshot };
  };
  revoke_conversation_secrets: {
    params: Partial<InConversation> & { readonly name?: string; readonly scope?: "temporary" | "all" };
    result: { readonly ok: true; readonly revoked: number; readonly snapshot: SecretsSnapshot };
  };

  // Settings, setup, browser and computer
  get_settings: { params: None; result: SettingsSnapshot };
  save_settings: { params: SettingsChange; result: SettingsSnapshot };
  get_automation_status: { params: None; result: AutomationStatusResponse };
  save_automation_settings: {
    params: { readonly browserControl?: AutomationControlChange; readonly computerControl?: AutomationControlChange; readonly keepAwake?: KeepAwakeMode };
    result: AutomationStatusResponse;
  };
  /** An address before it is saved (`""`: a direct connection), else the one in use. */
  check_proxy: {
    params: { readonly httpProxy?: string; readonly httpProxyScope?: "all" | "conversations" };
    result: { readonly results: readonly ProxyCheckResult[] };
  };
  setup_status: { params: None; result: SetupStatus };
  /** Only `git` and `model` can be skipped. */
  setup_skip: { params: { readonly step: SetupStep; readonly skip?: boolean }; result: SetupStatus };
  setup_model: { params: { readonly model?: string }; result: SetupStatus };
  /** `export`: the text of the diagnostics file too. */
  setup_doctor: { params: { readonly export?: boolean }; result: { readonly checks: readonly DoctorCheck[]; readonly diagnostics?: string } };
  onboarding_status: { params: None; result: OnboardingState };
  dismiss_onboarding: { params: None; result: OnboardingState };
  browser_open_login: { params: None; result: AutomationStatusResponse };
  browser_stop: { params: None; result: AutomationStatusResponse };
  computer_install: { params: None; result: AutomationStatusResponse };
  computer_grant: { params: None; result: AutomationStatusResponse };

  // Devices, people and this connection
  create_pairing: { params: None; result: PairingInvite };
  rename_device: { params: ById & { readonly name: string }; result: { readonly devices: readonly DeviceInfo[] } };
  revoke_device: { params: ById; result: { readonly devices: readonly DeviceInfo[] } };
  list_machines: { params: None; result: { readonly machines: readonly MachineInfo[] } };
  members: {
    params:
      | { readonly op?: "list" }
      | { readonly op: "create"; readonly name: string }
      | { readonly op: "rename"; readonly id: string; readonly name: string }
      | { readonly op: "invite" | "enable" | "disable"; readonly id: string };
    /** `invite`: for `create` and `invite`. */
    result: { readonly members: readonly MemberInfo[]; readonly invite?: PairingInvite };
  };
  register_push: { params: RegisterPushParams; result: { readonly push: ClientPushStatus } };
  test_push: { params: { readonly deviceId?: string }; result: { readonly sent: number; readonly errors: readonly string[] } };
  set_client_state: {
    params: { readonly state: ClientPresenceState; readonly conversationId?: string | null; readonly canNotify?: boolean };
    result: { readonly ok: true; readonly state: ClientPresenceState };
  };
  server_update:
    | {
        params:
          | { readonly op?: "state" | "check" }
          | { readonly op: "start"; readonly request?: string; readonly to?: string; readonly force?: boolean; readonly by?: string };
        /** `started`: the run `start` began. */
        result: ServerUpdateState & { readonly started?: string };
      }
    | { params: { readonly op: "pending"; readonly request: string }; result: { readonly pending: UpdateRequestView | null } };
  /** The proxy this host's own traffic takes; null for an app on another machine. */
  update_proxy: { params: None; result: { readonly proxy: string | null } };
}

export type RpcParams<M extends RequestMethod> = RpcContracts[M]["params"];
export type RpcResult<M extends RequestMethod> = RpcContracts[M]["result"];

/** The methods that answer one thing or another by their params. They go when each becomes a method of its own. */
export type VariedMethod = "assistant_memory" | "model_auth" | "server_update";
type ResultFor<C, P> = C extends { params: infer Q; result: infer R } ? (P extends Q ? R : never) : never;
export type VariedResult<M extends VariedMethod, P> = ResultFor<RpcContracts[M], P>;

type KeysOfEach<T> = T extends unknown ? keyof T & string : never;
/** The names a request's params may have. */
export type ParamName<M extends RequestMethod> = KeysOfEach<RpcParams<M>>;

/** The names that say a param is an id. A new one that is none of these reads as something else: call it `…Id`. */
type IdName = "id" | "ids" | "conversation" | "project" | "routine" | "run" | "assistant" | "list" | "extraDirs" | `${string}Id` | `${string}Ids`;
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

/** What follows the method in a request: its params (left out when it needs none), its key and how long to wait. */
export type RequestArgs<M extends RequestMethod> =
  None extends RpcParams<M> ? [params?: RpcParams<M>, key?: string, timeoutMs?: number] : [params: RpcParams<M>, key?: string, timeoutMs?: number];
