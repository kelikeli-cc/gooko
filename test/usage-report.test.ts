import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch, TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

type Entry = { id: string; [key: string]: unknown };

const assistant = (id: string, at: number, model: string, stopReason: string | undefined, calls: string[] = []): Entry => ({
  id,
  type: "message",
  timestamp: new Date(at).toISOString(),
  message: {
    role: "assistant",
    model,
    ...(stopReason ? { stopReason } : {}),
    timestamp: at,
    content: [
      { type: "text", text: "zebra words" },
      ...calls.map((name, i) => ({ type: "toolCall", id: `${id}-${i}`, name, arguments: { path: "/zebra-path" } })),
    ],
    // A request that failed or was stopped before the provider counted it has no usage: still counted as an ending.
    usage:
      stopReason === "error" || stopReason === "aborted"
        ? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
        : { input: 100, output: 10, cacheRead: 1_000, cacheWrite: 0 },
  },
});
const result = (id: string, at: number, toolName: string, outcome: "ok" | "isError" | "okFalse" | "okFalseText"): Entry => ({
  id,
  type: "message",
  timestamp: new Date(at).toISOString(),
  message: {
    role: "toolResult",
    toolCallId: id,
    toolName,
    timestamp: at,
    isError: outcome === "isError",
    content: [
      {
        type: "text",
        text:
          outcome === "okFalse"
            ? JSON.stringify({ ok: false, error: "no such thing" })
            : outcome === "okFalseText"
              ? 'the file says {"ok": false} somewhere'
              : outcome === "ok"
                ? JSON.stringify({ ok: true })
                : "command failed",
      },
    ],
  },
});

test("usage-report counts failed tool results per tool and how each model's replies ended, without the text", () => {
  const dir = scratch("usage-report-failures");
  mkdirSync(join(dir, "server"), { recursive: true });
  const store = testStore(join(dir, "server", "app.sqlite"));
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "s", kind: "session", cwd: "/tmp", title: "s" });
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "m", kind: "main", cwd: "/tmp", title: "m" });
  const now = Date.now();
  const old = now - 30 * 86_400_000;
  let n = 0;
  const at = () => now - 60_000 + n++;
  const session: Entry[] = [
    // Outside a 7-day window.
    assistant("old-a", old, "model-a", "error"),
    result("old-r", old, "bash", "isError"),
  ];
  // bash: 40 results, 4 failed. edit: 1 result, 1 failed. read: 5, none failed.
  for (let i = 0; i < 40; i++) {
    session.push(assistant(`b${i}`, at(), "model-a", "toolUse", ["bash"]));
    session.push(result(`br${i}`, at(), "bash", i < 4 ? "isError" : "ok"));
  }
  session.push(assistant("e0", at(), "model-a", "toolUse", ["edit"]));
  session.push(result("er0", at(), "edit", "isError"));
  for (let i = 0; i < 5; i++) {
    session.push(assistant(`r${i}`, at(), "model-a", "toolUse", ["read"]));
    // Text that merely mentions ok: false is not a failure.
    session.push(result(`rr${i}`, at(), "read", i === 0 ? "okFalseText" : "ok"));
  }
  session.push(assistant("s-stop", at(), "model-a", "stop"));
  session.push(assistant("s-err", at(), "model-a", "error"));
  session.push(assistant("s-abort", at(), "model-a", "aborted"));
  session.push(assistant("s-len", at(), "model-a", "length"));
  store.appendEntries("s", session);
  store.appendEntries("m", [
    assistant("m1", at(), "model-b", "toolUse", ["ask_user"]),
    // A Gooko bridge tool answers {"ok": false} without Pi's isError.
    result("mr1", at(), "ask_user", "okFalse"),
    assistant("m2", at(), "model-b", "stop"),
    assistant("m3", at(), "model-b", undefined),
  ]);
  store.close();

  const run = (...args: string[]) => execFileSync(process.execPath, ["scripts/usage-report.mjs", "--home", dir, ...args], { encoding: "utf8" });
  type Report = {
    kinds: Record<string, { toolResults: { tool: string; calls: number; failed: number; failedRate: number }[] }>;
    replyEndings: Record<string, { messages: number; ended: Record<string, number>; errorRate: number; abortedRate: number }>;
  };
  const all = JSON.parse(run("--json")) as Report;
  assert.deepEqual(all.kinds.session?.toolResults, [
    { tool: "bash", calls: 41, failed: 5, failedRate: 5 / 41 },
    { tool: "edit", calls: 1, failed: 1, failedRate: 1 },
    { tool: "read", calls: 5, failed: 0, failedRate: 0 },
  ]);
  assert.deepEqual(all.kinds.main?.toolResults, [{ tool: "ask_user", calls: 1, failed: 1, failedRate: 1 }]);
  assert.deepEqual(all.replyEndings["model-a"], {
    messages: 51,
    ended: { stop: 1, toolUse: 46, length: 1, error: 2, aborted: 1 },
    errorRate: 2 / 51,
    abortedRate: 1 / 51,
  });
  assert.deepEqual(all.replyEndings["model-b"], {
    messages: 3,
    ended: { stop: 1, toolUse: 1, length: 0, error: 0, aborted: 0, "(none)": 1 },
    errorRate: 0,
    abortedRate: 0,
  });
  assert.deepEqual(Object.keys(all.replyEndings), ["model-a", "model-b"]);

  // The period applies to the new sections too.
  const week = JSON.parse(run("--json", "--days", "7")) as Report;
  assert.deepEqual(week.kinds.session?.toolResults[0], { tool: "bash", calls: 40, failed: 4, failedRate: 0.1 });
  assert.deepEqual(week.replyEndings["model-a"]?.ended, { stop: 1, toolUse: 46, length: 1, error: 1, aborted: 1 });

  const text = run();
  assert.match(text, /== Tool results that failed/);
  assert.match(text, /session\s+bash\s+41\s+5\s+12%/);
  assert.match(text, /session, never failed: read 5/);
  assert.match(text, /== How replies ended, by model/);
  assert.match(text, /model-a\s+51\s+1\s+46\s+1\s+2\s+1\s+-\s+3\.9%\s+2\.0%/);
  // Counts only: nothing of what was said or what a tool was given.
  assert.doesNotMatch(text + JSON.stringify(all), /zebra|no such thing|command failed/);
});
