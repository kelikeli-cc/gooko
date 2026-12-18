import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch, TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

const fresh = () => {
  const store = testStore(join(scratch("store"), "app.sqlite"));
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "c", kind: "session", cwd: "/tmp", title: "c" });
  return store;
};
const user = (id: string, text: string, at = Date.now()) => ({
  id,
  type: "message",
  timestamp: new Date(at).toISOString(),
  message: { role: "user", content: [{ type: "text", text }] },
});

test("a command key is recorded once", () => {
  const store = fresh();
  assert.equal(store.recordCommand("k", "c", { type: "prompt", message: "hi" }), true);
  assert.equal(store.recordCommand("k", "c", { type: "prompt", message: "hi" }), false);
});

test("one stored message answers one command: the same text sent twice needs two", () => {
  const store = fresh();
  store.recordCommand("a", "c", { type: "prompt", message: "continue" });
  store.recordCommand("b", "c", { type: "prompt", message: "continue" });
  store.setCommandState("a", "sent", undefined, "queued");
  store.setCommandState("b", "sent", undefined, "queued");
  store.appendEntries("c", [user("e1", "continue")]);
  const lost = store.undeliveredCommands("c", new Set());
  assert.deepEqual(
    lost.map((l) => l.key),
    ["b"],
  );
});

test("recovery: handled commands are delivered, unmatched slash prompts are not reported", () => {
  const store = fresh();
  store.recordCommand("h", "c", { type: "prompt", message: "/gooko-wake" });
  store.setCommandState("h", "sent", undefined, "handled");
  store.recordCommand("s", "c", { type: "prompt", message: "/skill:x do it" });
  store.setCommandState("s", "sent", undefined, "started");
  assert.deepEqual(store.undeliveredCommands("c", new Set()), []);
  assert.equal(store.commandState("h")?.state, "delivered");
  assert.equal(store.commandState("s")?.state, "unconfirmed");
  // Not looked at again.
  assert.deepEqual(store.undeliveredCommands("c", new Set()), []);
});

test("Stop cancels the cleared messages newest first, exact text before containment", async () => {
  const store = fresh();
  store.recordCommand("old", "c", { type: "prompt", message: "ok" });
  await new Promise((resolve) => setTimeout(resolve, 5));
  store.recordCommand("new", "c", { type: "prompt", message: "ok" });
  store.setCommandState("old", "sent", undefined, "queued");
  store.setCommandState("new", "sent", undefined, "queued");
  store.cancelQueued("c", ["ok"], ["old", "new"]);
  assert.equal(store.commandState("new")?.state, "cancelled");
  assert.equal(store.commandState("old")?.state, "sent");
});

test("notes: claimed once, delivered when stored, re-offered after the claim expires", () => {
  const store = fresh();
  store.addNote("main", "a", "s1");
  const claimed = store.claimNotes("main");
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0]?.priority, "info");
  assert.equal(store.claimNotes("main").length, 0);
  assert.equal(store.claimNotes("main", 0).length, 1);
  store.markNotesDelivered(claimed.map((n) => n.id));
  assert.equal(store.claimNotes("main", 0).length, 0);
});

test("notes: pendingNoteSubjects filters actionOnly cleanly", () => {
  const store = fresh();
  store.addNote("main", "owner chat", "s-info", "info");
  store.addNote("main", "delegated done", "s-action", "action");
  assert.deepEqual(store.pendingNoteSubjects("main").sort(), ["s-action", "s-info"]);
  assert.deepEqual(store.pendingNoteSubjects("main", { actionOnly: true }), ["s-action"]);
  const claimed = store.claimNotes("main");
  const actionNote = claimed.find((n) => n.subject === "s-action");
  assert.equal(actionNote?.priority, "action");
  store.markNotesDelivered([actionNote!.id]);
  assert.deepEqual(store.pendingNoteSubjects("main", { actionOnly: true }), []);
  assert.deepEqual(store.pendingNoteSubjects("main"), ["s-info"]);
});

