import assert from "node:assert/strict";
import { test } from "node:test";
import { isShownInTurn, shownReceipts } from "../apps/desktop/src/receipts.ts";
import { latestReceipts, receiptOf, type ToolReceipt } from "../src/shared/receipts.ts";
import { tallyEntries } from "../src/shared/turn-tally.ts";

interface Call {
  readonly id: string;
  readonly name: string;
  readonly arguments: unknown;
}

/** One receipt for each call that kept something, as the server hangs them on the calls' results (src/entry-projection.ts). */
function receiptsOf(calls: readonly Call[], results: ReadonlyMap<string, { isError: boolean; text: string }>): ToolReceipt[] {
  return calls.flatMap((call) => {
    const result = results.get(call.id);
    const receipt = result && receiptOf(call.name, call.arguments, result);
    return receipt ? [receipt] : [];
  });
}

/** The receipts of one turn as the server sends them: each joined with those before it that changed the same thing. */
function joinedReceipts(receipts: readonly ToolReceipt[]): ToolReceipt[] {
  const results = receipts.map(
    (receipt, seq) => ({ seq, id: `r${seq}`, kind: "tool_result", callId: `c${seq}`, isError: false, output: "", receipt }) as const,
  );
  return tallyEntries(results).entries.flatMap((entry) => (entry.kind === "tool_result" && entry.receipt ? [entry.receipt] : []));
}

/** A turn's receipts as the desktop shows them: one for each thing changed, with project names. */
const shown = (calls: readonly Call[], results: ReadonlyMap<string, { isError: boolean; text: string }>, projectTitle: (id: string) => string) =>
  shownReceipts(latestReceipts(joinedReceipts(receiptsOf(calls, results))), projectTitle);

test("receipts project completed maintenance & memory writes and skips errors or unrelated writes", () => {
  const calls = [
    { id: "c1", name: "save_user_context", arguments: { content: "# Owner" } },
    { id: "c2", name: "save_project", arguments: { project: "demo" } },
    { id: "c3", name: "save_action", arguments: { project: "demo", name: "review" } },
    { id: "c4", name: "save_skill", arguments: { name: "weekly-digest", description: "Weekly rollup" } },
    { id: "c4b", name: "save_schedule", arguments: { name: "Daily PR check" } },
    { id: "c5", name: "write", arguments: { path: "/Users/me/.gooko/assistants/gooko/memory/preferences.md" } },
    { id: "c6", name: "edit", arguments: { path: "memory/preferences.md" } }, // duplicate -> collapsed
    { id: "c7", name: "write", arguments: { path: "src/index.ts" } }, // non-memory -> ignored
    { id: "c8", name: "save_project", arguments: { project: "failed" } }, // errored -> ignored
    { id: "c9", name: "save_project", arguments: { project: "noop" } }, // no changes -> ignored
  ];
  const results = new Map([
    ["c1", { isError: false, text: JSON.stringify({ chars: 42 }) }],
    ["c2", { isError: false, text: JSON.stringify({ changed: ["env"], summary: "env: +FOO" }) }],
    ["c3", { isError: false, text: JSON.stringify({ action: { name: "review" } }) }],
    ["c4", { isError: false, text: JSON.stringify({ name: "weekly-digest", existed: false }) }],
    ["c4b", { isError: false, text: JSON.stringify({ schedule: { id: "daily-pr-check", name: "Daily PR check" } }) }],
    ["c5", { isError: false, text: "ok" }],
    ["c6", { isError: false, text: "ok" }],
    ["c7", { isError: false, text: "ok" }],
    ["c8", { isError: true, text: "permission denied" }],
    ["c9", { isError: false, text: JSON.stringify({ changed: [], summary: "no changes" }) }],
  ]);

  const receipts = shown(calls, results, (id) => (id === "demo" ? "Demo App" : id));

  // On the wire a project is its id (a client looks its name up), and each call has a receipt of its own.
  const wire = receiptsOf(calls, results);
  assert.deepEqual(
    wire.map((receipt) => receipt.key),
    [
      "profile:USER.md",
      "project:demo",
      "action:demo:review",
      "skill:weekly-digest",
      "schedule:daily-pr-check",
      "memory:memory/preferences.md",
      "memory:memory/preferences.md",
    ],
  );
  assert.deepEqual(wire[1], { key: "project:demo", kind: "project", target: "demo", project: "demo", detail: "env: +FOO" });
  assert.deepEqual(wire[2], { key: "action:demo:review", kind: "action", target: "/review", project: "demo" });

  assert.deepEqual(receipts, [
    {
      key: "profile:USER.md",
      kind: "profile",
      target: "USER.md",
      detail: "42 chars",
      section: "personalization",
      preview: { mode: "write", content: "# Owner" },
    },
    { key: "project:demo", kind: "project", target: "Demo App", detail: "env: +FOO", section: "project:demo" },
    { key: "action:demo:review", kind: "action", target: "/review", detail: "Demo App", section: "project:demo" },
    { key: "skill:weekly-digest", kind: "skill", target: "weekly-digest", detail: "Weekly rollup", section: "skills" },
    { key: "schedule:daily-pr-check", kind: "schedule", target: "Daily PR check", section: "routines" },
    { key: "memory:memory/preferences.md", kind: "memory", target: "memory/preferences.md" },
  ]);
});

