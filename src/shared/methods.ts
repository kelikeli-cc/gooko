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
  // Conversations
  "conversations.search": {
    area: "core",
    access: "self",
    ids: { "conversationId?": "conversation", "projectId?": "projectOrRemoved" },
    whileRestarting: "allow",
  },
  "conversations.records.list": { area: "core", access: "self", ids: { id: "conversation" }, whileRestarting: "allow" },
  "conversations.history.getAround": { area: "core", access: "self", ids: { id: "conversation" }, whileRestarting: "allow" },
  "conversations.markRead": { area: "core", access: "self", ids: { id: "conversation" }, whileRestarting: "allow" },
  "conversations.setModel": { area: "core", access: "self", ids: { id: "conversation" }, whileRestarting: "refuse" },
  /** Its files are looked up only when the draft is kept: one written before the one that is there may name files that are gone. */
  "conversations.draft.save": { area: "connection", access: "self", ids: { id: "conversation", "fileIds?": "handler" }, whileRestarting: "allow" },
  "conversations.unsent.dismiss": { area: "core", access: "self", ids: { id: "conversation" }, whileRestarting: "allow" },
  "conversations.queue.edit": { area: "core", access: "self", ids: { id: "conversation", itemId: "handler", "fileIds?": "files" }, whileRestarting: "refuse" },
  "conversations.queue.delete": { area: "core", access: "self", ids: { id: "conversation", itemId: "handler" }, whileRestarting: "refuse" },
  "conversations.queue.reorder": { area: "core", access: "self", ids: { id: "conversation", itemIds: "handler" }, whileRestarting: "refuse" },
  "conversations.queue.sendNow": { area: "core", access: "self", ids: { id: "conversation", itemId: "handler" }, whileRestarting: "refuse" },
  "conversations.queue.clear": { area: "core", access: "self", ids: { id: "conversation" }, whileRestarting: "refuse" },
  "jobs.list": { area: "core", access: "self", ids: { conversationId: "conversation" }, whileRestarting: "allow" },
  "jobs.stop": { area: "core", access: "self", ids: { conversationId: "conversation", id: "handler" }, whileRestarting: "refuse" },

  // Tasks with code (sessions)
  "sessions.create": {
    area: "sessions",
    access: "self",
    ids: { "projectId?": "project", "assistantConversationId?": "conversation", "extraDirs?": "folders", "fileIds?": "files" },
    whileRestarting: "refuse",
  },
  "sessions.rename": { area: "sessions", access: "self", ids: { id: "conversation" }, whileRestarting: "allow" },
  "sessions.get": { area: "sessions", access: "self", ids: { id: "conversation" }, whileRestarting: "allow" },
  "sessions.diff.get": { area: "sessions", access: "self", ids: { id: "conversation" }, whileRestarting: "allow" },
  "sessions.setup.retry": { area: "sessions", access: "self", ids: { id: "conversation" }, whileRestarting: "refuse" },
  "sessions.setup.skip": { area: "sessions", access: "self", ids: { id: "conversation" }, whileRestarting: "refuse" },
  "sessions.setup.cancel": { area: "sessions", access: "self", ids: { id: "conversation" }, whileRestarting: "refuse" },
  "sessions.script.get": { area: "sessions", access: "self", ids: { id: "conversation" }, whileRestarting: "allow" },
  "sessions.script.start": { area: "sessions", access: "self", ids: { id: "conversation" }, whileRestarting: "refuse" },
  "sessions.script.stop": { area: "sessions", access: "self", ids: { id: "conversation" }, whileRestarting: "allow" },
  "sessions.pr.merge": { area: "sessions", access: "self", ids: { id: "conversation" }, whileRestarting: "refuse" },
  "sessions.pr.setFollowed": { area: "sessions", access: "self", ids: { id: "conversation" }, whileRestarting: "refuse" },
  "sessions.base.sync": { area: "sessions", access: "self", ids: { id: "conversation" }, whileRestarting: "refuse" },
  "sessions.worktrees.add": { area: "sessions", access: "self", ids: { id: "conversation" }, whileRestarting: "refuse" },

  // Tasks and suggestions
  /** The list itself comes with `welcome` and `tasks`; these are what a person does to one. */
  "tasks.complete": { area: "tasks", access: "self", ids: { id: "handler" }, whileRestarting: "refuse" },
  "tasks.reopen": { area: "tasks", access: "self", ids: { id: "handler" }, whileRestarting: "refuse" },
  "tasks.park": { area: "tasks", access: "self", ids: { id: "handler" }, whileRestarting: "refuse" },
  "tasks.unpark": { area: "tasks", access: "self", ids: { id: "handler" }, whileRestarting: "refuse" },
  "tasks.history.list": { area: "tasks", access: "self", whileRestarting: "allow" },
  "suggestions.accept": { area: "tasks", access: "self", ids: { id: "handler" }, whileRestarting: "refuse" },
  "suggestions.dismiss": { area: "tasks", access: "self", ids: { id: "handler" }, whileRestarting: "refuse" },

  // Assistants
  "assistants.save": { area: "core", access: "self", ids: { "id?": "handler" }, whileRestarting: "refuse" },
  "assistants.delete": { area: "core", access: "self", ids: { id: "handler" }, whileRestarting: "refuse" },
  "assistants.profile.get": { area: "core", access: "self", ids: { conversationId: "conversation" }, whileRestarting: "allow" },
  "assistants.profile.save": { area: "core", access: "self", ids: { conversationId: "conversation" }, whileRestarting: "refuse" },
  "assistants.memory.list": { area: "core", access: "self", ids: { conversationId: "conversation" }, whileRestarting: "allow" },
  "assistants.memory.get": { area: "core", access: "self", ids: { conversationId: "conversation" }, whileRestarting: "allow" },
  /** Avatars to choose from, drawn in Gooko's style. */
  "assistants.avatars.suggest": { area: "core", access: "self", whileRestarting: "allow" },

  // Projects
  "projects.browse": { area: "projects", access: "self", whileRestarting: "allow" },
  "projects.get": { area: "projects", access: "self", ids: { id: "project" }, whileRestarting: "allow" },
  "projects.save": { area: "projects", access: "self", ids: { "id?": "project" }, whileRestarting: "refuse" },
  "projects.remove": { area: "projects", access: "self", ids: { id: "project" }, whileRestarting: "refuse" },
  "projects.branches.list": { area: "projects", access: "self", ids: { id: "project" }, whileRestarting: "allow" },
  "projects.copyFiles.preview": { area: "projects", access: "self", ids: { id: "project" }, whileRestarting: "allow" },
  "projects.secrets.set": { area: "secrets", access: "self", ids: { id: "project" }, whileRestarting: "refuse" },

  // Scheduled tasks
  "schedules.list": { area: "routines", access: "self", whileRestarting: "allow" },
  "schedules.save": {
    area: "routines",
    access: "self",
    ids: { "id?": "scheduleOrNew", "projectId?": "project", "assistantId?": "handler" },
    whileRestarting: "refuse",
  },
  "schedules.delete": { area: "routines", access: "self", ids: { id: "schedule" }, whileRestarting: "refuse" },
  "schedules.run": { area: "routines", access: "self", ids: { id: "schedule" }, whileRestarting: "refuse" },
  "schedules.setEnabled": { area: "routines", access: "self", ids: { id: "schedule" }, whileRestarting: "refuse" },
  "schedules.runs.list": { area: "routines", access: "self", ids: { id: "schedule" }, whileRestarting: "allow" },
  "schedules.runs.get": { area: "routines", access: "self", ids: { runId: "run" }, whileRestarting: "allow" },
  "schedules.runs.listRecent": { area: "routines", access: "self", whileRestarting: "allow" },
  "schedules.secrets.allow": { area: "routines", access: "self", ids: { id: "schedule" }, whileRestarting: "refuse" },

  // Skills
  "skills.list": { area: "skills", access: "self", whileRestarting: "allow" },
  "skills.get": { area: "skills", access: "self", ids: { id: "handler" }, whileRestarting: "allow" },
  "skills.save": { area: "skills", access: "self", ids: { "projectId?": "project", "previousId?": "handler" }, whileRestarting: "refuse" },
  "skills.delete": { area: "skills", access: "self", ids: { id: "handler" }, whileRestarting: "refuse" },
  "skills.setEnabled": { area: "skills", access: "self", ids: { id: "handler" }, whileRestarting: "refuse" },

  // Integrations (MCP) and Mac apps
  "mcp.list": { area: "mcp", access: "self", whileRestarting: "allow" },
  "mcp.save": { area: "mcp", access: "self", whileRestarting: "refuse" },
  "mcp.delete": { area: "mcp", access: "self", whileRestarting: "refuse" },
  "mcp.setEnabled": { area: "mcp", access: "self", whileRestarting: "refuse" },
  "mcp.probe": { area: "mcp", access: "self", whileRestarting: "allow" },
  "mcp.discover": { area: "mcp", access: "self", whileRestarting: "allow" },
  "mcp.parseImport": { area: "mcp", access: "self", whileRestarting: "allow" },
  "mcp.import": { area: "mcp", access: "self", ids: { "ids?": "handler" }, whileRestarting: "refuse" },
  "mcp.login.start": { area: "mcp", access: "self", whileRestarting: "refuse" },
  "mcp.login.complete": { area: "mcp", access: "self", ids: { loginId: "handler" }, whileRestarting: "allow" },
  "mcp.login.get": { area: "mcp", access: "self", ids: { loginId: "handler" }, whileRestarting: "allow" },
  "mcp.login.cancel": { area: "mcp", access: "self", ids: { loginId: "handler" }, whileRestarting: "allow" },
  "mcp.logout": { area: "mcp", access: "self", whileRestarting: "refuse" },
  "mcp.login.dismiss": { area: "mcp", access: "self", ids: { conversationId: "conversation" }, whileRestarting: "allow" },
  "macApps.get": { area: "macApps", access: "owner", whileRestarting: "allow" },
  "macApps.update": { area: "macApps", access: "owner", whileRestarting: "refuse" },
  "macApps.grant": { area: "macApps", access: "owner", whileRestarting: "refuse" },
  "macApps.shortcuts.distrust": { area: "macApps", access: "owner", ids: { id: "handler" }, whileRestarting: "refuse" },

  // Models
  "models.list": { area: "core", access: "self", whileRestarting: "allow" },
  "models.test": { area: "settings", access: "owner", whileRestarting: "allow" },
  "models.auth.list": { area: "settings", access: "owner", whileRestarting: "allow" },
  "models.auth.start": { area: "settings", access: "owner", whileRestarting: "refuse" },
  "models.auth.get": { area: "settings", access: "owner", ids: { loginId: "handler" }, whileRestarting: "allow" },
  "models.auth.answer": { area: "settings", access: "owner", ids: { loginId: "handler", promptId: "handler" }, whileRestarting: "allow" },
  "models.auth.cancel": { area: "settings", access: "owner", ids: { loginId: "handler" }, whileRestarting: "allow" },
  "models.auth.logout": { area: "settings", access: "owner", whileRestarting: "refuse" },
  "models.auth.linkPi": { area: "settings", access: "owner", whileRestarting: "refuse" },
  "models.auth.unlinkPi": { area: "settings", access: "owner", whileRestarting: "refuse" },

  // Secrets
  "secrets.list": { area: "secrets", access: "self", ids: { "conversationId?": "conversation" }, whileRestarting: "allow" },
  "secrets.submit": {
    area: "secrets",
    access: "self",
    ids: { "conversationId?": "conversation", "projectId?": "project", "scheduleId?": "schedule", "requestId?": "handler" },
    whileRestarting: "refuse",
  },
  "secrets.requests.cancel": { area: "secrets", access: "self", ids: { conversationId: "conversation", "requestId?": "handler" }, whileRestarting: "refuse" },
  "secrets.delete": { area: "secrets", access: "self", ids: { "conversationId?": "conversation" }, whileRestarting: "refuse" },
  "secrets.revoke": { area: "secrets", access: "self", ids: { "conversationId?": "conversation" }, whileRestarting: "refuse" },

  // Settings, setup, browser and computer
  "settings.get": { area: "settings", access: "self", whileRestarting: "allow" },
  "settings.update": { area: "settings", access: "self", whileRestarting: "refuse" },
  "automation.get": { area: "settings", access: "self", whileRestarting: "allow" },
  "automation.update": { area: "settings", access: "owner", whileRestarting: "refuse" },
  "proxy.check": { area: "settings", access: "owner", whileRestarting: "allow" },
  "setup.get": { area: "settings", access: "owner", whileRestarting: "allow" },
  "setup.setSkipped": { area: "settings", access: "owner", whileRestarting: "allow" },
  "setup.setModel": { area: "settings", access: "owner", whileRestarting: "refuse" },
  "setup.diagnose": { area: "settings", access: "owner", whileRestarting: "allow" },
  "onboarding.get": { area: "settings", access: "self", whileRestarting: "allow" },
  "onboarding.dismiss": { area: "settings", access: "self", whileRestarting: "refuse" },
  "browser.openLogin": { area: "settings", access: "self", whileRestarting: "allow" },
  "browser.stop": { area: "settings", access: "self", whileRestarting: "allow" },
  "computer.install": { area: "settings", access: "owner", whileRestarting: "refuse" },
  "computer.grant": { area: "settings", access: "owner", whileRestarting: "refuse" },

  // Devices, people and this connection
  "devices.createPairing": { area: "connection", access: "self", whileRestarting: "allow" },
  "devices.rename": { area: "core", access: "self", ids: { id: "device" }, whileRestarting: "refuse" },
  "devices.revoke": { area: "core", access: "self", ids: { id: "device" }, whileRestarting: "refuse" },
  /** The computers a person's agents may work on (src/machines). */
  "machines.list": { area: "machines", access: "self", whileRestarting: "allow" },
  "members.list": { area: "connection", access: "owner", whileRestarting: "allow" },
  "members.create": { area: "connection", access: "owner", whileRestarting: "allow" },
  "members.invite": { area: "connection", access: "owner", ids: { id: "handler" }, whileRestarting: "allow" },
  "members.rename": { area: "connection", access: "owner", ids: { id: "handler" }, whileRestarting: "allow" },
  "members.setEnabled": { area: "connection", access: "owner", ids: { id: "handler" }, whileRestarting: "allow" },
  "push.register": { area: "push", access: "self", whileRestarting: "refuse" },
  "push.test": { area: "push", access: "self", ids: { "deviceId?": "device" }, whileRestarting: "allow" },
  "client.setState": { area: "connection", access: "self", ids: { "conversationId?": "conversation" }, whileRestarting: "allow" },
  "server.update.get": { area: "connection", access: "owner", whileRestarting: "allow" },
  "server.update.check": { area: "connection", access: "owner", whileRestarting: "allow" },
  "server.update.start": { area: "connection", access: "owner", ids: { "requestId?": "handler" }, whileRestarting: "allow" },
  "server.update.getPending": { area: "connection", access: "owner", ids: { requestId: "handler" }, whileRestarting: "allow" },
  "server.update.getProxy": { area: "connection", access: "self", whileRestarting: "allow" },
} as const satisfies Table;

export type RequestMethod = keyof typeof METHODS;

/** The requests one area's handler answers. */
export type MethodsIn<A extends MethodArea> = { [M in RequestMethod]: (typeof METHODS)[M]["area"] extends A ? M : never }[RequestMethod];

export const methodSpec = (method: RequestMethod): MethodSpec => METHODS[method];

/** Whether a method only looks, so asking again does no harm: its verb says so (docs/api.md). */
export const readsOnly = (method: RequestMethod): boolean =>
  /\.(get|list|search|browse|preview|discover|parse|check|probe|diagnose|test|suggest)([A-Z][a-zA-Z]*)?$/.test(method);
