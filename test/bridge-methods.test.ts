import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { type ExtensionAPI, loadSkillsFromDir } from "@earendil-works/pi-coding-agent";
import gookoBridge from "../extensions/gooko-bridge.ts";
import { connectHost } from "../extensions/host.ts";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import { gookoHome } from "../src/home.ts";
import { mainOf, personGookoDir } from "../src/people.ts";
import { savePersonSettings } from "../src/settings.ts";
import {
  BRIDGE_METHODS,
  type BridgeAudience,
  bridgeMethod,
  bridgeTools,
  PARENT_ONLY_BRIDGE_TOOLS,
  READ_ONLY_BRIDGE_TOOLS,
} from "../src/shared/bridge-methods.ts";
import { Store } from "../src/store.ts";

const AUDIENCES: readonly BridgeAudience[] = ["main", "assistant", "session", "run"];
const everyBridgeTool = new Set(AUDIENCES.flatMap(bridgeTools));

/** The tools and event handlers the bridge registers in a conversation launched with `env`. */
function inspectBridge(env: Record<string, string>): {
  tools: Set<string>;
  handlers: Map<string, ((event: unknown, ctx: unknown) => unknown)[]>;
} {
  const tools = new Set<string>();
  const handlers = new Map<string, ((event: unknown, ctx: unknown) => unknown)[]>();
  const nothing = () => undefined;
  const pi = new Proxy(
    {
      registerTool: (tool: { name: string }) => tools.add(tool.name),
      on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
      },
      getAllTools: () => [],
      getActiveTools: () => [],
    } as Record<string, unknown>,
    {
      get: (target, key: string) => target[key] ?? nothing,
    },
  ) as unknown as ExtensionAPI;
  const keys = Object.keys(process.env).filter((key) => key.startsWith("GOOKO_"));
  const before = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, env);
  try {
    gookoBridge(pi);
  } finally {
    for (const key of Object.keys(env)) delete process.env[key];
    Object.assign(process.env, before);
  }
  return { tools, handlers };
}

/** The tools the bridge registers in a conversation launched with `env`. */
const registered = (env: Record<string, string>): Set<string> => inspectBridge(env).tools;

/** Reminders and Calendar turned on (they are off by default, and never a member's: test/mac-apps.test.ts). */
const MAC_APPS = { GOOKO_MAC_APPS: "reminders,calendar,shortcuts" };

/** Another computer the person's agents may use (none by default: test/machines.test.ts). */
const MACHINES = { GOOKO_MACHINES: JSON.stringify([{ id: "there", name: "Laptop" }]) };

const LAUNCH: Record<BridgeAudience, Record<string, string>> = {
  main: { ...MAC_APPS, ...MACHINES, GOOKO_KIND: "main", GOOKO_MEMBERS: JSON.stringify([{ name: "Bob", assistant: "Gooko" }]) },
  assistant: { ...MAC_APPS, ...MACHINES, GOOKO_KIND: "assistant" },
  session: { ...MAC_APPS, ...MACHINES, GOOKO_KIND: "session", GOOKO_PROJECT: "app" },
  run: { ...MAC_APPS, GOOKO_KIND: "run", GOOKO_ROUTINE_SECRETS: "1" },
};

test("the bridge registers exactly the tools the table gives each kind of conversation", () => {
  for (const audience of AUDIENCES) {
    const has = [...registered(LAUNCH[audience])].filter((name) => everyBridgeTool.has(name)).sort();
    assert.deepEqual(has, bridgeTools(audience).sort(), audience);
  }
  // What changes the shared setup is not offered to a member at all.
  const member = registered({ ...LAUNCH.main, GOOKO_MAC_APPS: "", GOOKO_MEMBER: "1" });
  for (const [method, spec] of Object.entries(BRIDGE_METHODS)) {
    if ("ownerOnly" in spec) assert.equal(member.has(method), false, method);
  }
});

test("only background runs stop prompt cache warming via cache_warming_decision", () => {
  const runHandlers = inspectBridge(LAUNCH.run).handlers.get("cache_warming_decision") ?? [];
  assert.equal(runHandlers.length, 1);
  assert.deepEqual(runHandlers[0]?.({ type: "cache_warming_decision", action: "warm" }, {}), { action: "stop" });
  for (const audience of ["main", "assistant", "session"] as const) {
    assert.equal(inspectBridge(LAUNCH[audience]).handlers.get("cache_warming_decision") ?? undefined, undefined, audience);
  }
});