test("notes whose message is already projected are reconciled as delivered", () => {
  const store = fresh();
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "main", kind: "main", cwd: "/tmp", title: "Gooko" });
  store.addNote("main", "a", "s1");
  const [note] = store.claimNotes("main");
  store.appendEntries("main", [
    { id: "n1", type: "custom_message", customType: "gooko-notes", content: "x", display: true, details: { noteIds: [note!.id] } } as never,
  ]);
  store.reconcileNotes("main");
  assert.equal(store.claimNotes("main", 0).length, 0);
});

test("note recovery finds a receipt followed by a large batch of other entries", () => {
  const store = fresh();
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "main", kind: "main", cwd: "/tmp", title: "Gooko" });
  store.addNote("main", "already in the transcript");
  store.addNote("main", "not yet in the transcript");
  const notes = store.claimNotes("main");
  const delivered = notes.find((note) => note.text === "already in the transcript")!;
  const receipt = { id: "receipt", type: "custom_message", customType: "gooko-notes", details: { noteIds: [delivered.id] } };
  store.appendEntries("main", [receipt, ...Array.from({ length: 200 }, (_, i) => ({ id: `e${i}`, type: "model_change" }))]);

  store.reconcileNotes("main");
  store.releaseClaims("main");
  assert.deepEqual(
    store.claimNotes("main").map((note) => note.text),
    ["not yet in the transcript"],
  );
  store.close();
});

test("usage is counted by the day the entry was stored", () => {
  const store = fresh();
  const usage = (id: string, at: number) => ({
    id,
    type: "message",
    timestamp: new Date(at).toISOString(),
    message: { role: "assistant", content: [], usage: { totalTokens: 100, cost: { total: 0.5 } } },
  });
  store.appendEntries("c", [usage("u1", Date.now()), usage("u2", Date.now() - 3 * 86_400_000)]);
  // Appending the same entry again does not count twice.
  store.appendEntries("c", [usage("u1", Date.now())]);
  assert.equal(store.usageToday().tokens, 100);
  const recent = store.usageRecent(7);
  assert.equal(recent.length, 7);
  assert.equal(recent.at(-1)?.tokens, 100);
  assert.equal(recent.at(-4)?.tokens, 100);
  assert.equal(
    recent.reduce((sum, d) => sum + d.tokens, 0),
    200,
  );
});

test("usage counts side-channel usage, compaction, and branch_summary entries and usage-report groups them separately", () => {
  const dir = scratch("store-other-usage");
  mkdirSync(join(dir, "server"), { recursive: true });
  const store = testStore(join(dir, "server", "app.sqlite"));
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "c", kind: "session", cwd: "/tmp", title: "c" });
  const now = new Date().toISOString();
  const entries: { id: string; [key: string]: unknown }[] = [
    {
      id: "a1",
      type: "message",
      timestamp: now,
      message: {
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: "ok" }],
        usage: { input: 1_000, output: 100, cacheRead: 9_000, cacheWrite: 0, totalTokens: 10_100, cost: { total: 0.02 } },
      },
    },
    {
      id: "w1",
      type: "usage",
      kind: "cache_warm",
      timestamp: now,
      usage: { input: 0, output: 1, cacheRead: 10_000, cacheWrite: 0, totalTokens: 10_001, cost: { total: 0.005 } },
    },
    {
      id: "cmp1",
      type: "compaction",
      timestamp: now,
      summary: "checkpoint",
      fromHook: true,
      usage: { input: 20_000, output: 500, cacheRead: 0, cacheWrite: 0, totalTokens: 20_500, cost: { total: 0.1 } },
    },
    {
      id: "cmp-no-usage",
      type: "compaction",
      timestamp: now,
      summary: "legacy",
    },
    {
      id: "bs1",
      type: "branch_summary",
      timestamp: now,
      summary: "branch",
      usage: { input: 3_000, output: 200, cacheRead: 0, cacheWrite: 0, cost: { total: 0.015 } },
    },
    {
      id: "u-empty-kind",
      type: "usage",
      kind: "",
      timestamp: now,
      usage: { input: 50_000, output: 1_000, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
    },
  ];
  store.appendEntries("c", entries);
  // Re-appending does not double count.
  store.appendEntries("c", [entries[1]!]);

  const today = store.usageToday(TEST_USER);
  assert.equal(today.tokens, 10_100 + 10_001 + 20_500 + 3_200 + 51_000);
  assert.ok(Math.abs(today.cost - 0.14) < 1e-6);
  store.close();

  const raw = execFileSync(process.execPath, ["scripts/usage-report.mjs", "--home", dir, "--json"], { encoding: "utf8" });
  const report = JSON.parse(raw) as {
    kinds: Record<string, { requests: number; contextTokens: number; compactions: number }>;
    otherUsage: { kind: string; source: string; count: number; tokens: number; cost: number }[];
  };
  assert.equal(report.kinds.session?.requests, 1);
  assert.equal(report.kinds.session?.contextTokens, 10_000);
  assert.equal(report.kinds.session?.compactions, 2);
  assert.deepEqual(
    report.otherUsage.map(({ kind, source, count, tokens, cost }) => ({ kind, source, count, tokens, cost })),
    [
      { kind: "session", source: "compaction", count: 1, tokens: 20_500, cost: 0.1 },
      { kind: "session", source: "branch_summary", count: 1, tokens: 3_200, cost: 0.015 },
      { kind: "session", source: "cache_warm", count: 1, tokens: 10_001, cost: 0.005 },
      { kind: "session", source: "usage", count: 1, tokens: 51_000, cost: 0 },
    ],
  );
});

