// What the desktop settings pages show when (apps/desktop/src/views/settings/settingsRules.ts and its neighbours): solo
// wording, the server update card, system status, the proxy's scope, phone pushes, "Disconnect", who may connect, the
// model groups, the integrations editor and list, link previews, a routine's daily notification limit, the memory
// switches and the reply language picker.
import assert from "node:assert/strict";
import { test } from "node:test";
import { linkPreviewsOn } from "../apps/desktop/src/linkPreviews.ts";
import { isDefaultScopes, mcpAdvancedOpen, mcpGroups, mcpState } from "../apps/desktop/src/views/mcp/presets.ts";
import { kvRecordOf, kvRowsOf } from "../apps/desktop/src/views/mcp/values.ts";
import { MAX_NOTIFY_LIMIT, notifyLimitParam } from "../apps/desktop/src/views/routines/notifyLimit.ts";
import { providerOpen, toggledProvider } from "../apps/desktop/src/views/settings/modelGroups.ts";
import {
  checkTone,
  hasOtherPeople,
  listenOnNetworkRow,
  memorySwitchRows,
  phonePushVisible,
  proxyScopeVisible,
  REPLY_LANGUAGES,
  replyLanguageChoices,
  serverSaves,
  serverUpdateCardVisible,
  serverVersionHeadline,
  settleCheckRow,
  sharedScopeOffered,
  splitChecks,
} from "../apps/desktop/src/views/settings/settingsRules.ts";
import { MCP_VALUE_KEPT } from "../src/protocol.ts";

test("solo: an owner alone on the host has no one to share with; a member always does", () => {
  assert.equal(hasOtherPeople("owner", undefined), false);
  assert.equal(hasOtherPeople("owner", [{ id: "alice" }]), false);
  assert.equal(hasOtherPeople("owner", [{ id: "alice" }, { id: "bob" }]), true);
  assert.equal(hasOtherPeople("member", undefined), true);
  assert.equal(hasOtherPeople(undefined, undefined), false);
  // "Shared" stays on offer for something already shared, so editing it keeps its place.
  assert.equal(sharedScopeOffered(false, "assistant"), false);
  assert.equal(sharedScopeOffered(false, "shared"), true);
  assert.equal(sharedScopeOffered(true, "assistant"), true);
});

test("the server update card: hidden for a server this app installed here and keeps in step", () => {
  const app = { commit: "0.2.0+120", mode: "app" as const, check: { behind: 0 } };
  assert.equal(serverUpdateCardVisible(app, true), false);
  // Another Mac's server, or one run from a checkout: always shown.
  assert.equal(serverUpdateCardVisible(app, false), true);
  assert.equal(serverUpdateCardVisible({ ...app, mode: "source" }, true), true);
  assert.equal(serverUpdateCardVisible({ commit: "abc" }, true), true);
  // Out of step, updating, unable to check, or a run that went wrong: shown.
  assert.equal(serverUpdateCardVisible({ ...app, check: { behind: 1 } }, true), true);
  assert.equal(serverUpdateCardVisible({ ...app, run: { status: "running" } }, true), true);
  assert.equal(serverUpdateCardVisible({ ...app, unavailable: "offline" }, true), true);
  assert.equal(serverUpdateCardVisible({ ...app, run: { status: "failed", from: "0.2.0+120" } }, true), true);
  assert.equal(serverUpdateCardVisible({ ...app, run: { status: "interrupted", from: "0.1.0+100" } }, true), true);
  // A failure on an older release, and a success, are past news.
  assert.equal(serverUpdateCardVisible({ ...app, run: { status: "failed", from: "0.1.0+100" } }, true), false);
  assert.equal(serverUpdateCardVisible({ ...app, run: { status: "succeeded", from: "0.1.0+100", to: "0.2.0+120" } }, true), false);
});

test("the server update card's headline never shows a bare commit hash", () => {
  assert.equal(serverVersionHeadline("0123456789abcdef0123456789abcdef01234567"), undefined);
  assert.equal(serverVersionHeadline("0123456"), undefined);
  assert.equal(serverVersionHeadline("0.2.0+120"), "0.2.0+120");
  assert.equal(serverVersionHeadline(undefined), undefined);
});

test("system status: warnings and failures always show, the rest waits behind details", () => {
  const checks = [
    { id: "node", level: "ok" as const },
    { id: "gh", level: "ok" as const, info: true as const },
    { id: "cua", level: "warn" as const },
    { id: "disk", level: "fail" as const },
  ];
  const { attention, details } = splitChecks(checks);
  assert.deepEqual(
    attention.map((c) => c.id),
    ["cua", "disk"],
  );
  assert.deepEqual(
    details.map((c) => c.id),
    ["node", "gh"],
  );
  assert.deepEqual(splitChecks(checks.slice(0, 2)).attention, []);
  // An optional tool marked as information still shows as a warning when the server says it is one.
  assert.equal(checkTone({ level: "warn", info: true }), "warn");
  assert.equal(checkTone({ level: "ok", info: true }), "info");
  assert.equal(checkTone({ level: "ok" }), "ok");
  assert.equal(checkTone({ level: "fail" }), "fail");
});

