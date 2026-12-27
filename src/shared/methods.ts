// Every request the apps may make (answered with `response`), one row each: which part of the server answers it, who
// may make it, whose things it may name, and whether it goes on while the server is about to restart. The
// `RequestMethod` type (src/protocol.ts), the access check (src/access.ts), and the dispatch and restart refusal
// (src/gooko/requests.ts) all read this table: a new request is one row here, its params and result in
// src/shared/rpc-contracts.ts, and an answer in its area, which the compiler asks for. No Node.js imports: the desktop
// app takes its types from here too.

import type { IdParams, RpcContracts } from "./rpc-contracts.ts";

/** Who may ask: anyone, for what is their own, or only the admin. */
export type Access = "self" | "owner";

/**
 * What an id in the params names, checked before the request is answered (src/access.ts `authorize`): someone else's is
 * answered like one that does not exist. `handler`: the request's own code looks it up among the caller's
 * (test/access-table.test.ts goes through those). `files`, `folders`: a list.
 */
export type IdKind =
  | "conversation"
  | "project"
  /** Also one that was removed: its archived conversations can still be searched. */
  | "projectOrRemoved"
  | "schedule"
  /** Also one there is not yet: it is saved under that id. */
  | "scheduleOrNew"
  | "run"
  | "device"
  | "files"
  | "folders"
  | "handler";

/**
 * Which handler answers (src/gooko/requests.ts lists them); `connection`: src/server.ts itself, for what needs the
 * socket (pairing, presence, drafts, the update card).
 */
export type MethodArea =
  "connection" | "core" | "sessions" | "projects" | "routines" | "tasks" | "skills" | "mcp" | "settings" | "macApps" | "machines" | "push" | "secrets";

export interface MethodSpec {
  readonly area: MethodArea;
  readonly access: Access;
  /** By the param's name, with a `?` when it may be left out (or null). */
  readonly ids?: Readonly<Record<string, IdKind>>;
  /** Whether it is still answered while the server finishes what runs before a restart: what starts or changes something is not. */
  readonly whileRestarting: "refuse" | "allow";
}

/** A row names every id the contract has, so that none can go unchecked. */
type Table = { readonly [M in keyof RpcContracts]: MethodSpec & IdParams<RpcContracts[M]["params"], IdKind> };

