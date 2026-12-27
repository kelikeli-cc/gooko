// Every request the apps may make (answered with `response`), one row each: which part of the server answers it, who
// may make it, and whether it changes something (a server that is about to restart refuses those). The `RequestMethod`
// type (src/protocol.ts), the access check (src/access.ts), and the dispatch and draining refusal
// (src/gooko/requests.ts) all read this table: a new request is one row here, its params and result in
// src/shared/rpc-contracts.ts, and an answer in its area, which the compiler asks for. No Node.js imports: the desktop
// app takes its types from here too.

/**
 * How a request is authorized (src/access.ts): by the conversation, routine, device or project it names (its person's
 * own), `self` for what only touches the caller, `owner` for what only the owner may do.
 */
export type Access = "conversation" | "schedule" | "device" | "project" | "self" | "owner";

/**
 * Which handler answers (src/gooko/requests.ts lists them); `connection`: src/server.ts itself, for what needs the
 * socket (pairing, presence, drafts, the update card).
 */
export type MethodArea =
  "connection" | "core" | "sessions" | "projects" | "routines" | "tasks" | "skills" | "mcp" | "settings" | "macApps" | "machines" | "push" | "secrets";

export interface MethodSpec {
  readonly area: MethodArea;
  readonly access: Access;
  /** Changes something: refused while the server drains before a restart. */
  readonly mutating?: true;
}

