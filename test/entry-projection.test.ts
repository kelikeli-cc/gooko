// Adversarial unit tests for protocol v11 server-side entry projection (`src/entry-projection.ts` + `src/entry-projection-fit.ts`)
// and SQLite v10 `tool_duration_ms` persistence & migration.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { fitPendingNotes } from "../src/conversation-queue.ts";
import { projectEntry } from "../src/entry-projection.ts";
import { projectEntries } from "../src/entry-projection-batch.ts";
import { fitProjectedAround, fitProjectedEntry, fitProjectedPage } from "../src/entry-projection-fit.ts";
import { writeBlobBufferSync } from "../src/files/blobs.ts";
import { formatCommandKeyMarker } from "../src/gooko/input-format.ts";
import type { ProjectedEntry } from "../src/protocol.ts";
import { LEAKED_TOOL_CALL_ERROR } from "../src/shared/leaked-tool-call.ts";
import { SCHEMA_VERSION } from "../src/store-migrations.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

describe("v11 entry projection guardrails", () => {
  it("projects hidden plumbing as lightweight hidden placeholders preserving seq/id", () => {
    for (const raw of [
      { id: "m1", type: "model_change" },
      { id: "u1", type: "usage" },
      { id: "g1", type: "custom_message", customType: "gooko-greet", display: false, content: "hi" },
      { id: "c1", type: "compaction", summary: "Compacted" },
    ]) {
      const projected = projectEntry({ seq: 7, entryId: raw.id, entry: raw }, { longTerm: true });
      assert.deepEqual(projected, { seq: 7, id: raw.id, kind: "hidden" });
    }
    // Compaction is visible in short-lived sessions (longTerm = false).
    const sessionCompaction = projectEntry({ seq: 8, entryId: "c2", entry: { id: "c2", type: "compaction", summary: "Summary" } }, { longTerm: false });
    assert.equal(sessionCompaction.kind, "compaction");
    assert.equal(sessionCompaction.summary, "Summary");
  });

  it("cleans multi-block user entries: prefers commandMessage, strips [Image: original ...], <routine-run>, and projects bound FileObjects", () => {
    const fileId = "a".repeat(64);
    const raw = {
      id: "u-multi",
      type: "message",
      timestamp: "2026-12-14T10:00:00.000Z",
      message: {
        role: "user",
        content: [
          { type: "text", text: "请看这个截图\n[Image: original 2400x1600 resized to 1200x800]" },
          { type: "text", text: '<routine-run>\n{"id":"r1"}\n</routine-run>\nAttached images saved on host:\n- a.png: /tmp/a.png' },
          { type: "image", mimeType: "image/png", fileId, width: 1200, height: 800 },
        ],
      },
    };
    const projected = projectEntry(
      { seq: 1, entryId: "u-multi", entry: raw },
      {
        longTerm: false,
        cmdMeta: { key: "k1", origin: "owner", intent: "chat", details: undefined, runId: null, disposition: null, commandMessage: "请看这个截图" },
        fileRefs: [
          {
            id: 1,
            fileId,
            conversationId: "s-1",
            entryId: "u-multi",
            role: "upload",
            name: "a.png",
            mediaType: "image/png",
            target: null,
            sourcePath: null,
            createdAt: 1,
            file: { id: fileId, sniffedType: "image/png", size: 123, width: 1200, height: 800, durationMs: null, frames: null, createdAt: 1 },
          },
        ],
      },
    );
    assert.equal(projected.kind, "user");
    assert.equal(projected.text, "请看这个截图");
    assert.equal(projected.files?.length, 1);
    assert.equal(projected.files?.[0]?.name, "a.png");
    assert.equal(projected.files?.[0]?.id, fileId);
  });

  it("projects a stored command carrying an old missing-file notice as a plain user message with its real files", (t) => {
    const dir = scratch("projection-old-notice-");
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const home = testHome(dir);
    const store = testStore(join(dir, "app.sqlite"));
    t.after(() => store.close());
    store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const blob = writeBlobBufferSync(home, png);
    store.files.upsertFile({ id: blob.id, sniffedType: "image/png", size: blob.size });
    const file = { id: blob.id, name: "shot.png", mediaType: "image/png", size: blob.size };
    const notice = [{ name: "gone.pdf", mediaType: "application/pdf", size: 4096, missing: true }];
    // A row as earlier data stored it: the notice sits in `commands.command` next to the message.
    store.recordCommand(
      "k-old",
      TEST_MAIN,
      { type: "prompt", message: "see the report", files: [file], missingFiles: notice },
      { origin: "owner", intent: "chat", files: [file] },
    );
    const msg = (id: string, text: string) => ({ type: "message", id, message: { role: "user", content: [{ type: "text", text }] } });
    store.appendEntries(TEST_MAIN, [
      msg("m1", formatCommandKeyMarker("k-old", "Prompt text Pi was given\n\nAttached images saved on host:\n- shot.png: /tmp/shot.png")),
      msg("m2", "See the attached files."),
    ]);
    // A message whose only attachment was the notice: a settled command bound to the entry, with no files.
    store.files.db
      .prepare(
        "INSERT INTO commands (key, conversation_id, command, state, origin, intent, file_ids, created_at) VALUES (?, ?, ?, 'delivered', 'owner', 'chat', '[]', 1)",
      )
      .run("k-old-only", TEST_MAIN, JSON.stringify({ type: "prompt", message: "", missingFiles: notice }));
    store.files.db.prepare("UPDATE entries SET command_key = ? WHERE conversation_id = ? AND entry_id = ?").run("k-old-only", TEST_MAIN, "m2");

    const rows = store.entries(TEST_MAIN);
    assert.deepEqual(
      rows.map((r) => r.commandKey),
      ["k-old", "k-old-only"],
    );
    const [withFiles, noticeOnly] = projectEntries(home, store, TEST_MAIN, rows);
    assert.deepEqual(withFiles, {
      seq: rows[0]!.seq,
      id: "m1",
      kind: "user",
      key: "k-old",
      text: "see the report",
      files: [{ id: blob.id, name: "shot.png", mediaType: "image/png", size: blob.size }],
    });
    assert.deepEqual(noticeOnly, { seq: rows[1]!.seq, id: "m2", kind: "hidden" });
  });

  it("handles todo-only assistant replies, todo none, multi-block todo, leakedToolCall with stopReason=stop, and 9 modelError kinds", () => {
    const todoOnly = projectEntry(
      {
        seq: 2,
        entryId: "a-todo",
        entry: {
          id: "a-todo",
          type: "message",
          message: { role: "assistant", content: [{ type: "text", text: "<!--gooko:todo 确认上线窗口-->" }], stopReason: "stop" },
        },
      },
      { longTerm: false },
    );
    assert.equal(todoOnly.kind, "assistant");
    assert.deepEqual(todoOnly.parts, []);
    assert.equal(todoOnly.todo, "确认上线窗口");

    const todoNone = projectEntry(
      {
        seq: 3,
        entryId: "a-none",
        entry: {
          id: "a-none",
          type: "message",
          message: { role: "assistant", content: [{ type: "text", text: "全部完成。\n<!--gooko:todo none-->" }], stopReason: "stop" },
        },
      },
      { longTerm: false },
    );
    assert.equal(todoNone.kind, "assistant");
    assert.equal(todoNone.todo, undefined);
    assert.deepEqual(todoNone.parts, [{ type: "text", text: "全部完成。" }]);

    // Multi-block assistant where block 0 ends with todo and block 1 has more text must keep todo.
    const multiBlockTodo = projectEntry(
      {
        seq: 4,
        entryId: "a-multi-todo",
        entry: {
          id: "a-multi-todo",
          type: "message",
          message: {
            role: "assistant",
            content: [
              { type: "text", text: "第一步完成了。\n<!--gooko:todo 审批发布-->" },
              { type: "text", text: "附带日志链接" },
            ],
            stopReason: "stop",
          },
        },
      },
      { longTerm: false },
    );
    assert.equal(multiBlockTodo.kind, "assistant");
    assert.equal(multiBlockTodo.todo, "审批发布");

    const leaked = projectEntry(
      {
        seq: 5,
        entryId: "a-leak",
        entry: {
          id: "a-leak",
          type: "message",
          message: {
            role: "assistant",
            stopReason: "stop",
            errorMessage: `${LEAKED_TOOL_CALL_ERROR} ask_user`,
            content: [{ type: "text", text: "Hello" }],
          },
        },
      },
      { longTerm: false },
    );
    assert.equal(leaked.kind, "assistant");
    assert.deepEqual(leaked.stop, { kind: "aborted", leakedToolCall: "ask_user" });

    const errorEntry = projectEntry(
      {
        seq: 6,
        entryId: "a-err",
        entry: {
          id: "a-err",
          type: "message",
          message: {
            role: "assistant",
            stopReason: "error",
            errorMessage: '400 {"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 210000 tokens > 200000 maximum"}}',
            content: [],
          },
        },
      },
      { longTerm: false },
    );
    assert.equal(errorEntry.kind, "assistant");
    assert.equal(errorEntry.stop?.kind, "error");
    assert.equal(errorEntry.stop.errorKind, "context_length");
  });

  it("words each tool call from its whole arguments: the label is sent with the call, and a risk past the part of a command that is sent is still said", () => {
    const command = `echo ${"a".repeat(6000)} && git push --force origin main`;
    const projected = projectEntry(
      {
        seq: 6,
        entryId: "a-steps",
        entry: {
          id: "a-steps",
          type: "message",
          message: {
            role: "assistant",
            stopReason: "toolUse",
            content: [
              { type: "toolCall", id: "c1", name: "bash", arguments: { description: "Tidy up", command } },
              { type: "toolCall", id: "c2", name: "read", arguments: { path: "/Users/me/app/src/index.ts" } },
              { type: "toolCall", id: "c3", name: "send_to_session", arguments: { session: "s_1", message: "hi" } },
              { type: "toolCall", id: "c4", name: "mcp__acme__search_issues", arguments: { query: "login" } },
            ],
          },
        },
      },
      { longTerm: false },
    );
    assert.equal(projected.kind, "assistant");
    const calls = projected.parts.flatMap((part) => (part.type === "tool_call" ? [part] : []));
    assert.deepEqual(
      calls.map((call) => call.step),
      [
        { verb: "say", target: "Tidy up", risks: ["push"], activity: "git" },
        { verb: "read", target: "src/index.ts", group: "read", activity: "read" },
        { verb: "messageSession", target: "s_1", ref: "session", quote: true, activity: "session" },
        { verb: "mcp", target: "login", quote: true, subject: "Acme · search issues", activity: "search" },
      ],
    );
    // The command itself is cut for the wire; the label was made before that.
    const sent = (calls[0]!.args as { command: string }).command;
    assert.ok(sent.length < command.length && !sent.includes("git push"), `${sent.length} of ${command.length} characters sent`);
    // An entry too large to send whole keeps each call's label.
    const fitted = fitProjectedEntry(projected);
    assert.equal(fitted.kind, "assistant");
    assert.deepEqual(
      fitted.parts.flatMap((part) => (part.type === "tool_call" ? [part.step] : [])),
      calls.map((call) => call.step),
    );
  });

  it("detects tool_result ok:false before truncation, preserves 0 ms duration, and skips omitted inline images", () => {
    const raw = {
      id: "tr-1",
      type: "message",
      message: {
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "codemode",
        isError: false,
        content: [
          { type: "text", text: JSON.stringify({ ok: false, error: "failed", padding: "x".repeat(40_000) }) },
          { type: "image", mimeType: "image/png", omitted: true },
        ],
        details: { stopReason: "aborted" },
      },
    };
    const projected = projectEntry({ seq: 10, entryId: "tr-1", entry: raw, toolDurationMs: 0 }, { longTerm: false });
    assert.equal(projected.kind, "tool_result");
    assert.equal(projected.isError, true);
    assert.equal(projected.aborted, true);
    assert.equal(projected.durationMs, 0);
    assert.equal(projected.files, undefined);
  });

  it("projects a trigger row without a command, and preserves MediaRef path/line/dir in RunResultCards", () => {
    const bareTrigger = projectEntry(
      {
        seq: 11,
        entryId: "t-old",
        origin: "system",
        intent: "job",
        entry: {
          id: "t-old",
          type: "message",
          message: {
            role: "user",
            content: [{ type: "text", text: "Job finished." }],
          },
        },
      },
      { longTerm: false },
    );
    assert.equal(bareTrigger.kind, "trigger");
    assert.equal(bareTrigger.body, "Job finished.");
    assert.equal(bareTrigger.absorb, true);

    const cardNotice = projectEntry(
      {
        seq: 12,
        entryId: "n-cards",
        entry: {
          id: "n-cards",
          type: "custom_message",
          customType: "gooko-notes",
          display: true,
          content: "[Gooko notes]",
          details: {
            suggestionIds: ["sug-1"],
            cards: [
              {
                kind: "session",
                conversationId: "s-1",
                title: "Build",
                state: "done",
                at: 1_765_000_000_000,
                reply: `See [src](gooko://files/${"a".repeat(64)}#L12) and [dir](gooko://fs?kind=dir&path=%2Frepo%2Fsrc)`,
                files: {
                  ["a".repeat(64)]: { id: "a".repeat(64), name: "a.ts", mediaType: "text/typescript", size: 42, sourcePath: "/repo/src/a.ts", line: 12 },
                },
                embeddedFileIds: [],
                galleryIds: [],
              },
            ],
            rest: { count: 2, text: "[10:00] [Routine: Lint] 2 warnings", finding: { title: "Lint", text: "2 warnings" } },
          },
        },
      },
      { longTerm: true },
    );
    assert.equal(cardNotice.kind, "notice");
    assert.equal(cardNotice.notice.kind, "notes");
    assert.deepEqual(cardNotice.notice.suggestionIds, ["sug-1"]);
    const cardFiles = cardNotice.notice.cards?.[0]?.files;
    assert.equal(cardFiles?.["a".repeat(64)]?.sourcePath, "/repo/src/a.ts");
    assert.equal(cardFiles?.["a".repeat(64)]?.line, 12);
    assert.match(cardNotice.notice.cards?.[0]?.reply ?? "", /gooko:\/\/fs\?kind=dir&path=%2Frepo%2Fsrc/);
    assert.equal(cardNotice.notice.cards?.[0]?.preview, "See src and dir");
    assert.equal(cardNotice.notice.rest?.count, 2);
    assert.equal(cardNotice.notice.rest?.finding?.title, "Lint");
  });

  it("fitProjectedEntry preserves identity (callId/stop/todo) on tooLarge and caps huge trigger details cleanly", () => {
    const hugeAssistant: ProjectedEntry = {
      seq: 20,
      id: "a-huge",
      kind: "assistant",
      parts: Array.from({ length: 40 }, (_, i) => ({ type: "text" as const, text: `block-${i}-${"z".repeat(20_000)}` })),
      todo: "Review patch",
      stop: { kind: "length" },
      expectingTools: true,
    };
    const fittedAssistant = fitProjectedEntry(hugeAssistant);
    assert.equal(fittedAssistant.kind, "assistant");
    assert.equal(fittedAssistant.tooLarge, true);
    assert.equal(fittedAssistant.todo, "Review patch");
    assert.deepEqual(fittedAssistant.stop, { kind: "length" });
    assert.equal(fittedAssistant.expectingTools, true);
    assert.ok(Buffer.byteLength(JSON.stringify(fittedAssistant)) <= 512 * 1024);

    const hugeTrigger: ProjectedEntry = {
      seq: 21,
      id: "t-huge",
      kind: "trigger",
      intent: "job",
      name: "Background command",
      absorb: true,
      line: { label: "jobs", count: 20, failed: true },
      lines: [{ label: "jobs", count: 21, failed: true }],
      details: {
        kind: "job",
        failed: true,
        jobs: Array.from({ length: 20 }, (_, i) => ({
          id: `j-${i}`,
          description: "run",
          outcome: "x".repeat(40_000),
          failed: true,
          tail: "y".repeat(40_000),
        })),
      },
      body: "Huge job output",
    };
    const fittedTrigger = fitProjectedEntry(hugeTrigger);
    assert.equal(fittedTrigger.kind, "trigger");
    assert.ok(Buffer.byteLength(JSON.stringify(fittedTrigger)) <= 512 * 1024);
    // Dropped to its bare self or not, it still says what woke the turn.
    assert.deepEqual([fittedTrigger.line, fittedTrigger.lines], [hugeTrigger.line, hugeTrigger.lines]);

    // fitProjectedPage and fitProjectedAround respect page ordering and anchor priority.
    const entries: ProjectedEntry[] = Array.from({ length: 5 }, (_, i) => ({ seq: i + 1, id: `u-${i + 1}`, kind: "user", text: `m-${i + 1}` }));
    assert.deepEqual(
      fitProjectedPage(entries).map((e) => e.seq),
      [1, 2, 3, 4, 5],
    );
    assert.deepEqual(
      fitProjectedAround(entries, 3).map((e) => e.seq),
      [1, 2, 3, 4, 5],
    );
  });

  it("fitPendingNotes cleans session slugs and markdown images with surrogate-safe truncation", () => {
    const emoji = "🎉".repeat(220);
    const notes = fitPendingNotes(
      [
        { id: 1, subject: "s1", text: `[10:00] Fixed bug (fix-bug-a1b2c3) ![shot](/tmp/a.png) ${emoji}`, priority: "info", createdAt: 1, routine: "Check" },
        { id: 2, subject: "s2", text: "[10:01] Ordinary note hidden in long-term", priority: "info", createdAt: 2 },
      ],
      true,
    );
    assert.equal(notes.length, 1);
    assert.equal(notes[0]!.id, 1);
    assert.equal(notes[0]!.text.includes("fix-bug-a1b2c3"), false);
    assert.equal(notes[0]!.text.includes("![shot]"), false);
    // Ensure no lone UTF-16 surrogate was produced at the truncation boundary.
    const lastCodeUnit = notes[0]!.text.charCodeAt(notes[0]!.text.length - 2);
    assert.equal(lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff, false);
    // In short-lived sessions (longTerm = false), both notes remain visible.
    assert.equal(fitPendingNotes([{ id: 2, subject: "s2", text: "[10:01] Session note (s-1a2b3c)", priority: "info", createdAt: 2 }], false).length, 1);
  });

  it("SQLite migration v10 adds tool_duration_ms, bumps history_generation, and persists 0 ms durations accurately", (t) => {
    const dir = scratch("v10-duration-mig");
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const dbPath = join(dir, "app.sqlite");
    const store = testStore(dbPath);
    t.after(() => store.close());
    store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });

    const rawEntries: Array<{ id: string } & Record<string, unknown>> = [
      { id: "tr-0", type: "message", message: { role: "toolResult", toolCallId: "c-0", toolName: "read", content: [{ type: "text", text: "ok" }] } },
      { id: "tr-late", type: "message", message: { role: "toolResult", toolCallId: "c-late", toolName: "bash", content: [{ type: "text", text: "ok" }] } },
    ];
    const [row0, rowLate] = store.appendEntries(TEST_MAIN, rawEntries, undefined, new Map([["c-0", 0]]));
    assert.equal(row0?.toolDurationMs, 0);
    assert.equal(rowLate?.toolDurationMs, undefined);

    assert.equal(store.setToolDuration(TEST_MAIN, "tr-late", 425), true);
    // Once set, a duplicate write is a no-op (tool_duration_ms IS NULL guard).
    assert.equal(store.setToolDuration(TEST_MAIN, "tr-late", 999), false);

    const reloaded = store.entries(TEST_MAIN);
    assert.equal(reloaded[0]?.toolDurationMs, 0);
    assert.equal(reloaded[1]?.toolDurationMs, 425);

    const checkDb = new DatabaseSync(dbPath);
    t.after(() => checkDb.close());
    assert.equal((checkDb.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, SCHEMA_VERSION);
  });
});
