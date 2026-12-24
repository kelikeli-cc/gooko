// The Pi side of background commands (extensions/job-tools.ts): what ended goes with a turn's next tool result, and
// job_status can wait. test/jobs.test.ts has the server's side.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createJobTools, tellEndedJobs } from "../extensions/job-tools.ts";

type Answer = (method: string, payload: Record<string, unknown>, signal?: AbortSignal) => unknown;
type Result = { content?: { type: string; text?: string }[]; structuredContent?: unknown } | undefined;

function setup(answer: Answer) {
  const asked: string[] = [];
  let queued = false;
  const host = async <T>(method: string, payload: unknown, signal?: AbortSignal) => {
    asked.push(method);
    return (await answer(method, payload as Record<string, unknown>, signal)) as T;
  };
  let handler!: (event: unknown, ctx: unknown) => Promise<Result>;
  tellEndedJobs({ on: (_name: string, each: typeof handler) => (handler = each) } as unknown as ExtensionAPI, host);
  const ctx = { hasPendingMessages: () => queued } as unknown as ExtensionContext;
  const status = createJobTools(host, (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }], details: value })).find(
    (tool) => tool.name === "job_status",
  )!;
  const event = { type: "tool_result", toolName: "bash", toolCallId: "call-1", input: {}, content: [{ type: "text", text: "out" }], isError: false };
  return {
    asked,
    result: (extra: Record<string, unknown> = {}) => handler({ ...event, ...extra }, ctx),
    status: async (params: Record<string, unknown>, signal?: AbortSignal) =>
      (await status.execute("call-1", params as never, signal, undefined, ctx as never)).details as Record<string, unknown>,
    queue: () => {
      queued = true;
    },
  };
}

test("news goes after the tool's own output, which stays as it was, a script's calls and a failing server left alone", async () => {
  const h = setup((method, payload) => (method === "jobs_ended" ? { text: `news for ${payload.callId}` } : {}));
  assert.deepEqual(await h.result({ structuredContent: { a: 1 } }), {
    content: [
      { type: "text", text: "out" },
      { type: "text", text: "news for call-1" },
    ],
    structuredContent: { a: 1 },
  });
  h.asked.length = 0;
  assert.equal(await h.result({ parentToolCallId: "call-0" }), undefined);
  assert.equal(await h.result({ toolCallId: "call-0/1" }), undefined);
  assert.deepEqual(h.asked, []);
  const failing = setup(() => Promise.reject(new Error("gone")));
  assert.equal(await failing.result(), undefined);
});

test("a wrap_up that ends the turn carries no news, one the closing message follows does", async () => {
  const h = setup(() => ({ text: "news" }));
  // No request reads that result: a message tells the model once it is idle, and it would have read both.
  assert.equal(await h.result({ toolName: "wrap_up", details: { ok: true } }), undefined);
  assert.deepEqual(h.asked, []);
  for (const details of [
    { ok: true, next: "Write that message now." },
    { ok: false, error: "Call wrap_up alone." },
  ]) {
    assert.equal((await h.result({ toolName: "wrap_up", details }))?.content?.at(-1)?.text, "news");
  }
});

test("a log just read to its end is marked as read before the server is asked what to tell", async () => {
  const h = setup(() => ({}));
  const path = "/home/me/jobs/s1/job_12345678.log";
  await h.result({ toolName: "read", input: { path } });
  await h.result({ toolName: "read", input: { path, limit: 5 } });
  assert.deepEqual(h.asked, ["job_log_read", "jobs_ended", "jobs_ended"]);
});

test("a wait lets go when its person writes or stops the turn, and says what to do then", { timeout: 10_000 }, async () => {
  let cancelled = 0;
  const h = setup((method, _payload, signal) =>
    method === "job_wait"
      ? new Promise((resolve) =>
          signal!.addEventListener("abort", () => {
            cancelled += 1;
            resolve(undefined);
          }),
        )
      : { running: 1 },
  );
  const stop = new AbortController();
  const stopped = h.status({ wait_seconds: 200 }, stop.signal);
  stop.abort();
  await assert.rejects(stopped, /aborted/);
  const waiting = h.status({ wait_seconds: 200 });
  await sleep(300);
  h.queue();
  const answer = await waiting;
  assert.match(String(answer.note), /a message for you came in/);
  assert.equal(answer.running, 1);
  assert.equal(cancelled, 2);
});

test("a wait that brought nothing says so; one a command ended just shows it", async () => {
  for (const [outcome, note] of [
    ["limit", /Nothing ended in \d+ seconds\. End your turn/],
    ["none", /Nothing to wait for/],
  ] as const) {
    const h = setup((method) => (method === "job_wait" ? { outcome } : { running: 0 }));
    assert.match(String((await h.status({ wait_seconds: 5 })).note), note);
  }
  const ended = setup((method) => (method === "job_wait" ? { outcome: "ended" } : { state: "exited" }));
  assert.deepEqual(await ended.status({ id: "job_12345678", wait_seconds: 5 }), { state: "exited" });
  const plain = setup(() => ({ running: 0 }));
  await plain.status({});
  assert.deepEqual(plain.asked, ["job_status"]);
});
