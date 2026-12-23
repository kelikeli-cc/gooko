// What the server works out for an entry from the entries stored before it:
// how long a tool call took, how long a message's thinking took, what a maintenance call changed, and what the turn has
// come to at it (its time, its receipts joined, the calls a stop broke off, what its wake-ups say together). Every way an entry
// reaches a client must give the same: a whole page, a page that starts after the entry it depends on, one entry alone.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fitToolArgs } from "../src/conversation-fit.ts";
import { projectEntries } from "../src/entry-projection-batch.ts";
import { fitProjectedEntry } from "../src/entry-projection-fit.ts";
import type { ProjectedEntry } from "../src/protocol.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

const T = 1_765_000_000_000;
const at = (ms: number) => new Date(T + ms).toISOString();

type Block = { type: "thinking"; thinking: string } | { type: "text"; text: string } | { type: "toolCall"; id: string; name: string; arguments: unknown };
const user = (id: string, ms: number, text: string) => ({
  id,
  type: "message",
  timestamp: at(ms),
  message: { role: "user", content: [{ type: "text", text }] },
});
const assistant = (id: string, ms: number | undefined, content: Block[], stopReason = "toolUse") => ({
  id,
  type: "message",
  ...(ms !== undefined ? { timestamp: at(ms) } : {}),
  message: { role: "assistant", content, stopReason },
});
const result = (id: string, ms: number, callId: string, toolName: string, text = "ok", isError = false) => ({
  id,
  type: "message",
  timestamp: at(ms),
  message: { role: "toolResult", toolCallId: callId, toolName, isError, content: [{ type: "text", text }] },
});
const toolCall = (id: string, name: string, args: unknown): Block => ({ type: "toolCall", id, name, arguments: args });

const MEMORY_EDIT = { path: "/Users/me/.gooko/assistants/gooko/memory/preferences.md", oldText: "- Tabs", newText: "- Spaces" };

/** One turn: a thought and a command, then two maintenance calls, then a thought and the answer. */
const turn = [
  user("u1", 0, "Remember that I use spaces, and note it on the project."),
  // 84 characters of thought and 16 of arguments: 84% of the 4 s since the message before it.
  assistant("a1", 4000, [{ type: "thinking", thinking: "t".repeat(84) }, toolCall("c1", "bash", { command: "ls" })]),
  result("r1", 4300, "c1", "bash"),
  assistant("a2", 5300, [toolCall("c2", "edit", MEMORY_EDIT), toolCall("c3", "save_project", { project: "acme-app" })]),
  result("r2", 5500, "c2", "edit"),
  result("r3", 5600, "c3", "save_project", JSON.stringify({ changed: ["env"], summary: "env: +API_URL" })),
  assistant(
    "a3",
    9000,
    [
      { type: "thinking", thinking: "t".repeat(30) },
      { type: "text", text: "x".repeat(30) },
    ],
    "stop",
  ),
];