test("subagents: a person's conversations have them, explore gets the read-only tools, none gets the parent-only ones", () => {
  for (const audience of AUDIENCES) assert.equal(registered(LAUNCH[audience]).has("subagent"), audience !== "run", audience);
  // What speaks to people or other conversations, starts lasting work, reshapes the assistant, writes a project's
  // memory, uses saved secrets, runs in the background or drives the browser or the computer stays the conversation's.
  assert.deepEqual([...PARENT_ONLY_BRIDGE_TOOLS].sort(), [
    "add_worktree",
    "ask_user",
    "browser_call",
    "browser_list_tools",
    "close_task",
    "computer_call",
    "computer_list_tools",
    "create_session",
    "delete_calendar_event",
    "delete_reminder",
    "delete_schedule",
    "delete_skill",
    "dismiss_suggestion",
    "follow_pr",
    "job_status",
    "list_available_secrets",
    "list_calendar_events",
    "list_mcp_servers",
    "list_reminders",
    "list_shortcuts",
    "machine_bash",
    "machine_copy",
    "machine_edit",
    "machine_read",
    "machine_write",
    "mark_time_sensitive",
    "note_project",
    "notify_owner",
    "report_routine_issue",
    "request_secret",
    "request_update",
    "run_schedule",
    "run_shortcut",
    "run_with_secrets",
    "save_assistant",
    "save_calendar_event",
    "save_mcp_server",
    "save_project",
    "save_reminder",
    "save_schedule",
    "save_skill",
    "save_user_context",
    "send_to_assistant",
    "send_to_member",
    "send_to_session",
    "set_assistant_avatar",
    "set_identity",
    "start_job",
    "stop_job",
    "stop_session",
    "suggest_task",
    "unfollow_pr",
    "update_project",
    "update_task",
  ]);
  for (const name of READ_ONLY_BRIDGE_TOOLS) assert.equal(PARENT_ONLY_BRIDGE_TOOLS.has(name), false, name);
  // A new bridge tool says which it is: one that reads goes to subagents, anything else stays the conversation's.
  for (const [method, spec] of Object.entries(BRIDGE_METHODS)) {
    if ("tool" in spec && spec.tool === false) continue;
    assert.ok("readOnly" in spec || "parentOnly" in spec, `${method} is neither readOnly nor parentOnly`);
  }
  assert.deepEqual([...READ_ONLY_BRIDGE_TOOLS].sort(), [
    "get_assistant_digest",
    "get_project",
    "get_session_digest",
    "list_schedules",
    "list_sessions",
    "list_tasks",
    "read_history",
    "recall_history",
    "routine_run",
    "routine_runs",
  ]);
});