test("host rows: the proxy's scope is the owner's, with a proxy", () => {
  assert.equal(proxyScopeVisible(true, "http://host.local:8080"), true);
  assert.equal(proxyScopeVisible(true, undefined), false);
  assert.equal(proxyScopeVisible(false, "http://host.local:8080"), false);
});

test("allow other devices to connect: the owner's switch, fixed by GOOKO_BIND, absent on older servers", () => {
  assert.equal(listenOnNetworkRow(true, undefined), undefined);
  assert.equal(listenOnNetworkRow(true, { settings: {} }), undefined);
  assert.deepEqual(listenOnNetworkRow(true, { settings: { listenOnNetwork: false }, listenOnNetworkSource: "settings" }), {
    checked: false,
    disabled: false,
    fromEnv: false,
  });
  assert.deepEqual(listenOnNetworkRow(false, { settings: { listenOnNetwork: true }, listenOnNetworkSource: "settings" }), {
    checked: true,
    disabled: true,
    fromEnv: false,
  });
  assert.deepEqual(listenOnNetworkRow(true, { settings: { listenOnNetwork: true }, listenOnNetworkSource: "env" }), {
    checked: true,
    disabled: true,
    fromEnv: true,
  });
});

test("phone push options: only with a paired phone whose pushes are on", () => {
  const push = { enabled: true, alwaysPushToPhone: false, sessionAskUser: true };
  assert.equal(phonePushVisible({ push, devices: [{ platform: "macos" }] }), false);
  assert.equal(phonePushVisible({ push, devices: [{ platform: "macos" }, { platform: "ios" }] }), true);
  assert.equal(phonePushVisible({ push: { ...push, enabled: false }, devices: [{ platform: "ios" }] }), false);
  assert.equal(phonePushVisible({ devices: [{ platform: "ios" }] }), false);
});

test("models shown in pickers: every provider starts folded; a search opens them", () => {
  const none = new Set<string>();
  assert.equal(providerOpen(none, "anthropic", ""), false);
  assert.equal(providerOpen(none, "anthropic", "sonnet"), true);
  assert.equal(providerOpen(none, "anthropic", "  "), false);
  const opened = toggledProvider(none, "anthropic");
  assert.equal(providerOpen(opened, "anthropic", ""), true);
  assert.equal(providerOpen(toggledProvider(opened, "anthropic"), "anthropic", ""), false);
});

test("integrations: Advanced opens only off the defaults; alone, one list with no shared/personal headings", () => {
  const defaults = { main: true, session: true, run: false };
  assert.equal(isDefaultScopes(defaults), true);
  assert.equal(mcpAdvancedOpen("codemode", defaults), false);
  assert.equal(mcpAdvancedOpen("direct", defaults), true);
  assert.equal(mcpAdvancedOpen("codemode", { ...defaults, run: true }), true);

  const servers = [{ layer: "shared" as const }, { layer: "personal" as const }];
  assert.deepEqual(
    mcpGroups(servers, false).map((g) => g.key),
    ["all"],
  );
  assert.deepEqual(
    mcpGroups(servers, true).map((g) => g.key),
    ["personal", "shared"],
  );
  assert.deepEqual(
    mcpGroups([{ layer: "personal" as const }], true).map((g) => g.key),
    ["personal"],
  );
  assert.deepEqual(mcpGroups([], false), []);
});

test("an integration asks for a sign-in when it was never done, though it connects; one not reached yet has not failed", () => {
  assert.equal(mcpState({ enabled: true, signIn: "needed" }, { state: "connected" }), "sign-in");
  assert.equal(mcpState({ enabled: true, signIn: "in" }, { state: "needs-auth" }), "sign-in");
  assert.equal(mcpState({ enabled: true, signIn: "out" }, { state: "connected" }), "ready");
  assert.equal(mcpState({ enabled: true, signIn: "none" }, { state: "failed" }), "failed");
  assert.equal(mcpState({ enabled: true, signIn: "out" }, undefined, true), "connecting");
  assert.equal(mcpState({ enabled: false, signIn: "needed" }, { state: "failed" }), "off");
});

test("an integration's form: a saved value stays until another is typed, and is never the text of a field", () => {
  const secret = `!"\${GOOKO_HOME:-$HOME/.gooko}/server/bin/secret-get" --user u1 --name MCP_DOCS_AUTHORIZATION`;
  const rows = kvRowsOf({ Authorization: secret, "X-Key": MCP_VALUE_KEPT, "X-Region": "eu" });
  assert.deepEqual(
    rows.map((row) => row.value),
    ["", "", "eu"],
  );
  assert.deepEqual(kvRecordOf(rows), { Authorization: secret, "X-Key": MCP_VALUE_KEPT, "X-Region": "eu" });
  const replaced = rows.map((row) => (row.key === "X-Key" ? { ...row, replacing: true, value: "new" } : { ...row, replacing: true }));
  assert.deepEqual(kvRecordOf(replaced), { Authorization: secret, "X-Key": "new", "X-Region": "eu" });
  assert.equal(kvRecordOf([{ id: 1, key: "", value: "x" }]), undefined);
});