export const METHODS = {
  search: { area: "core", access: "self", ids: { "conversationId?": "conversation", "project?": "projectOrRemoved" }, whileRestarting: "allow" },
  conversation_records: { area: "core", access: "self", ids: { conversation: "conversation" }, whileRestarting: "allow" },
  history_around: { area: "core", access: "self", ids: { conversation: "conversation" }, whileRestarting: "allow" },
  create_session: {
    area: "sessions",
    access: "self",
    ids: { "project?": "project", "list?": "conversation", "extraDirs?": "folders", "fileIds?": "files" },
    whileRestarting: "refuse",
  },
  save_assistant: { area: "core", access: "self", ids: { "id?": "handler" }, whileRestarting: "refuse" },
  assistant_profile: { area: "core", access: "self", ids: { conversation: "conversation" }, whileRestarting: "allow" },
  save_assistant_profile: { area: "core", access: "self", ids: { conversation: "conversation" }, whileRestarting: "refuse" },
  assistant_memory: { area: "core", access: "self", ids: { conversation: "conversation" }, whileRestarting: "allow" },
  /** Avatars to choose from, drawn in Gooko's style. */
  design_avatars: { area: "core", access: "self", whileRestarting: "allow" },
  delete_assistant: { area: "core", access: "self", ids: { id: "handler" }, whileRestarting: "refuse" },
  mark_read: { area: "core", access: "self", ids: { conversation: "conversation" }, whileRestarting: "allow" },
  rename_session: { area: "sessions", access: "self", ids: { conversation: "conversation" }, whileRestarting: "allow" },
  set_model: { area: "core", access: "self", ids: { conversation: "conversation" }, whileRestarting: "refuse" },
  list_models: { area: "core", access: "self", whileRestarting: "allow" },
  browse: { area: "projects", access: "self", whileRestarting: "allow" },
  get_project: { area: "projects", access: "self", ids: { id: "project" }, whileRestarting: "allow" },
  save_project: { area: "projects", access: "self", ids: { "id?": "project" }, whileRestarting: "refuse" },
  remove_project: { area: "projects", access: "self", ids: { id: "project" }, whileRestarting: "refuse" },
  project_branches: { area: "projects", access: "self", ids: { project: "project" }, whileRestarting: "allow" },
  project_copy_preview: { area: "projects", access: "self", ids: { project: "project" }, whileRestarting: "allow" },
  list_schedules: { area: "routines", access: "self", whileRestarting: "allow" },
  save_schedule: {
    area: "routines",
    access: "self",
    ids: { "id?": "scheduleOrNew", "project?": "project", "assistant?": "handler" },
    whileRestarting: "refuse",
  },
  delete_schedule: { area: "routines", access: "self", ids: { id: "schedule" }, whileRestarting: "refuse" },
  run_schedule: { area: "routines", access: "self", ids: { id: "schedule" }, whileRestarting: "refuse" },
  schedule_runs: { area: "routines", access: "self", ids: { id: "schedule" }, whileRestarting: "allow" },
  schedule_history: { area: "routines", access: "self", whileRestarting: "allow" },
  schedule_run: { area: "routines", access: "self", ids: { run: "run" }, whileRestarting: "allow" },
  set_schedule_enabled: { area: "routines", access: "self", ids: { id: "schedule" }, whileRestarting: "refuse" },
  // Tasks: the list itself comes with `welcome` and `tasks`; these are what a person does to one.
  task_done: { area: "tasks", access: "self", ids: { id: "handler" }, whileRestarting: "refuse" },
  task_reopen: { area: "tasks", access: "self", ids: { id: "handler" }, whileRestarting: "refuse" },
  task_park: { area: "tasks", access: "self", ids: { id: "handler" }, whileRestarting: "refuse" },
  task_unpark: { area: "tasks", access: "self", ids: { id: "handler" }, whileRestarting: "refuse" },
  task_history: { area: "tasks", access: "self", whileRestarting: "allow" },
  suggestion_accept: { area: "tasks", access: "self", ids: { id: "handler" }, whileRestarting: "refuse" },
  suggestion_dismiss: { area: "tasks", access: "self", ids: { id: "handler" }, whileRestarting: "refuse" },
  list_skills: { area: "skills", access: "self", whileRestarting: "allow" },
  get_skill: { area: "skills", access: "self", ids: { id: "handler" }, whileRestarting: "allow" },
  save_skill: { area: "skills", access: "self", ids: { "project?": "project", "previousId?": "handler" }, whileRestarting: "refuse" },
  delete_skill: { area: "skills", access: "self", ids: { id: "handler" }, whileRestarting: "refuse" },
  toggle_skill: { area: "skills", access: "self", ids: { id: "handler" }, whileRestarting: "refuse" },
  list_mcp: { area: "mcp", access: "self", whileRestarting: "allow" },
  save_mcp: { area: "mcp", access: "self", whileRestarting: "refuse" },
  delete_mcp: { area: "mcp", access: "self", whileRestarting: "refuse" },
  toggle_mcp: { area: "mcp", access: "self", whileRestarting: "refuse" },
  probe_mcp: { area: "mcp", access: "self", whileRestarting: "allow" },
  discover_mcp: { area: "mcp", access: "self", whileRestarting: "allow" },
  import_mcp: { area: "mcp", access: "self", ids: { "ids?": "handler" }, whileRestarting: "refuse" },
  parse_mcp_import: { area: "mcp", access: "self", whileRestarting: "allow" },
  mcp_login_start: { area: "mcp", access: "self", whileRestarting: "refuse" },
  mcp_login_complete: { area: "mcp", access: "self", ids: { loginId: "handler" }, whileRestarting: "allow" },
  mcp_login_status: { area: "mcp", access: "self", ids: { loginId: "handler" }, whileRestarting: "allow" },
  mcp_login_cancel: { area: "mcp", access: "self", ids: { loginId: "handler" }, whileRestarting: "allow" },
  mcp_logout: { area: "mcp", access: "self", whileRestarting: "refuse" },
  dismiss_mcp_signin: { area: "mcp", access: "self", ids: { conversation: "conversation" }, whileRestarting: "allow" },
  get_settings: { area: "settings", access: "self", whileRestarting: "allow" },
  save_settings: { area: "settings", access: "self", whileRestarting: "refuse" },
  get_automation_status: { area: "settings", access: "self", whileRestarting: "allow" },
  save_automation_settings: { area: "settings", access: "owner", whileRestarting: "refuse" },
  get_mac_apps: { area: "macApps", access: "owner", whileRestarting: "allow" },
  save_mac_apps: { area: "macApps", access: "owner", whileRestarting: "refuse" },
  grant_mac_app: { area: "macApps", access: "owner", whileRestarting: "refuse" },
  distrust_shortcut: { area: "macApps", access: "owner", ids: { id: "handler" }, whileRestarting: "refuse" },
  // The computers a person's agents may work on (src/machines).
  list_machines: { area: "machines", access: "self", whileRestarting: "allow" },
  check_proxy: { area: "settings", access: "owner", whileRestarting: "allow" },
  model_auth: { area: "settings", access: "owner", ids: { "loginId?": "handler", "promptId?": "handler" }, whileRestarting: "allow" },
  setup_status: { area: "settings", access: "owner", whileRestarting: "allow" },
  setup_skip: { area: "settings", access: "owner", whileRestarting: "allow" },
  setup_model: { area: "settings", access: "owner", whileRestarting: "refuse" },
  setup_doctor: { area: "settings", access: "owner", whileRestarting: "allow" },
  onboarding_status: { area: "settings", access: "self", whileRestarting: "allow" },
  dismiss_onboarding: { area: "settings", access: "self", whileRestarting: "refuse" },
  browser_open_login: { area: "settings", access: "self", whileRestarting: "allow" },
  browser_stop: { area: "settings", access: "self", whileRestarting: "allow" },
  computer_install: { area: "settings", access: "owner", whileRestarting: "refuse" },
  computer_grant: { area: "settings", access: "owner", whileRestarting: "refuse" },
  create_pairing: { area: "connection", access: "self", whileRestarting: "allow" },
  rename_device: { area: "core", access: "self", ids: { id: "device" }, whileRestarting: "refuse" },
  revoke_device: { area: "core", access: "self", ids: { id: "device" }, whileRestarting: "refuse" },
  session_info: { area: "sessions", access: "self", ids: { conversation: "conversation" }, whileRestarting: "allow" },
  session_diff: { area: "sessions", access: "self", ids: { conversation: "conversation" }, whileRestarting: "allow" },
  session_setup_action: { area: "sessions", access: "self", ids: { conversation: "conversation" }, whileRestarting: "refuse" },
  session_run_script: { area: "sessions", access: "self", ids: { conversation: "conversation" }, whileRestarting: "allow" },
  session_merge_pr: { area: "sessions", access: "self", ids: { conversation: "conversation" }, whileRestarting: "refuse" },
  session_pr_follow: { area: "sessions", access: "self", ids: { conversation: "conversation" }, whileRestarting: "refuse" },
  session_sync_base: { area: "sessions", access: "self", ids: { conversation: "conversation" }, whileRestarting: "refuse" },
  session_add_worktree: { area: "sessions", access: "self", ids: { conversation: "conversation" }, whileRestarting: "refuse" },
  dismiss_interrupted: { area: "core", access: "self", ids: { conversation: "conversation" }, whileRestarting: "allow" },
  list_jobs: { area: "core", access: "self", ids: { conversation: "conversation" }, whileRestarting: "allow" },
  stop_job: { area: "core", access: "self", ids: { conversation: "conversation", jobId: "handler" }, whileRestarting: "refuse" },
  /** Its files are looked up only when the draft is kept: one written before the one that is there may name files that are gone. */
  save_draft: { area: "connection", access: "self", ids: { conversation: "conversation", "fileIds?": "handler" }, whileRestarting: "allow" },
  update_queue: {
    area: "core",
    access: "self",
    ids: { conversation: "conversation", "itemId?": "handler", "itemIds?": "handler", "fileIds?": "files" },
    whileRestarting: "refuse",
  },
  allow_schedule_secrets: { area: "routines", access: "self", ids: { id: "schedule" }, whileRestarting: "refuse" },
  list_secrets: { area: "secrets", access: "self", ids: { "conversation?": "conversation" }, whileRestarting: "allow" },
  submit_secret: {
    area: "secrets",
    access: "self",
    ids: { "conversation?": "conversation", "project?": "project", "routine?": "schedule", "requestId?": "handler" },
    whileRestarting: "refuse",
  },
  set_project_secrets: { area: "secrets", access: "self", ids: { id: "project" }, whileRestarting: "refuse" },
  cancel_secret_request: { area: "secrets", access: "self", ids: { conversation: "conversation", "requestId?": "handler" }, whileRestarting: "refuse" },
  delete_secret: { area: "secrets", access: "self", ids: { "conversation?": "conversation" }, whileRestarting: "refuse" },
  revoke_conversation_secrets: { area: "secrets", access: "self", ids: { "conversation?": "conversation" }, whileRestarting: "refuse" },
  update_proxy: { area: "connection", access: "self", whileRestarting: "allow" },
  server_update: { area: "connection", access: "owner", whileRestarting: "allow" },
  members: { area: "connection", access: "owner", ids: { "id?": "handler" }, whileRestarting: "allow" },
  register_push: { area: "push", access: "self", whileRestarting: "refuse" },
  set_client_state: { area: "connection", access: "self", ids: { "conversationId?": "conversation" }, whileRestarting: "allow" },
  test_push: { area: "push", access: "self", ids: { "deviceId?": "device" }, whileRestarting: "allow" },
} as const satisfies Table;

export type RequestMethod = keyof typeof METHODS;

/** The requests one area's handler answers. */
export type MethodsIn<A extends MethodArea> = { [M in RequestMethod]: (typeof METHODS)[M]["area"] extends A ? M : never }[RequestMethod];

export const methodSpec = (method: RequestMethod): MethodSpec => METHODS[method];