test("the server refuses what the table does not give a conversation", async () => {
  const root = mkdtempSync(join(tmpdir(), "gooko-bridge-methods-"));
  try {
    const home = gookoHome({ GOOKO_HOME: root });
    const store = new Store(join(home.root, "app.sqlite"));
    const owner = store.accounts.owner();
    const rows = { main: mainOf(owner.id), assistant: `assistant_${owner.id}_biscuit`, session: "s1", run: "run-1" } as const;
    for (const audience of AUDIENCES) {
      store.upsertConversation({
        id: rows[audience],
        kind: audience,
        cwd: root,
        title: audience,
        userId: owner.id,
        ownerConversation: mainOf(owner.id),
        origin: "owner",
        status: "ready",
      });
    }
    // Whatever a handler needs beyond the gate is missing here, so a call that passes fails some other way.
    const anything: unknown = new Proxy(() => undefined, { get: (_target, key) => (key === "then" ? undefined : anything), apply: () => anything });
    const known: Record<string, unknown> = { home, store };
    const ctx = new Proxy(known, { get: (target, key: string) => (key in target ? target[key] : anything) }) as never;
    const refusal = /is only for |is not allowed in a /;
    for (const [method, spec] of Object.entries(BRIDGE_METHODS)) {
      for (const audience of AUDIENCES) {
        const allowed = (spec.for as readonly BridgeAudience[]).includes(audience);
        const outcome = await handleGookoDialog(ctx, store.conversation(rows[audience])!, method, {}).then(
          () => "answered",
          (error: Error) => (refusal.test(error.message) ? "refused" : "answered"),
        );
        assert.equal(outcome, allowed ? "answered" : "refused", `${method} from ${audience}`);
      }
    }
    await assert.rejects(() => handleGookoDialog(ctx, store.conversation(rows.main)!, "not_a_method", {}), /unknown method/);
    assert.equal(bridgeMethod("toString"), undefined);
    store.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a coding session reads the notes waiting for it with its person's next message", async () => {
  const root = mkdtempSync(join(tmpdir(), "gooko-session-notes-"));
  try {
    const home = gookoHome({ GOOKO_HOME: root });
    const store = new Store(join(home.root, "app.sqlite"));
    const owner = store.accounts.owner();
    store.upsertConversation({ id: "s1", kind: "session", cwd: root, title: "s1", userId: owner.id, ownerConversation: mainOf(owner.id), status: "ready" });
    // What note_project leaves for the project's other sessions under way.
    store.addNote("s1", "A project note was added (/Users/me/notes.md): - 2026-12-15 The API mock needs port 4010 free.", "Project note");
    const row = store.conversation("s1")!;
    connectHost({
      ask: async (method, payload) => (method === "notes" ? handleGookoDialog({ home, store } as never, row, method, payload) : null),
      log: () => undefined,
    });
    const ctx = {
      sessionManager: { getBranch: () => [], getEntries: () => [], getSessionFile: () => undefined },
      getContextUsage: () => undefined,
    };
    const turn = async (event: Record<string, unknown>) => {
      const messages: { customType: string; content: string; details?: { noteIds?: number[] } }[] = [];
      for (const handler of inspectBridge(LAUNCH.session).handlers.get("before_agent_start") ?? []) {
        const result = (await handler({ systemPromptOptions: { skills: [], contextFiles: [] }, ...event }, ctx)) as
          | { message?: (typeof messages)[number] }
          | undefined;
        if (result?.message) messages.push(result.message);
      }
      return messages.filter((message) => message.customType === "gooko-notes");
    };
    // Not on a turn Gooko starts; on the person's next message.
    assert.deepEqual(await turn({ messageType: "custom", message: { customType: "gooko-job" } }), []);
    const [handed, ...more] = await turn({ messageType: "user", prompt: "Carry on" });
    assert.equal(more.length, 0);
    assert.match(handed!.content, /The API mock needs port 4010 free\./);
    assert.equal(handed!.details?.noteIds?.length, 1);
    // Claimed for that message: the next one does not carry it again.
    assert.deepEqual(await turn({ messageType: "user", prompt: "And then" }), []);
    store.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a skill turned off while a conversation runs is gone from its next turn, in every kind of conversation", async () => {
  const root = mkdtempSync(join(tmpdir(), "gooko-skill-switch-"));
  try {
    const home = gookoHome({ GOOKO_HOME: root });
    const store = new Store(join(home.root, "app.sqlite"));
    const owner = store.accounts.owner();
    const ownSkills = join(personGookoDir(home, owner.id), "skills");
    for (const name of ["release-notes", "brief"]) {
      mkdirSync(join(ownSkills, name), { recursive: true });
      writeFileSync(join(ownSkills, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name}\n---\nDo it.\n`);
    }
    const rows = { main: mainOf(owner.id), assistant: `assistant_${owner.id}_biscuit`, session: "s1", run: "run-1" } as const;
    for (const audience of AUDIENCES) {
      store.upsertConversation({
        id: rows[audience],
        kind: audience,
        cwd: root,
        title: audience,
        userId: owner.id,
        ownerConversation: mainOf(owner.id),
        origin: "owner",
        status: "ready",
      });
    }
    // The launch environment stays for the life of the Pi child.
    process.env.GOOKO_ASSISTANT_SKILLS_DIR = ownSkills;
    for (const audience of AUDIENCES) {
      const row = store.conversation(rows[audience])!;
      const server = { home, store, assistants: () => [], activeRuns: new Map() } as never;
      connectHost({
        ask: async (method, payload) => (method === "context" ? handleGookoDialog(server, row, method, payload) : null),
        log: () => undefined,
      });
      const ctx = {
        cwd: root,
        sessionManager: { getBranch: () => [], getEntries: () => [], getSessionFile: () => undefined },
        getContextUsage: () => undefined,
      };
      // One Pi child, started once with the person's skills folder (`--skill`) as Gooko launches it; each turn starts
      // from what Pi loaded then.
      const handlers = inspectBridge({ ...LAUNCH[audience], GOOKO_ASSISTANT_SKILLS_DIR: ownSkills }).handlers.get("before_agent_start") ?? [];
      const loadedAtStart = loadSkillsFromDir({ dir: ownSkills, source: "path" }).skills;
      const turn = async () => {
        const options = { skills: [...loadedAtStart], contextFiles: [], sections: {}, selectedTools: [] };
        for (const handler of handlers) await handler({ systemPromptOptions: options, messageType: "user", prompt: "Go on" }, ctx);
        return options.skills.map((skill: { name: string }) => skill.name).sort();
      };
      savePersonSettings(home, owner.id, { disabledSkills: [] });
      assert.deepEqual(await turn(), ["brief", "release-notes"], audience);
      savePersonSettings(home, owner.id, { disabledSkills: ["assistant:release-notes"] });
      assert.deepEqual(await turn(), ["brief"], audience);
      savePersonSettings(home, owner.id, { disabledSkills: [] });
      assert.deepEqual(await turn(), ["brief", "release-notes"], audience);
    }
    store.close();
  } finally {
    delete process.env.GOOKO_ASSISTANT_SKILLS_DIR;
    rmSync(root, { recursive: true, force: true });
  }
});