export const METHODS = {
  search: { area: "core", access: "self" },
  conversation_records: { area: "core", access: "conversation" },
  history_around: { area: "core", access: "conversation" },
  create_session: { area: "sessions", access: "self", mutating: true },
  save_assistant: { area: "core", access: "self", mutating: true },
  assistant_profile: { area: "core", access: "conversation" },
  save_assistant_profile: { area: "core", access: "conversation", mutating: true },
  assistant_memory: { area: "core", access: "conversation" },
  /** Avatars to choose from, drawn in Gooko's style. */
  design_avatars: { area: "core", access: "self" },
  delete_assistant: { area: "core", access: "self", mutating: true },
  mark_read: { area: "core", access: "conversation" },
  rename_session: { area: "sessions", access: "conversation" },
  set_model: { area: "core", access: "conversation" },
  list_models: { area: "core", access: "self" },
  browse: { area: "projects", access: "self" },
  get_project: { area: "projects", access: "project" },
  save_project: { area: "projects", access: "project", mutating: true },
  remove_project: { area: "projects", access: "project", mutating: true },
  project_branches: { area: "projects", access: "project" },
  project_copy_preview: { area: "projects", access: "project" },
  list_schedules: { area: "routines", access: "self" },
  save_schedule: { area: "routines", access: "self", mutating: true },
  delete_schedule: { area: "routines", access: "schedule", mutating: true },
  run_schedule: { area: "routines", access: "schedule", mutating: true },
  schedule_runs: { area: "routines", access: "schedule" },
  schedule_history: { area: "routines", access: "self" },
  schedule_run: { area: "routines", access: "schedule" },
  set_schedule_enabled: { area: "routines", access: "schedule", mutating: true },
  // Tasks: the list itself comes with `welcome` and `tasks`; these are what a person does to one.
  task_done: { area: "tasks", access: "self", mutating: true },
  task_reopen: { area: "tasks", access: "self", mutating: true },
  task_park: { area: "tasks", access: "self", mutating: true },
  task_unpark: { area: "tasks", access: "self", mutating: true },
  task_history: { area: "tasks", access: "self" },
  suggestion_accept: { area: "tasks", access: "self", mutating: true },
  suggestion_dismiss: { area: "tasks", access: "self", mutating: true },
  list_skills: { area: "skills", access: "self" },
  get_skill: { area: "skills", access: "self" },
  save_skill: { area: "skills", access: "self", mutating: true },
  delete_skill: { area: "skills", access: "self", mutating: true },
  toggle_skill: { area: "skills", access: "self", mutating: true },
  list_mcp: { area: "mcp", access: "self" },
  save_mcp: { area: "mcp", access: "self", mutating: true },
  delete_mcp: { area: "mcp", access: "self", mutating: true },
  toggle_mcp: { area: "mcp", access: "self", mutating: true },
  probe_mcp: { area: "mcp", access: "self" },
  discover_mcp: { area: "mcp", access: "self" },
  import_mcp: { area: "mcp", access: "self", mutating: true },
  parse_mcp_import: { area: "mcp", access: "self" },
  mcp_login_start: { area: "mcp", access: "self", mutating: true },
  mcp_login_complete: { area: "mcp", access: "self" },
  mcp_login_status: { area: "mcp", access: "self" },
  mcp_login_cancel: { area: "mcp", access: "self" },
  mcp_logout: { area: "mcp", access: "self", mutating: true },
  dismiss_mcp_signin: { area: "mcp", access: "conversation" },
  get_settings: { area: "settings", access: "self" },
  save_settings: { area: "settings", access: "self", mutating: true },
  get_automation_status: { area: "settings", access: "self" },
  save_automation_settings: { area: "settings", access: "owner", mutating: true },
  get_mac_apps: { area: "macApps", access: "owner" },
  save_mac_apps: { area: "macApps", access: "owner", mutating: true },
  grant_mac_app: { area: "macApps", access: "owner", mutating: true },
  distrust_shortcut: { area: "macApps", access: "owner", mutating: true },
  // The computers a person's agents may work on (src/machines).
  list_machines: { area: "machines", access: "self" },
  check_proxy: { area: "settings", access: "owner" },
  model_auth: { area: "settings", access: "owner" },
  setup_status: { area: "settings", access: "owner" },
  setup_skip: { area: "settings", access: "owner" },
  setup_model: { area: "settings", access: "owner", mutating: true },
  setup_doctor: { area: "settings", access: "owner" },
  onboarding_status: { area: "settings", access: "self" },
  dismiss_onboarding: { area: "settings", access: "self", mutating: true },
  browser_open_login: { area: "settings", access: "self" },
  browser_stop: { area: "settings", access: "self" },
  computer_install: { area: "settings", access: "owner", mutating: true },
  computer_grant: { area: "settings", access: "owner", mutating: true },
  create_pairing: { area: "connection", access: "self" },
  rename_device: { area: "core", access: "device", mutating: true },
  revoke_device: { area: "core", access: "device", mutating: true },
  session_info: { area: "sessions", access: "conversation" },
  session_diff: { area: "sessions", access: "conversation" },
  session_setup_action: { area: "sessions", access: "conversation", mutating: true },
  session_run_script: { area: "sessions", access: "conversation" },
  session_merge_pr: { area: "sessions", access: "conversation", mutating: true },
  session_pr_follow: { area: "sessions", access: "conversation", mutating: true },
  session_sync_base: { area: "sessions", access: "conversation", mutating: true },
  session_add_worktree: { area: "sessions", access: "conversation", mutating: true },
  dismiss_interrupted: { area: "core", access: "conversation" },
  list_jobs: { area: "core", access: "conversation" },
  stop_job: { area: "core", access: "conversation", mutating: true },
  save_draft: { area: "connection", access: "conversation" },
  update_queue: { area: "core", access: "conversation" },
  allow_schedule_secrets: { area: "routines", access: "schedule", mutating: true },
  list_secrets: { area: "secrets", access: "conversation" },
  submit_secret: { area: "secrets", access: "conversation", mutating: true },
  set_project_secrets: { area: "secrets", access: "project", mutating: true },
  cancel_secret_request: { area: "secrets", access: "conversation", mutating: true },
  delete_secret: { area: "secrets", access: "conversation", mutating: true },
  revoke_conversation_secrets: { area: "secrets", access: "conversation", mutating: true },
  update_proxy: { area: "connection", access: "self" },
  server_update: { area: "connection", access: "owner" },
  members: { area: "connection", access: "owner" },
  register_push: { area: "push", access: "self", mutating: true },
  set_client_state: { area: "connection", access: "self" },
  test_push: { area: "push", access: "self" },
} as const satisfies Record<string, MethodSpec>;

export type RequestMethod = keyof typeof METHODS;

/** The requests one area's handler answers. */
export type MethodsIn<A extends MethodArea> = { [M in RequestMethod]: (typeof METHODS)[M]["area"] extends A ? M : never }[RequestMethod];

const entries = Object.entries(METHODS) as [RequestMethod, MethodSpec][];

export const METHOD_ACCESS = Object.fromEntries(entries.map(([name, spec]) => [name, spec.access])) as Record<RequestMethod, Access>;

export const MUTATING_METHODS: ReadonlySet<RequestMethod> = new Set(entries.flatMap(([name, spec]) => (spec.mutating ? [name] : [])));
