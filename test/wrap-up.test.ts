// The line under a turn's last reply: what `wrap_up` accepts, how the
// server reads it back from the stored messages (the to-do, `Dock.next`), and that clients never see the call itself.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { projectLiveEvent, reduceLiveDraft } from "../src/conversation-fit.ts";
import { dockNextOf } from "../src/dock-next.ts";
import { projectEntry } from "../src/entry-projection.ts";
import { projectEntries } from "../src/entry-projection-batch.ts";
import { lastAssistantFromEntries } from "../src/gooko/helpers.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import type { ProjectedEntry } from "../src/protocol.ts";
import { messageTodo, parseWrapUp, replyWrapUp, wrapUpCheck } from "../src/shared/wrap-up.ts";
import type { EntryRow } from "../src/store.ts";
import { TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

const call = (args: unknown, id = "w1") => ({ type: "toolCall", id, name: "wrap_up", arguments: args });
const said = (text = "Done.") => ({ type: "text", text });
const assistant = (content: unknown[], stopReason = "toolUse") => ({ type: "message", message: { role: "assistant", content, stopReason } });
const result = (toolCallId = "w1", isError = false) => ({
  type: "message",
  message: { role: "toolResult", toolCallId, toolName: "wrap_up", isError, content: [] },
});
const rows = (...entries: unknown[]): EntryRow[] => entries.map((entry, i) => ({ seq: i + 1, entryId: `e${i + 1}`, entry }));
const OFFER = [said("Done. Go on?"), call({ todo: "看看 PR", replies: [{ label: "继续" }, { label: "先停" }] })];

describe("wrap_up arguments", () => {
  it("takes a to-do, one or two replies, or both, trimmed; at most 48 columns each, a wide character counting 2", () => {
    assert.deepEqual(parseWrapUp({ todo: "  看看   截图 " }), { ok: true, value: { todo: "看看 截图", replies: [] } });
    assert.deepEqual(parseWrapUp({ replies: [{ label: "继续 P1" }, { label: "先停" }] }), { ok: true, value: { replies: ["继续 P1", "先停"] } });
    assert.equal(parseWrapUp({ todo: "一".repeat(24) }).ok, true, "what the old 24-character limit took still stands");
    assert.equal(parseWrapUp({ todo: "😀".repeat(24) }).ok, true, "an emoji is two columns");
    assert.equal(parseWrapUp({ todo: "ｗ".repeat(24) }).ok, true, "a full-width letter is two columns");
    // Latin labels get the columns a CJK one takes: English and German no longer stop at 24 characters.
    assert.equal(parseWrapUp({ replies: [{ label: "Check the login screenshot" }] }).ok, true);
    assert.equal(parseWrapUp({ todo: "Anmeldebildschirm prüfen und Rückmeldung geben" }).ok, true);
    assert.equal(parseWrapUp({ todo: "x".repeat(48) }).ok, true);
    assert.equal(parseWrapUp({ todo: `${"一".repeat(20)}${"x".repeat(8)}` }).ok, true, "20 wide and 8 narrow: 48 columns");
    assert.equal(parseWrapUp({ todo: "e\u0301".repeat(48) }).ok, true, "a combining accent takes no column");
    assert.match((parseWrapUp({ todo: "一".repeat(25) }) as { error: string }).error, /50 columns wide; keep it to 48/);
    for (const bad of [
      {},
      { todo: "" },
      { todo: "一".repeat(25) },
      { todo: "x".repeat(49) },
      { todo: `${"一".repeat(20)}${"x".repeat(9)}` },
      { replies: [] },
      { replies: [{ label: "a" }, { label: "b" }, { label: "c" }] },
      { replies: [{ label: " " }] },
      { replies: [{ label: "Check the login screenshot, then tell me what it says" }] },
      { replies: [{ label: "Yes" }, { label: "Yes" }] },
      { replies: "Yes" },
    ]) {
      assert.equal(parseWrapUp(bad).ok, false, JSON.stringify(bad));
    }
  });

  it("stands as its message's one call with valid arguments; it closes that message's text when there is one", () => {
    // Called first, alone: the closing message comes after it, in a message of its own.
    assert.deepEqual(wrapUpCheck([call({ todo: "看看" })], "w1"), { ok: true, value: { todo: "看看", replies: [] }, closes: false });
    // The progress-update form (Claude Opus 5.5): a thinking block, no text: still not a reply the person read.
    const narrated = wrapUpCheck([{ type: "thinking", thinking: "我建议把正文从 16pt 提到 17pt…" }, call({ todo: "看看" })], "w1");
    assert.equal(narrated.ok && narrated.closes, false);
    // Stored before the change: the text came first and the call closed it.
    assert.equal(wrapUpCheck(OFFER, "w1").ok && (wrapUpCheck(OFFER, "w1") as { closes: boolean }).closes, true);
    assert.match(
      (wrapUpCheck([said(), call({ todo: "看看" }), { type: "toolCall", id: "b", name: "bash", arguments: {} }], "w1") as { error: string }).error,
      /alone/,
    );
    assert.equal(wrapUpCheck([call({ todo: "" })], "w1").ok, false);
    assert.equal(wrapUpCheck(OFFER, "nope").ok, false);
  });
});

// The turn as it ends now: `wrap_up` alone (here after a progress update that came back as thinking), its result, then
// the closing message in a message of its own, which carries the line.
const user = { type: "message", message: { role: "user", content: "go" } };
const narration = { type: "thinking", thinking: "Checked the sizes; suggesting 17pt." };
const CALL_FIRST = [narration, call({ todo: "看看 PR", replies: [{ label: "继续" }, { label: "先停" }] })];
const closing = assistant([said("建议把正文提到 17pt、行距加到 7。要我开 session 改吗？")], "stop");

describe("the reply written after its wrap_up", () => {
  it("carries the call of the message right before it, when only that call's result lies between", () => {
    const entries = [user, assistant(CALL_FIRST), result(), closing];
    assert.deepEqual(replyWrapUp(entries, 3), { callId: "w1", value: { todo: "看看 PR", replies: ["继续", "先停"] }, closes: false });
    assert.equal(replyWrapUp(entries, 1), undefined, "the call's own message is not the reply");
    // Not after more tool calls, a message of the person's, a failed result, or from a reply that calls a tool itself.
    const bash = assistant([{ type: "toolCall", id: "b", name: "bash", arguments: {} }]);
    assert.equal(replyWrapUp([assistant(CALL_FIRST), result(), bash, result("b"), closing], 4), undefined);
    assert.equal(replyWrapUp([assistant(CALL_FIRST), result(), user, closing], 3), undefined);
    assert.equal(replyWrapUp([assistant(CALL_FIRST), result("w1", true), closing], 2), undefined);
    assert.equal(replyWrapUp([assistant(CALL_FIRST), result(), bash], 2), undefined);
    assert.equal(replyWrapUp([assistant(CALL_FIRST, "aborted"), result(), closing], 2), undefined);
  });

  it("gives the reply its to-do (projection, task watch) and the dock its buttons", () => {
    const stored = rows(user, assistant(CALL_FIRST), result(), closing);
    assert.equal(lastAssistantFromEntries(stored)?.todo, "看看 PR");
    assert.deepEqual(dockNextOf(stored), { callId: "w1", replies: ["继续", "先停"] });
    // Not while the closing message is still to come, nor after something the person sent.
    assert.equal(dockNextOf(rows(user, assistant(CALL_FIRST), result())), undefined);
    assert.equal(dockNextOf(rows(user, assistant(CALL_FIRST), result(), closing, user)), undefined);

    const reply = projectEntry({ seq: 4, entryId: "c", entry: closing }, { longTerm: false, wrapUp: { todo: "看看 PR", replies: [] } });
    assert.equal(reply.kind === "assistant" && reply.todo, "看看 PR");
    // The call's own message shows no line and waits on nothing; its result is hidden.
    const callMessage = projectEntry({ seq: 2, entryId: "w", entry: assistant(CALL_FIRST) }, { longTerm: false });
    assert.equal(callMessage.kind === "assistant" && callMessage.todo, undefined);
    assert.equal(callMessage.kind === "assistant" && callMessage.expectingTools, undefined);
    assert.equal(projectEntry({ seq: 3, entryId: "r", entry: result() }, { longTerm: false }).kind, "hidden");
  });

  it("is found by the projection across a page's start, from the store", () => {
    const dir = mkdtempSync(join(tmpdir(), "gooko-wrap-up-"));
    const home = gookoHome({ GOOKO_HOME: dir });
    prepareHome(home);
    const store = testStore(join(dir, "app.sqlite"));
    try {
      store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
      store.appendEntries(
        TEST_MAIN,
        [user, assistant(CALL_FIRST), result(), closing].map((entry, i) => ({ id: `e${i + 1}`, ...entry }) as { id: string }),
      );
      const all = store.entries(TEST_MAIN, 10);
      const todoOf = (projected: readonly ProjectedEntry[]) => projected.flatMap((entry) => (entry.kind === "assistant" && entry.todo ? [entry.todo] : []));
      assert.deepEqual(todoOf(projectEntries(home, store, TEST_MAIN, all)), ["看看 PR"]);
      assert.deepEqual(todoOf(projectEntries(home, store, TEST_MAIN, all.slice(-1))), ["看看 PR"], "the reply alone, as when it is stored");
      assert.deepEqual(todoOf(projectEntries(home, store, TEST_MAIN, all.slice(-2))), ["看看 PR"]);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the to-do a reply ends on", () => {
  it("comes from the call, else an older reply's hidden line; the call wins; a refused call gives none", () => {
    assert.equal(messageTodo(OFFER), "看看 PR");
    assert.equal(messageTodo([said("Done.\n<!--gooko:todo 合并 PR-->")]), "合并 PR");
    assert.equal(messageTodo([said("Done.\n<!--gooko:todo 合并 PR-->"), call({ todo: "看看 PR" })]), "看看 PR");
    assert.equal(messageTodo([said("Done.\n<!--gooko:todo 合并 PR-->"), call({ replies: [{ label: "继续" }] })]), "合并 PR");
    assert.equal(messageTodo([call({ todo: "看看" })]), undefined);
    assert.equal(lastAssistantFromEntries(rows({ type: "message", message: { role: "user", content: "go" } }, assistant(OFFER), result()))?.todo, "看看 PR");
  });

  it("is projected on the reply, with no step for the call and no result row; the message ended its turn", () => {
    const reply = projectEntry({ seq: 2, entryId: "a", entry: assistant(OFFER) }, { longTerm: false });
    assert.equal(reply.kind, "assistant");
    if (reply.kind !== "assistant") return;
    assert.equal(reply.todo, "看看 PR");
    assert.deepEqual(reply.parts, [{ type: "text", text: "Done. Go on?" }]);
    assert.equal(reply.expectingTools, undefined);
    assert.equal(projectEntry({ seq: 3, entryId: "r", entry: result() }, { longTerm: false }).kind, "hidden");
    // A message that also called another tool still waits for that one.
    const mixed = projectEntry(
      { seq: 4, entryId: "m", entry: assistant([said(), call({ todo: "x" }), { type: "toolCall", id: "b", name: "bash", arguments: { command: "ls" } }]) },
      { longTerm: false },
    );
    assert.equal(mixed.kind === "assistant" && mixed.expectingTools, true);
    assert.equal(mixed.kind === "assistant" && mixed.todo, undefined);
  });

  it("is never streamed as a running tool", () => {
    const start = { type: "tool_execution_start", toolCallId: "w1", toolName: "wrap_up", args: { todo: "x" } } as JsonAgentSessionEvent;
    const end = { type: "tool_execution_end", toolCallId: "w1", toolName: "wrap_up", result: {}, isError: false } as JsonAgentSessionEvent;
    assert.equal(projectLiveEvent(start), undefined);
    assert.equal(projectLiveEvent(end), undefined);
    const draft = { parts: [] };
    assert.equal(reduceLiveDraft(draft, start), draft);
  });
});

describe("Dock.next", () => {
  it("offers the replies of the newest reply while only its call's result follows it", () => {
    const user = { type: "message", message: { role: "user", content: "go" } };
    assert.deepEqual(dockNextOf(rows(user, assistant(OFFER), result())), { callId: "w1", replies: ["继续", "先停"] });
    // Not stored yet, refused, broke off, or only a to-do.
    assert.equal(dockNextOf(rows(user, assistant(OFFER))), undefined);
    assert.equal(dockNextOf(rows(user, assistant(OFFER), result("w1", true))), undefined);
    assert.equal(dockNextOf(rows(user, assistant(OFFER, "aborted"), result())), undefined);
    assert.equal(dockNextOf(rows(user, assistant([said(), call({ todo: "看看" })]), result())), undefined);
  });

  it("stays past a compaction, a notice or a setting change after the reply (R4), not past a new message or trigger", () => {
    const base = [assistant(OFFER), result()];
    const followedBy = (...more: unknown[]) => dockNextOf(rows(...base, ...more))?.callId;
    assert.equal(followedBy({ type: "compaction", summary: "s" }), "w1");
    assert.equal(followedBy({ type: "custom_message", customType: "gooko-dream", display: true, content: "dreamt" }), "w1");
    assert.equal(followedBy({ type: "model_change" }), "w1");
    assert.equal(followedBy({ type: "message", message: { role: "user", content: "继续" } }), undefined);
    assert.equal(followedBy({ type: "custom_message", customType: "gooko-job", display: true, content: "done" }), undefined);
    assert.equal(followedBy(assistant([said("more")], "stop")), undefined);
  });
});