test("receipts capture written memory content and strips unchanged anchor lines from edits", () => {
  const calls = [
    {
      id: "m1",
      name: "edit",
      arguments: {
        path: "memory/mac-mini-setup.md",
        edits: [
          {
            oldText: "## Power\n- Display sleep: 10m",
            newText: "## Power\n- Display sleep: 10m\n- Screen lock: disabled",
          },
        ],
      },
    },
    {
      id: "m2",
      name: "edit",
      arguments: {
        path: "memory/mac-mini-setup.md",
        oldText: "- Auto sleep: on",
        newText: "- Auto sleep: off",
      },
    },
    {
      id: "m3",
      name: "write",
      arguments: {
        path: "/Users/me/.gooko/assistants/gooko/memory/notes.md",
        content: "# Notes\n- Keep things simple",
      },
    },
  ];
  const results = new Map([
    ["m1", { isError: false, text: "ok" }],
    ["m2", { isError: false, text: "ok" }],
    ["m3", { isError: false, text: "ok" }],
  ]);

  const receipts = shown(calls, results, (id) => id);

  assert.deepEqual(receipts, [
    {
      key: "memory:memory/mac-mini-setup.md",
      kind: "memory",
      target: "memory/mac-mini-setup.md",
      preview: {
        mode: "edit",
        changes: [{ added: "- Screen lock: disabled" }, { removed: "- Auto sleep: on", added: "- Auto sleep: off" }],
      },
    },
    {
      key: "memory:memory/notes.md",
      kind: "memory",
      target: "memory/notes.md",
      preview: {
        mode: "write",
        content: "# Notes\n- Keep things simple",
      },
    },
  ]);
});

test("a receipt's preview is never cut in the middle of an emoji: half of one is not JSON an iOS app can read", () => {
  const ok = { isError: false, text: "ok" };
  // A whole write is cut at 1600 characters and each side of an edit at 800: the emoji is moved across both.
  for (let pad = 1590; pad <= 1602; pad += 1) {
    const receipt = receiptOf("write", { path: "/Users/me/.gooko/memory/notes.md", content: `${"n".repeat(pad)}😀😀😀 and more` }, ok);
    assert.ok(receipt?.preview?.content?.isWellFormed(), `a write with ${pad} characters before the emoji`);
  }
  for (let pad = 790; pad <= 802; pad += 1) {
    const text = `${"e".repeat(pad)}😀😀😀 and more`;
    const receipt = receiptOf("edit", { path: "memory/notes.md", oldText: `old ${text}`, newText: `new ${text}` }, ok);
    const change = receipt?.preview?.changes?.[0];
    assert.ok(change?.added?.isWellFormed() && change.removed?.isWellFormed(), `an edit with ${pad} characters before the emoji`);
  }
  // The case that broke: the cut at 1600 fell between the two halves.
  const cutAt = receiptOf("write", { path: "memory/notes.md", content: `${"n".repeat(1598)}😀😀 and more` }, ok);
  assert.equal(cutAt?.preview?.content, `${"n".repeat(1598)}…`);
});

test("a receipt's names and detail are a line each, however long the call's arguments made them", () => {
  const long = "n".repeat(300_000);
  const skill = receiptOf("save_skill", { name: `skill-${long}`, description: `What it is for. ${long}` }, { text: "{}" });
  assert.ok(skill);
  assert.ok(skill.target.length <= 200 && skill.target.endsWith("…"));
  assert.ok((skill.detail?.length ?? 0) <= 400 && skill.detail?.startsWith("What it is for."));
  const action = receiptOf("save_action", { project: `p-${long}`, name: `deploy-${long}` }, { text: "{}" });
  assert.ok(action && action.key.length <= 600 && action.target.length <= 200 && (action.project?.length ?? 0) <= 200);
  assert.ok(JSON.stringify([skill, action]).length < 4000);
  // One that fits is as it was.
  assert.deepEqual(receiptOf("save_skill", { name: "release-notes", description: "Writes the notes" }, { text: "{}" }), {
    key: "skill:release-notes",
    kind: "skill",
    target: "release-notes",
    detail: "Writes the notes",
  });
});

test("a turn's strip leaves out the memory notes the assistant keeps as it goes, and shows the rest", () => {
  const memory: ToolReceipt = { key: "memory:memory/notes.md", kind: "memory", target: "memory/notes.md" };
  const skill: ToolReceipt = { key: "skill:review", kind: "skill", target: "review" };
  const profile: ToolReceipt = { key: "profile", kind: "profile", target: "USER.md" };
  assert.deepEqual([memory, skill, profile].filter(isShownInTurn), [skill, profile]);
});
