// MCP tools loaded by tool_search do not pile up (extensions/mcp-loadout.ts), and a restarted conversation is not
// given the same client context again (extensions/client-context.ts).
import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { clientSignature, lastClientSignature } from "../extensions/client-context.ts";
import { justCompacted, keptAfterCompaction, registerMcpLoadout, TOOL_SEARCH_MAX, toolsCalledSinceCompaction } from "../extensions/mcp-loadout.ts";

const call = (...names: string[]) => ({ type: "message", message: { role: "assistant", content: names.map((name) => ({ type: "toolCall", name })) } });
const compaction = { type: "compaction" };

function fakePi(active: string[], exposure: Record<string, string>) {
  const handlers = new Map<string, ((event: unknown, ctx: unknown) => unknown)[]>();
  const pi = {
    on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
    getActiveTools: () => [...active],
    getAllTools: () => Object.entries(exposure).map(([name, exp]) => ({ name, exposure: exp })),
    setActiveTools: (names: string[]) => {
      active.splice(0, active.length, ...names);
    },
  };
  /** Runs the handlers for `name`; what the last one returned. */
  const emit = (name: string, event: unknown, ctx?: unknown) => {
    let result: unknown;
    for (const handler of handlers.get(name) ?? []) result = handler(event, ctx);
    return result;
  };
  return { pi: pi as unknown as ExtensionAPI, emit, active };
}

test("tool_search loads at most a few tools, also when no limit is given", () => {
  const { pi, emit } = fakePi([], {});
  registerMcpLoadout(pi);
  for (const [given, expected] of [
    [undefined, TOOL_SEARCH_MAX],
    [60, TOOL_SEARCH_MAX],
    [2, 2],
  ] as const) {
    const input: { query: string; limit?: number } = { query: "jira", ...(given === undefined ? {} : { limit: given }) };
    emit("tool_call", { toolName: "tool_search", input });
    assert.equal(input.limit, expected);
  }
  const other = { limit: 60 };
  emit("tool_call", { toolName: "mcp__acme__search", input: other });
  assert.equal(other.limit, 60);
});

test("a search cut down to the cap says so in its result, when the cap is what stopped it", () => {
  const { pi, emit } = fakePi([], {});
  registerMcpLoadout(pi);
  const search = (toolCallId: string, limit: number | undefined, loaded: number) => {
    emit("tool_call", { toolName: "tool_search", toolCallId, input: limit === undefined ? { query: "jira" } : { query: "jira", limit } });
    const names = Array.from({ length: loaded }, (_, i) => `mcp__acme__tool_${i}`);
    const text = `Loaded ${loaded} tools. They are available from your next call:\n${names.map((name) => `- ${name}: does a thing`).join("\n")}`;
    const result = emit("tool_result", {
      toolName: "tool_search",
      toolCallId,
      input: {},
      content: [{ type: "text", text }],
      details: { loaded: names },
      isError: false,
    }) as { content?: { text: string }[] } | undefined;
    return result?.content?.[0]?.text.split("\n")[0];
  };
  assert.equal(
    search("c1", undefined, TOOL_SEARCH_MAX),
    `Loaded ${TOOL_SEARCH_MAX} tools (at most ${TOOL_SEARCH_MAX} a search here: search again for others). They are available from your next call:`,
  );
  assert.match(search("c2", 20, TOOL_SEARCH_MAX) ?? "", /at most/);
  // Fewer found than the cap, or a limit the cap did not touch: the result is Pi's own.
  assert.equal(search("c3", undefined, 2), undefined);
  assert.equal(search("c4", TOOL_SEARCH_MAX, TOOL_SEARCH_MAX), undefined);
});

test("a tool a search loaded just before a compaction is kept, though not called yet", () => {
  const loaded = { type: "message", message: { role: "toolResult", toolName: "tool_search", content: [], details: { loaded: ["mcp__acme__create_issue"] } } };
  const entries = [call("mcp__acme__old"), compaction, call("tool_search"), loaded, compaction];
  assert.deepEqual([...toolsCalledSinceCompaction(entries)].sort(), ["mcp__acme__create_issue", "tool_search"]);
  const exposure = new Map([
    ["mcp__acme__create_issue", "deferred"],
    ["mcp__acme__old", "deferred"],
  ]);
  assert.deepEqual(keptAfterCompaction(["read", "mcp__acme__create_issue", "mcp__acme__old"], exposure, toolsCalledSinceCompaction(entries)), [
    "read",
    "mcp__acme__create_issue",
  ]);
});

test("the first turn after a compaction drops the loaded MCP tools not called since the compaction before", () => {
  const entries = [call("mcp__acme__old"), compaction, call("read", "mcp__acme__get_issue"), compaction];
  assert.deepEqual([...toolsCalledSinceCompaction(entries)].sort(), ["mcp__acme__get_issue", "read"]);
  assert.deepEqual([...toolsCalledSinceCompaction([call("mcp__acme__old")])], ["mcp__acme__old"]);

  const exposure = {
    read: "direct",
    mcp__acme__get_issue: "deferred",
    mcp__acme__old: "deferred",
    mcp__acme__script: "codemode",
    mcp__chat__read_thread: "direct",
  };
  const active = Object.keys(exposure);
  assert.deepEqual(keptAfterCompaction(active, new Map(Object.entries(exposure)), toolsCalledSinceCompaction(entries)), [
    "read",
    "mcp__acme__get_issue",
    "mcp__chat__read_thread",
  ]);

  const kept = ["read", "mcp__acme__get_issue", "mcp__chat__read_thread"];
  // Dropped as the compaction ends, so a retried run goes on without them.
  const live = fakePi([...active], exposure);
  registerMcpLoadout(live.pi);
  live.emit("session_compact", {}, { sessionManager: { getBranch: () => entries } });
  assert.deepEqual(live.active, kept);

  // A conversation started again after the compaction drops them on its first turn, and only then.
  assert.equal(justCompacted(entries), true);
  assert.equal(justCompacted([...entries, call("read")]), false);
  assert.equal(justCompacted([call("read")]), false);
  const restarted = fakePi([...active], exposure);
  registerMcpLoadout(restarted.pi);
  restarted.emit("before_agent_start", {}, { sessionManager: { getBranch: () => [...entries, call("read")] } });
  assert.equal(restarted.active.length, 5);
  restarted.emit("before_agent_start", {}, { sessionManager: { getBranch: () => entries } });
  assert.deepEqual(restarted.active, kept);
});

test("a restarted conversation reads back the client context it was last given, until the next compaction", () => {
  const info = {
    sender: { deviceId: "d1", deviceName: "Laptop", isLocal: false, platform: "macos" },
    host: { name: "host.local", platform: "darwin", lanAddresses: ["192.168.1.2"] },
  };
  const sig = clientSignature(info, new Date(2026, 0, 2, 9))!;
  assert.equal(clientSignature({}), undefined);
  assert.notEqual(clientSignature(info, new Date(2026, 0, 3, 9)), sig);
  const given = { type: "custom_message", customType: "gooko-client-context", details: { sig } };
  const language = { type: "custom_message", customType: "gooko-reply-language" };
  assert.equal(lastClientSignature([given, call("read"), language]), sig);
  assert.equal(lastClientSignature([given, compaction, language]), undefined);
  // Ones sent before the signature was kept are sent again once.
  assert.equal(lastClientSignature([{ type: "custom_message", customType: "gooko-client-context" }]), undefined);
});