test("usage entries (e.g. cache warming) do not advance conversation lastActivityAt", () => {
  const store = fresh();
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "c", kind: "session", cwd: "/tmp", title: "c" });
  const msgAt = Date.parse("2026-12-12T10:00:00.000Z");
  const warmAt = Date.parse("2026-12-12T10:28:00.000Z");
  const msg1: { id: string; [key: string]: unknown } = {
    id: "m1",
    type: "message",
    timestamp: new Date(msgAt).toISOString(),
    message: { role: "assistant", content: [{ type: "text", text: "done" }] },
  };
  store.appendEntries("c", [msg1]);
  assert.equal(store.conversation("c")?.lastActivityAt, msgAt);
  const warm: { id: string; [key: string]: unknown } = {
    id: "w1",
    type: "usage",
    kind: "cache_warm",
    timestamp: new Date(warmAt).toISOString(),
    usage: { input: 0, output: 1, cacheRead: 50_000, cacheWrite: 0, totalTokens: 50_001, cost: { total: 0.01 } },
  };
  store.appendEntries("c", [warm]);
  assert.equal(store.conversation("c")?.lastActivityAt, msgAt);
  // A later real message still advances lastActivityAt.
  const nextAt = Date.parse("2026-12-12T10:35:00.000Z");
  const msg2: { id: string; [key: string]: unknown } = {
    id: "m2",
    type: "message",
    timestamp: new Date(nextAt).toISOString(),
    message: { role: "user", content: [{ type: "text", text: "next" }] },
  };
  store.appendEntries("c", [msg2]);
  assert.equal(store.conversation("c")?.lastActivityAt, nextAt);
});

test("a first message is shown as unsent only when nobody is sending it", () => {
  const store = fresh();
  store.upsertConversation({
    userId: TEST_USER,
    ownerConversation: TEST_MAIN,
    id: "s",
    kind: "session",
    cwd: "/tmp",
    title: "s",
    createKey: "key-1",
    firstMessage: "do it",
  });
  assert.equal(store.conversation("s")?.firstMessage, null);
  store.markFirstUnsent("s");
  assert.equal(store.conversation("s")?.firstMessage, "do it");
  assert.equal(store.conversationByCreateKey("key-1", TEST_USER)?.id, "s");
  // Another person's create with the same key is theirs, not this one again.
  assert.equal(store.conversationByCreateKey("key-1", "u-other"), undefined);
  store.clearFirstMessage("s");
  assert.equal(store.conversation("s")?.firstMessage, null);
});