test("link previews are on unless turned off", () => {
  assert.equal(linkPreviewsOn(null), true);
  assert.equal(linkPreviewsOn("1"), true);
  assert.equal(linkPreviewsOn("0"), false);
});

test("a routine's daily notification limit: 1 to 20 is kept; empty or out of range clears it (0)", () => {
  assert.equal(MAX_NOTIFY_LIMIT, 20);
  assert.equal(notifyLimitParam(3), 3);
  assert.equal(notifyLimitParam(20), 20);
  assert.equal(notifyLimitParam(null), 0);
  assert.equal(notifyLimitParam(undefined), 0);
  assert.equal(notifyLimitParam(21), 0);
  assert.equal(notifyLimitParam(0), 0);
  assert.equal(notifyLimitParam(2.5), 0);
});

test("memory switches: the ones the server reports, on unless off, the owner's to change", () => {
  const settings = { memoryCapture: { enabled: true }, memoryRecall: { enabled: false }, memoryDream: { enabled: true } };
  assert.deepEqual(memorySwitchRows(true, settings), [
    { key: "memoryCapture", checked: true, disabled: false },
    { key: "memoryRecall", checked: false, disabled: false },
    { key: "memoryDream", checked: true, disabled: false },
  ]);
  // A member sees them as they are, and cannot switch them.
  assert.deepEqual(
    memorySwitchRows(false, settings).map((r) => [r.checked, r.disabled]),
    [
      [true, true],
      [false, true],
      [true, true],
    ],
  );
  // A server from before the switches reports none: no section.
  assert.deepEqual(memorySwitchRows(true, {}), []);
  assert.deepEqual(memorySwitchRows(true, undefined), []);
  assert.deepEqual(memorySwitchRows(true, { memoryDream: {} }), [{ key: "memoryDream", checked: true, disabled: false }]);
});

test("the settle check: shown only when the server reports it, off unless on, the owner's to change", () => {
  assert.deepEqual(settleCheckRow(true, { settleCheck: { enabled: true } }), { checked: true, disabled: false });
  assert.deepEqual(settleCheckRow(true, { settleCheck: { enabled: false } }), { checked: false, disabled: false });
  assert.deepEqual(settleCheckRow(true, { settleCheck: {} }), { checked: false, disabled: false });
  // A member sees it as it is, and cannot switch it.
  assert.deepEqual(settleCheckRow(false, { settleCheck: { enabled: true } }), { checked: true, disabled: true });
  // A server from before it reports nothing: no row.
  assert.equal(settleCheckRow(true, {}), undefined);
  assert.equal(settleCheckRow(true, undefined), undefined);
});

test("memory switches and reply language show only for a server that saves them, not one that only reports them", () => {
  // A server from before them: its snapshot has the memory switches (and no reply language), but it saves neither.
  const older = { settings: { memoryCapture: { enabled: true }, memoryRecall: { enabled: true }, memoryDream: { enabled: true } } };
  assert.equal(serverSaves(older, "memory"), false);
  assert.equal(serverSaves(older, "replyLanguage"), false);
  assert.equal(serverSaves(undefined, "memory"), false);
  const current = { ...older, saves: ["memory", "replyLanguage"] };
  assert.equal(serverSaves(current, "memory"), true);
  assert.equal(serverSaves(current, "replyLanguage"), true);
});

test("reply language: automatic first, the list by its own names, the stored one kept when the list lacks it", () => {
  const auto = "Automatic";
  const none = replyLanguageChoices(undefined, auto);
  assert.equal(none.value, "");
  assert.deepEqual(none.options[0], { value: "", label: auto });
  assert.deepEqual(
    none.options.slice(1).map((o) => o.label),
    ["English", "简体中文", "繁體中文", "日本語", "한국어", "Español", "Français", "Deutsch", "Português"],
  );
  // Stored by English name; the Chinese ones still read as Chinese where the server checks (src/assistant.ts).
  for (const l of REPLY_LANGUAGES.filter((l) => l.label.includes("中文"))) assert.match(l.value, /chinese|中文/i);
  assert.equal(REPLY_LANGUAGES.find((l) => l.label === "English")?.value, "English");
  // One the list has, whatever its case, is that entry; nothing is added.
  const zh = replyLanguageChoices("simplified chinese", auto);
  assert.equal(zh.value, "Simplified Chinese");
  assert.equal(zh.options.length, REPLY_LANGUAGES.length + 1);
  // One the assistant saved that the list does not have stays a choice, last.
  const own = replyLanguageChoices("Japanese (polite)", auto);
  assert.equal(own.value, "Japanese (polite)");
  assert.deepEqual(own.options.at(-1), { value: "Japanese (polite)", label: "Japanese (polite)" });
  assert.equal(replyLanguageChoices("  ", auto).value, "");
});