function setup(t: { after(fn: () => void): void }, name: string) {
  const dir = scratch(name);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = testStore(join(dir, "app.sqlite"));
  t.after(() => store.close());
  const home = testHome(dir);
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.upsertConversation({ id: "s-facts", kind: "session", cwd: dir, title: "Session", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const project = (id: string, rows = store.entries(id, 500)) => new Map(projectEntries(home, store, id, rows).map((entry) => [entry.id, entry]));
  return { store, home, project };
}

const assistantOf = (entry: ProjectedEntry | undefined) => {
  assert.equal(entry?.kind, "assistant");
  return entry as Extract<ProjectedEntry, { kind: "assistant" }>;
};
const resultOf = (entry: ProjectedEntry | undefined) => {
  assert.equal(entry?.kind, "tool_result");
  return entry as Extract<ProjectedEntry, { kind: "tool_result" }>;
};

const MEMORY_RECEIPT = {
  key: "memory:memory/preferences.md",
  kind: "memory",
  target: "memory/preferences.md",
  preview: { mode: "edit", changes: [{ removed: "- Tabs", added: "- Spaces" }] },
};
const PROJECT_RECEIPT = { key: "project:acme-app", kind: "project", target: "acme-app", project: "acme-app", detail: "env: +API_URL" };

test("a page gives each step its time and each maintenance call its receipt", (t) => {
  const { store, project } = setup(t, "facts-page");
  // The edit's time was measured; the other two results only have their stored times.
  store.appendEntries(TEST_MAIN, turn, undefined, new Map([["c2", 12]]));
  const page = project(TEST_MAIN);

  assert.equal(assistantOf(page.get("a1")).thinkingMs, 3360);
  assert.equal(assistantOf(page.get("a2")).thinkingMs, undefined, "a message without a thought has no thinking time");
  // 30 of 60 characters, of the 3.4 s since the last result.
  assert.equal(assistantOf(page.get("a3")).thinkingMs, 1700);

  assert.equal(resultOf(page.get("r1")).durationMs, 300, "not measured: from the calling message to the result");
  assert.equal(resultOf(page.get("r2")).durationMs, 12, "measured");
  assert.equal(resultOf(page.get("r3")).durationMs, 300);

  assert.equal(resultOf(page.get("r1")).receipt, undefined, "a command keeps nothing");
  assert.deepEqual(resultOf(page.get("r2")).receipt, MEMORY_RECEIPT);
  assert.deepEqual(resultOf(page.get("r3")).receipt, PROJECT_RECEIPT);
});

test("a page that starts after the calling message, and one entry alone, give the same", (t) => {
  const { store, project } = setup(t, "facts-edge");
  store.appendEntries(TEST_MAIN, turn, undefined, new Map([["c2", 12]]));
  const whole = project(TEST_MAIN);

  // The newest three entries: both results' calling message (a2) is before the page.
  const tail = project(TEST_MAIN, store.entries(TEST_MAIN, 3));
  assert.deepEqual([...tail.keys()], ["r2", "r3", "a3"]);
  for (const id of tail.keys()) assert.deepEqual(tail.get(id), whole.get(id), id);

  // One entry at a time: what a live `added` row and an `entry_updated` send.
  for (const row of store.entries(TEST_MAIN, 500)) {
    const alone = project(TEST_MAIN, [row]);
    assert.deepEqual(alone.get(row.entryId), whole.get(row.entryId), row.entryId);
  }

  // A time measured after the result was stored replaces the one worked out from the stored times.
  assert.equal(store.setToolDuration(TEST_MAIN, "r1", 41), true);
  const updated = store.entryById(TEST_MAIN, "r1")!;
  assert.equal(resultOf(project(TEST_MAIN, [updated]).get("r1")).durationMs, 41);
});

test("receipts are for a person's own Gooko; the times are for every conversation", (t) => {
  const { store, project } = setup(t, "facts-session");
  store.appendEntries("s-facts", turn, undefined, new Map([["c2", 12]]));
  const page = project("s-facts");
  assert.equal(resultOf(page.get("r2")).receipt, undefined);
  assert.equal(resultOf(page.get("r3")).receipt, undefined);
  assert.equal(resultOf(page.get("r3")).durationMs, 300);
  assert.equal(assistantOf(page.get("a1")).thinkingMs, 3360);
});

test("the facts come from the whole arguments, not from the part of them the wire keeps", (t) => {
  const { store, project } = setup(t, "facts-whole-args");
  // The one changed line comes after 40 000 characters the two texts share: the arguments a client gets are cut long before it.
  const shared = `# Notes\n${"- line\n".repeat(6000)}`;
  const edit = { path: "memory/notes.md", oldText: `${shared}- Tabs`, newText: `${shared}- Spaces` };
  const write = { path: "memory/log.md", content: shared };
  assert.ok(!JSON.stringify(fitToolArgs(edit)).includes("- Spaces"), "the wire's arguments do not reach the change");
  store.appendEntries(TEST_MAIN, [
    user("u1", 0, "Write it down."),
    assistant("a1", 10_000, [{ type: "thinking", thinking: "t".repeat(1000) }, toolCall("c1", "edit", edit), toolCall("c2", "write", write)]),
    result("r1", 10_200, "c1", "edit"),
    result("r2", 10_400, "c2", "write"),
  ]);
  const page = project(TEST_MAIN);

  assert.deepEqual(resultOf(page.get("r1")).receipt, {
    key: "memory:memory/notes.md",
    kind: "memory",
    target: "memory/notes.md",
    preview: { mode: "edit", changes: [{ removed: "- Tabs", added: "- Spaces" }] },
  });

  const written = resultOf(page.get("r2")).receipt;
  assert.equal(written?.key, "memory:memory/log.md");
  assert.equal(written?.preview?.mode, "write");
  const shownChars = written?.preview?.content?.length ?? 0;
  assert.ok(shownChars > 1500 && shownChars <= 1600, "the preview is clipped, the receipt stays small");
  assert.ok(written?.preview?.content?.endsWith("…"));
  assert.ok(Buffer.byteLength(JSON.stringify(written)) < 4096);

  // Writing the two calls took nearly all of the message's 10 s: the thought is 1000 characters of what the message wrote.
  const all = 1000 + JSON.stringify(edit).length + JSON.stringify(write).length;
  const thinkingMs = assistantOf(page.get("a1")).thinkingMs;
  assert.equal(thinkingMs, Math.round((10_000 * 1000) / all));
  assert.ok(thinkingMs !== undefined && thinkingMs < 100);

  // The receipt survives the entry being cut to fit.
  assert.deepEqual(resultOf(fitProjectedEntry(page.get("r2")!)).receipt, written);
});

test("a call that failed or changed nothing leaves no receipt", (t) => {
  const { store, project } = setup(t, "facts-none");
  store.appendEntries(TEST_MAIN, [
    user("u1", 0, "Go."),
    assistant("a1", 1000, [
      toolCall("failed", "edit", MEMORY_EDIT),
      toolCall("refused", "save_skill", { name: "weekly-digest" }),
      toolCall("unchanged", "save_project", { project: "acme-app" }),
      toolCall("elsewhere", "write", { path: "src/index.ts", content: "export {};" }),
      toolCall("saved", "save_skill", { name: "weekly-digest", description: "Weekly rollup" }),
    ]),
    result("r1", 1100, "failed", "edit", "ENOENT", true),
    result("r2", 1200, "refused", "save_skill", JSON.stringify({ error: "name taken" })),
    result("r3", 1300, "unchanged", "save_project", JSON.stringify({ changed: [], summary: "no changes" })),
    result("r4", 1400, "elsewhere", "write"),
    result("r5", 1500, "saved", "save_skill", JSON.stringify({ name: "weekly-digest", existed: false })),
  ]);
  const page = project(TEST_MAIN);
  for (const id of ["r1", "r2", "r3", "r4"]) assert.equal(resultOf(page.get(id)).receipt, undefined, id);
  assert.deepEqual(resultOf(page.get("r5")).receipt, { key: "skill:weekly-digest", kind: "skill", target: "weekly-digest", detail: "Weekly rollup" });
});

test("news of a background command after a tool's own output changes neither its receipt nor that it failed", (t) => {
  const { store, project } = setup(t, "facts-news");
  const withNews = (entry: ReturnType<typeof result>) => {
    entry.message.content.push({ type: "text", text: "[From Gooko, not part of the result above] A background command you started ended." });
    return entry;
  };
  store.appendEntries(TEST_MAIN, [
    user("u1", 0, "Go."),
    assistant("a1", 1000, [
      toolCall("unchanged", "save_project", { project: "acme-app" }),
      toolCall("changed", "save_project", { project: "acme-app" }),
      toolCall("failed", "save_skill", { name: "weekly-digest" }),
    ]),
    withNews(result("r1", 1100, "unchanged", "save_project", JSON.stringify({ changed: [], summary: "no changes" }))),
    withNews(result("r2", 1200, "changed", "save_project", JSON.stringify({ changed: ["env"], summary: "env: +API_URL" }))),
    withNews(result("r3", 1300, "failed", "save_skill", JSON.stringify({ ok: false, error: "name taken" }))),
  ]);
  const page = project(TEST_MAIN);
  assert.equal(resultOf(page.get("r1")).receipt, undefined);
  assert.equal(resultOf(page.get("r2")).receipt?.detail, "env: +API_URL");
  assert.equal(resultOf(page.get("r3")).isError, true);
});

test("a thought has no time without the two times it is counted between", (t) => {
  const { store, project } = setup(t, "facts-untimed");
  const thought: Block[] = [{ type: "thinking", thinking: "Think." }];
  store.appendEntries(TEST_MAIN, [
    // Nothing stored before it.
    assistant("first", 1000, thought, "stop"),
    // No time of its own; the next message counts from the entry before this one.
    assistant("untimed", undefined, thought, "stop"),
    assistant("after-untimed", 3000, thought, "stop"),
    // Stored before the entry before it (a clock that went back).
    assistant("backwards", 2000, thought, "stop"),
    // Over a day after the entry before it: not thinking.
    assistant("next-day", 2000 + 86_400_001, thought, "stop"),
  ]);
  const page = project(TEST_MAIN);
  assert.equal(assistantOf(page.get("first")).thinkingMs, undefined);
  assert.equal(assistantOf(page.get("untimed")).thinkingMs, undefined);
  assert.equal(assistantOf(page.get("after-untimed")).thinkingMs, 2000);
  assert.equal(assistantOf(page.get("backwards")).thinkingMs, undefined);
  assert.equal(assistantOf(page.get("next-day")).thinkingMs, undefined);
  // The same when the page starts at the message after the untimed one.
  assert.equal(assistantOf(project(TEST_MAIN, store.entries(TEST_MAIN, 3)).get("after-untimed")).thinkingMs, 2000);
});

const wakeUp = (id: string, ms: number) => ({
  id,
  type: "custom_message",
  customType: "gooko-job",
  display: true,
  timestamp: at(ms),
  content: "A command ended.",
});
const compaction = (id: string, ms: number) => ({ id, type: "compaction", timestamp: at(ms), summary: "So far." });
const call =
  (id: string, ...callIds: string[]) =>
  (ms: number) =>
    assistant(
      id,
      ms,
      callIds.map((callId) => toolCall(callId, "bash", { command: "ls" })),
    );

/**
 * The page of these stored entries, after checking that every other way they reach a client says the same: each alone
 * as it is stored (a live turn), and each alone later, with nothing counted yet (`entry_updated`, a page's edge).
 */
function everyWay(t: { after(fn: () => void): void }, name: string, id: string, entries: readonly { readonly id: string }[]) {
  const later = setup(t, `${name}-later`);
  later.store.appendEntries(id, entries);
  for (const row of later.store.entries(id, 500).reverse()) {
    const fresh = setup(t, `${name}-${row.seq}`);
    fresh.store.appendEntries(id, entries);
    assert.deepEqual(fresh.project(id, [row]).get(row.entryId), later.project(id).get(row.entryId), `${row.entryId} alone`);
  }
  const live = setup(t, `${name}-live`);
  for (const entry of entries) {
    const added = live.store.appendEntries(id, [entry]);
    assert.deepEqual(live.project(id, added).get(entry.id), later.project(id).get(entry.id), `${entry.id} as it is stored`);
  }
  return later.project(id);
}

const turnMsOf = (page: ReadonlyMap<string, ProjectedEntry>, ...ids: string[]) =>
  ids.map((id) => {
    const entry = page.get(id);
    assert.ok(entry?.kind === "assistant" || entry?.kind === "tool_result", id);
    return entry.turnMs;
  });

test("each message and result says how long its turn has taken, from what the turn answers", (t) => {
  const page = everyWay(t, "tally-time", TEST_MAIN, [
    user("u1", 0, "Go."),
    call("a1", "c1")(4000),
    result("r1", 9000, "c1", "bash"),
    assistant("a2", 9500, [{ type: "text", text: "Done." }], "stop"),
    // Answered 16 minutes after it was sent: the turn counts from its first message.
    user("u2", 20_000, "And again."),
    call("a3", "c2")(20_000 + 16 * 60_000),
    result("r2", 23_000 + 16 * 60_000, "c2", "bash"),
    // Under a second says nothing.
    user("u3", 2_000_000, "Thanks."),
    assistant("a4", 2_000_900, [{ type: "text", text: "Sure." }], "stop"),
  ]);
  assert.deepEqual(turnMsOf(page, "a1", "r1", "a2"), [4000, 9000, 9500]);
  assert.deepEqual(turnMsOf(page, "a3", "r2"), [undefined, 3000]);
  assert.deepEqual(turnMsOf(page, "a4"), [undefined]);
});

test("a turn several wake-ups folded into counts from the first, not from the last", (t) => {
  const page = everyWay(t, "tally-wake", TEST_MAIN, [
    user("u1", 0, "Go."),
    call("a1", "c1")(1000),
    result("r1", 2000, "c1", "bash"),
    wakeUp("w1", 60_000),
    wakeUp("w2", 70_000),
    assistant("a2", 75_000, [{ type: "text", text: "Both ended." }], "stop"),
  ]);
  assert.deepEqual(turnMsOf(page, "r1", "a2"), [2000, 15_000]);
});

const linesOf = (page: ReadonlyMap<string, ProjectedEntry>, ...ids: string[]) =>
  ids.map((id) => {
    const entry = page.get(id);
    assert.ok(entry?.kind === "trigger", id);
    return entry.lines;
  });

test("the last wake-up of a turn says what all of them do; one alone, or the next turn's, does not", (t) => {
  const page = everyWay(t, "tally-lines", TEST_MAIN, [
    user("u1", 0, "Go."),
    wakeUp("w1", 1000),
    // Not shown in a long-lived conversation: the wake-ups around it are still one row.
    compaction("k1", 1500),
    wakeUp("w2", 2000),
    wakeUp("w3", 3000),
    assistant("a1", 4000, [{ type: "text", text: "All ended." }], "stop"),
    wakeUp("w4", 60_000),
  ]);
  assert.deepEqual(linesOf(page, "w1", "w2", "w3", "w4"), [undefined, [{ label: "jobs", count: 2 }], [{ label: "jobs", count: 3 }], undefined]);
});

test("a compaction shown between two wake-ups leaves the first on its own line, so the turn does not say it again", (t) => {
  const page = everyWay(t, "tally-lines-compaction", "s-facts", [
    user("u1", 0, "Go."),
    wakeUp("w1", 1000),
    compaction("k1", 2000),
    wakeUp("w2", 3000),
    wakeUp("w3", 4000),
    assistant("a1", 9000, [{ type: "text", text: "Both ended." }], "stop"),
  ]);
  assert.deepEqual(linesOf(page, "w1", "w2", "w3"), [undefined, undefined, [{ label: "jobs", count: 2 }]]);
  assert.deepEqual(turnMsOf(page, "a1"), [6000]);
});

test("a session compacted before its reply still counts from the message; compacted after work, what follows is a turn of its own", (t) => {
  const page = everyWay(t, "tally-compaction", "s-facts", [
    user("u1", 0, "Go."),
    compaction("k1", 8000),
    call("a1", "c1")(10_000),
    result("r1", 12_000, "c1", "bash"),
    compaction("k2", 20_000),
    call("a2", "c2")(30_000),
    result("r2", 32_000, "c2", "bash"),
    // Compacted between two wake-ups: the apps fold only the second into the turn after it.
    wakeUp("w1", 40_000),
    compaction("k3", 50_000),
    wakeUp("w2", 60_000),
    assistant("a3", 65_000, [{ type: "text", text: "Both ended." }], "stop"),
  ]);
  assert.deepEqual(turnMsOf(page, "a1", "r1", "a2", "r2", "a3"), [10_000, 12_000, undefined, 2000, 5000]);
});

test("the wait for an answer to a card is not the turn's time", (t) => {
  const { store, project } = setup(t, "tally-card");
  const questions = [{ question: "Deploy to staging now?", options: [{ label: "Deploy" }, { label: "Wait" }] }];
  const answered = result("r1", 63_000, "ask", "ask_user");
  Object.assign(answered.message, { details: { status: "answered", answers: [{ question: "Deploy to staging now?", answer: "Deploy" }] } });
  store.appendEntries(
    TEST_MAIN,
    [
      user("u1", 0, "Go."),
      assistant("a1", 3000, [toolCall("ask", "ask_user", { questions })]),
      answered,
      assistant("a2", 65_000, [{ type: "text", text: "Deployed." }], "stop"),
    ],
    undefined,
    new Map([["ask", 60_000]]),
  );
  const page = project(TEST_MAIN);
  assert.equal(resultOf(page.get("r1")).answers?.length, 1);
  assert.deepEqual(turnMsOf(page, "a1", "r1", "a2"), [3000, 3000, 5000]);
});

test("a receipt holds what its turn changed of the same thing before, and nothing of another turn", (t) => {
  const edit = (id: string, from: string, to: string) => toolCall(id, "edit", { path: "memory/preferences.md", oldText: from, newText: to });
  const page = everyWay(t, "tally-receipts", TEST_MAIN, [
    user("u1", 0, "Remember."),
    assistant("a1", 1000, [edit("c1", "- Tabs", "- Spaces")]),
    result("r1", 1100, "c1", "edit"),
    assistant("a2", 2000, [edit("c2", "- Vim", "- Helix")]),
    result("r2", 2100, "c2", "edit"),
    user("u2", 3000, "One more."),
    assistant("a3", 4000, [edit("c3", "- Bash", "- Zsh")]),
    result("r3", 4100, "c3", "edit"),
  ]);
  const changes = (id: string) => resultOf(page.get(id)).receipt?.preview?.changes?.map((change) => change.added);
  assert.deepEqual([changes("r1"), changes("r2"), changes("r3")], [["- Spaces"], ["- Spaces", "- Helix"], ["- Zsh"]]);
});

test("a stop names the calls it broke off: the last one, and one that failed without a word, not one that said why", (t) => {
  const page = everyWay(t, "tally-stop", TEST_MAIN, [
    user("u1", 0, "Go."),
    call("a0", "earlier")(500),
    result("r0", 600, "earlier", "bash", "", true),
    call("a1", "quiet", "loud", "last")(1000),
    result("r1", 1100, "quiet", "bash", "", true),
    result("r2", 1200, "loud", "bash", "exit 1", true),
    result("r3", 1300, "last", "bash", "Terminated", true),
    assistant("a2", 1400, [], "aborted"),
  ]);
  assert.deepEqual(assistantOf(page.get("a2")).stop, { kind: "aborted", brokenOff: ["quiet", "last"] });
});

test("a turn's time and its broken-off calls survive an entry too large to send", (t) => {
  const { store, project } = setup(t, "tally-large");
  store.appendEntries(TEST_MAIN, [user("u1", 0, "Go."), call("a1", "c1")(4000), result("r1", 9000, "c1", "bash")]);
  const page = project(TEST_MAIN);
  const big = "x".repeat(32 * 1024);
  const message = assistantOf(page.get("a1"));
  const large = fitProjectedEntry({ ...message, parts: Array.from({ length: 20 }, () => ({ type: "text" as const, text: big })) });
  assert.equal(assistantOf(large).tooLarge, true);
  assert.equal(assistantOf(large).turnMs, 4000);
  const nestedCalls = {
    complete: true,
    calls: Array.from({ length: 1200 }, (_, i) => ({ id: `${i}`, name: "bash", status: "error" as const, error: "e".repeat(512) })),
  };
  const largeResult = resultOf(fitProjectedEntry({ ...resultOf(page.get("r1")), nestedCalls }));
  assert.equal(largeResult.tooLarge, true);
  assert.equal(largeResult.turnMs, 9000);
});