test("pairing: one-time codes, hashed tokens, revocation", () => {
  const store = fresh();
  const code = store.createPairingCode(TEST_USER);
  const first = store.redeemPairingCode(code, "mac");
  assert.equal(first.ok, true);
  assert.deepEqual(store.redeemPairingCode(code, "mac"), { ok: false, reason: "used" });
  if (!first.ok) return;
  assert.equal(store.deviceByToken(first.token)?.id, first.device.id);
  assert.equal(store.deviceByToken("nope"), undefined);
  assert.equal(store.isDeviceActive(first.device.id), true);
  store.revokeDevice(first.device.id);
  assert.equal(store.isDeviceActive(first.device.id), false);
});

test("denormalized conversation summary and atomic archiveConversation work cleanly", () => {
  const store = fresh();
  const ts = Date.now() + 5_000;
  store.appendEntries("c", [user("u1", "hello world", ts)]);
  const active = store.listActiveConversations();
  const row = active.find((r) => r.id === "c");
  assert.ok(row);
  assert.equal(row.lastPreview, "hello world");
  assert.equal(row.lastActivityAt, ts);
  assert.equal(store.archiveConversation("c"), true);
  assert.equal(store.archiveConversation("c"), false);
  assert.equal(
    store.listActiveConversations().some((r) => r.id === "c"),
    false,
  );
});

test("updateScheduleAfterRun omits nextRunAt/enabled without overwriting concurrent owner edits", () => {
  const store = fresh();
  store.upsertSchedule({
    userId: TEST_USER,
    id: "r1",
    name: "Daily",
    description: "",
    enabled: true,
    kind: "cron",
    cronExpr: "0 * * * *",
    timezone: "Asia/Shanghai",
    prompt: "check",
    delivery: "findings",
    timeoutMinutes: 10,
    nextRunAt: 1000,
  });
  // Simulate user disabling the schedule while a run is in flight.
  store.upsertSchedule({
    userId: TEST_USER,
    id: "r1",
    name: "Daily",
    description: "",
    enabled: false,
    kind: "cron",
    cronExpr: "0 * * * *",
    timezone: "Asia/Shanghai",
    prompt: "check",
    delivery: "findings",
    timeoutMinutes: 10,
    nextRunAt: null,
  });
  store.updateScheduleAfterRun("r1", { lastRunAt: 2000, lastStatus: "ok", lastSummary: "done" });
  const updated = store.getSchedule("r1");
  assert.equal(updated?.enabled, false);
  assert.equal(updated?.nextRunAt, null);
  assert.equal(updated?.lastStatus, "ok");
  assert.equal(updated?.lastSummary, "done");
});

test("attachment-only commands do not false-match empty strings in undeliveredCommands or cancelQueued", () => {
  const store = fresh();
  const att = { id: "a".repeat(64), name: "doc.pdf", mediaType: "application/pdf", size: 42 };
  store.recordCommand("att-1", "c", { type: "prompt", message: "", files: [att] });
  store.setCommandState("att-1", "sent", undefined, "queued");
  store.recordCommand("txt-1", "c", { type: "prompt", message: "hello" });
  store.setCommandState("txt-1", "sent", undefined, "queued");

  // Unrelated user message must not mark attachment-only command as delivered.
  store.appendEntries("c", [user("u1", "unrelated")]);
  assert.deepEqual(
    store.undeliveredCommands("c", new Set()).map((l) => l.key),
    ["att-1", "txt-1"],
  );

  // Cancel matching only "hello" must not cancel the attachment-only command.
  store.recordCommand("att-2", "c", { type: "prompt", message: "", files: [att] });
  store.setCommandState("att-2", "sent", undefined, "queued");
  store.recordCommand("txt-2", "c", { type: "prompt", message: "hello" });
  store.setCommandState("txt-2", "sent", undefined, "queued");
  store.cancelQueued("c", ["hello"], ["att-2", "txt-2"]);
  assert.equal(store.commandState("txt-2")?.state, "cancelled");
  assert.equal(store.commandState("att-2")?.state, "sent");
  // Attachment-only interrupted commands remain visible in snapshots via formatted attachment fallback.
  store.setCommandState("att-1", "interrupted");
  const interrupted = store.interruptedMessages("c");
  assert.equal(interrupted.length, 1);
  assert.match(interrupted[0]!, /doc\.pdf/);
});

