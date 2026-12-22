// Pi bridge tools for background commands (src/jobs/jobs.ts): the server runs them, so they outlive the turn, this Pi
// process and Gooko's restarts, and their end wakes the conversation.
import { defineTool, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type HostCall = <T>(ctx: ExtensionContext, method: string, payload: unknown) => Promise<T | undefined>;
type JsonWrap = (value: unknown) => { content: { type: "text"; text: string }[]; details: unknown };

export function createJobTools(host: HostCall, json: JsonWrap) {
  return [
    defineTool({
      name: "start_job",
      label: "Start background command",
      description:
        "Run a shell command in the background and get on with other work, or end your turn: for builds, test suites, installs, downloads or anything that takes more than a minute or two, and for a dev server or watcher you leave running (notify: none). " +
        "Returns at once with its id and log_path; its output goes to that file as it comes (read it with read). When it ends you get a message with its exit code and last lines. " +
        "It runs like bash (same shell, environment and folder), outlives this turn and Gooko's restarts, and is stopped at its time limit, by stop_job, or when this conversation is archived. " +
        "A command that needs secrets this conversation may use names them in `secrets`, as run_with_secrets does (for one longer than its 5 minutes): they are in its environment, and its log shows them redacted. " +
        "Use bash for anything quick. To wait for something (CI, a dev server getting ready, a line in another job's log), start a job whose command loops until it happens or has failed, and end your turn: the message that it ended starts you again. Not for commands that wait for input. Only you can start one; a subagent cannot.",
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
        "Background commands started in this conversation: without id, all of them (running and recently ended); with id, that one with its last lines of output. Use it when your person asks, or for a notify: none command; for one that notifies you, there is no need to check while you wait.",
      parameters: Type.Object({
        id: Type.Optional(Type.String({ description: "A job id from start_job" })),
      }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        return json(await host(ctx, "job_status", params));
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
