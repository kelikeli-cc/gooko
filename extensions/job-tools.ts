// Pi bridge tools for background commands (src/jobs/jobs.ts): the server runs them, so they outlive the turn, this Pi
// process and Gooko's restarts, and their end wakes the conversation.
import { setTimeout as sleep } from "node:timers/promises";
import { defineTool, type ExtensionAPI, type ExtensionContext, type ToolResultEvent } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { MAX_WAIT_SECONDS, type WaitOutcome } from "../src/jobs/wait.ts";

type HostCall = <T>(ctx: ExtensionContext, method: string, payload: unknown, signal?: AbortSignal) => Promise<T | undefined>;
type JsonWrap = (value: unknown) => { content: { type: "text"; text: string }[]; details: unknown };

const JOB_LOG = /(?:^|\/)jobs\/[^/]+\/job_[0-9a-f]+\.log$/;
const LOOK_MS = 200;

/**
 * Tells a running turn what ended meanwhile, at the end of its next tool result: told only once idle, the model has
 * long read the log by itself and starts a turn to say so. The server marks it told once a reply follows that result.
 */
export function tellEndedJobs(pi: Pick<ExtensionAPI, "on">, host: HostCall): void {
  pi.on("tool_result", async (event, ctx) => {
    // A codemode script's own calls: their results are the script's, not the model's.
    if (event.parentToolCallId !== undefined || event.toolCallId.includes("/")) return undefined;
    if (ctx.signal?.aborted) return undefined; // stopped: no reply reads this result
    const log = readToItsEnd(event);
    if (log) await host(ctx, "job_log_read", { path: log, readAt: Date.now() }).catch(() => undefined);
    const news = await host<{ text?: string }>(ctx, "jobs_ended", { callId: event.toolCallId }).catch(() => undefined);
    if (!news?.text) return undefined;
    const { structuredContent } = event;
    return { content: [...event.content, { type: "text" as const, text: news.text }], ...(structuredContent === undefined ? {} : { structuredContent }) };
  });
}

/** The log of a background command that `read` showed whole: what it says needs no telling. */
function readToItsEnd(event: ToolResultEvent): string | undefined {
  if (event.isError || event.toolName !== "read") return undefined;
  const input = event.input as { path?: unknown; limit?: unknown } | undefined;
  const truncated = (event.details as { truncation?: { truncated?: boolean } } | undefined)?.truncation?.truncated === true;
  if (typeof input?.path !== "string" || input.limit !== undefined || truncated) return undefined;
  const path = input.path.trim();
  return JOB_LOG.test(path) ? path : undefined;
}

/** Holds the call until a command ends, a message for the model comes in, or the time is up; what to tell it then. */
async function wait(host: HostCall, ctx: ExtensionContext, id: string | undefined, seconds: number, signal?: AbortSignal): Promise<string | undefined> {
  const startedAt = Date.now();
  const stop = new AbortController();
  const answer = host<{ outcome?: WaitOutcome; error?: string }>(ctx, "job_wait", { id, seconds: Math.min(seconds, MAX_WAIT_SECONDS) }, stop.signal);
  let settled = false;
  const done = answer.finally(() => {
    settled = true;
  });
  done.catch(() => undefined);
  try {
    while (!settled) {
      if (signal?.aborted) throw new Error("aborted");
      if (ctx.hasPendingMessages())
        return "Stopped waiting: a message for you came in. If you do not see it yet, end your turn with one short line, no summary: you get it next. Answer it before you wait again.";
      await Promise.race([done, sleep(LOOK_MS)]);
    }
    const outcome = await done;
    if (outcome?.error) throw new Error(outcome.error);
    if (outcome?.outcome === "none") return "Nothing to wait for: no command that tells you its end is running.";
    if (outcome?.outcome !== "limit") return undefined;
    return `Nothing ended in ${Math.round((Date.now() - startedAt) / 1000)} seconds. End your turn and say what you are waiting for: you get a message when it ends.`;
  } finally {
    stop.abort();
  }
}

export function createJobTools(host: HostCall, json: JsonWrap) {
  return [
    defineTool({
      name: "start_job",
      label: "Start background command",
      description:
        "Run a shell command in the background and get on with other work, or end your turn: for builds, test suites, installs, downloads or anything that takes more than a minute or two, and for a dev server or watcher you leave running (notify: none). " +
        "Returns at once with its id and log_path; its output goes to that file as it comes (read it with read). When it ends you are told its exit code and last lines: with your next tool result if you are still working, else in a message. " +
        "It runs like bash (same shell, environment and folder), outlives this turn and Gooko's restarts, and is stopped at its time limit, by stop_job, or when this conversation is archived. " +
        "A command that needs secrets this conversation may use names them in `secrets`, as run_with_secrets does (for one longer than its 5 minutes): they are in its environment, and its log shows them redacted. " +
        "Use bash for anything quick. To wait for something (CI, a dev server getting ready, a line in another job's log), start a job whose command loops until it happens or has failed, then end your turn (the message that it ended starts you again) or, for a few minutes at most, wait with job_status. Not for commands that wait for input. Only you can start one; a subagent cannot.",
      parameters: Type.Object({
        command: Type.String({ description: "Shell command (bash -c), as you would give bash" }),
        description: Type.String({ description: "What it does in a few words, shown to your person (e.g. 'Run the test suite')" }),
        cwd: Type.Optional(Type.String({ description: "Folder to run it in (default: your working folder)" })),
        timeout_minutes: Type.Optional(Type.Number({ description: "Stopped after this many minutes (default 30, at most 480)" })),
        secrets: Type.Optional(
          Type.Array(Type.String(), {
            maxItems: 8,
            description: "Exact names of authorized secrets to put in its environment (as run_with_secrets; list_available_secrets shows them)",
          }),
        ),
        notify: Type.Optional(
          Type.Union([Type.Literal("on_complete"), Type.Literal("on_failure"), Type.Literal("none")], {
            description: "When its end wakes you: on_complete (default), on_failure (non-zero exit, time limit, lost), none (check with job_status)",
          }),
        ),
      }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        return json(await host(ctx, "start_job", params));
      },
    }),
    defineTool({
      name: "job_status",
      label: "Check background commands",
      description:
        "Background commands started in this conversation: without id, all of them (running and recently ended); with id, that one with its last lines of output. Use it when your person asks, or for a notify: none command; for one that notifies you, there is no need to check. " +
        "When nothing is left to do without a result that should come within minutes, call it alone with wait_seconds: it returns as soon as a command ends or your person writes. Never sleep in bash or loop over a log for that.",
      parameters: Type.Object({
        id: Type.Optional(Type.String({ description: "A job id from start_job" })),
        wait_seconds: Type.Optional(Type.Number({ description: `Wait up to this long for a command to end (at most ${MAX_WAIT_SECONDS})` })),
      }),
      async execute(callId, { id, wait_seconds: seconds }, signal, _onUpdate, ctx) {
        const note = seconds && seconds > 0 ? await wait(host, ctx, id, seconds, signal) : undefined;
        const status = await host<Record<string, unknown>>(ctx, "job_status", { id, ...(callId.includes("/") ? {} : { callId }) });
        return json(note ? { note, ...status } : status);
      },
    }),
    defineTool({
      name: "stop_job",
      label: "Stop background command",
      description: "Stop a running background command and everything it started. Its log stays.",
      parameters: Type.Object({
        id: Type.String({ description: "A job id from start_job" }),
      }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        return json(await host(ctx, "stop_job", params));
      },
    }),
  ];
}