test("setFollowUp toggles followUp on existing sessions", () => {
  const store = fresh();
  assert.equal(store.conversation("c")?.followUp, false);
  store.setFollowUp("c", true);
  assert.equal(store.conversation("c")?.followUp, true);
  store.setFollowUp("c", false);
  assert.equal(store.conversation("c")?.followUp, false);
});

test("hasPendingFollowUpSession only counts preparing or active first-message delivery (not failed or unsent)", () => {
  const store = fresh();
  store.upsertConversation({
    userId: TEST_USER,
    id: "s-active",
    kind: "session",
    cwd: "/tmp/s1",
    title: "s1",
    origin: "gooko",
    ownerConversation: "main",
    followUp: true,
    status: "ready",
    firstMessage: "run tests",
  });
  assert.equal(store.hasPendingFollowUpSession("main", "other"), true);
  // Once marked unsent (failed delivery or restart), it must not permanently block sibling wake-ups.
  store.markFirstUnsent("s-active");
  assert.equal(store.hasPendingFollowUpSession("main", "other"), false);
  // A failed setup session with first_message still present also must not block.
  store.upsertConversation({
    userId: TEST_USER,
    id: "s-failed",
    kind: "session",
    cwd: "/tmp/s2",
    title: "s2",
    origin: "gooko",
    ownerConversation: "main",
    followUp: true,
    status: "failed",
    firstMessage: "hello",
  });
  assert.equal(store.hasPendingFollowUpSession("main", "other"), false);
});

test("conversation preview turns a model's <br> into a space", () => {
  const store = testStore(join(scratch("store-preview"), "app.sqlite"));
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "c", kind: "main", cwd: "/tmp", title: "c" });
  store.appendEntries("c", [
    { id: "a1", type: "message", message: { role: "assistant", content: [{ type: "text", text: "<br>\n\n午安。有两件事<br/>还在等你" }] } } as { id: string },
  ]);
  assert.equal(store.conversation("c")?.lastPreview, "午安。有两件事 还在等你");
});

test("conversation preview strips markdown links and images before truncating", () => {
  const store = testStore(join(scratch("store-preview-md"), "app.sqlite"));
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "c", kind: "main", cwd: "/tmp", title: "c" });
  const longUrl = `https://github.com/example-org/example-repo/pull/12345?${"x=1&".repeat(45)}`;
  store.appendEntries("c", [
    {
      id: "a1",
      type: "message",
      message: {
        role: "assistant",
        content: [{ type: "text", text: `PR [#12345](${longUrl}) 已经处理到只差人工审批，![截图](https://example.com/a.png) 详情见 **CI**。` }],
      },
    } as { id: string },
  ]);
  assert.equal(store.conversation("c")?.lastPreview, "PR #12345 已经处理到只差人工审批，截图 详情见 CI。");
});

test("session PR summaries survive a restart, archived sessions excepted", async () => {
  const { loadPrSummaries, updatePrSummary } = await import("../src/gooko/helpers.ts");
  const file = join(scratch("pr-summaries"), "app.sqlite");
  const store = testStore(file);
  for (const id of ["s1", "s2"]) store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id, kind: "session", cwd: "/tmp", title: id });
  const cache = new Map();
  const pr = { number: 7, url: "https://github.com/o/r/pull/7", state: "OPEN", draft: false };
  assert.equal(updatePrSummary(store, cache, "s1", pr), true);
  assert.equal(updatePrSummary(store, cache, "s1", pr), false);
  updatePrSummary(store, cache, "s2", { ...pr, number: 8 });
  store.setStatus("s2", "archived");
  const restarted = new Map();
  loadPrSummaries(testStore(file), restarted);
  assert.deepEqual([...restarted.keys()], ["s1"]);
  assert.equal(updatePrSummary(store, cache, "s1", undefined), true);
  const again = new Map();
  loadPrSummaries(testStore(file), again);
  assert.equal(again.size, 0);
});
