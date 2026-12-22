// Pi bridge tools for routines: managing them from Gooko's conversations, reading their runs, and a run's notify_owner.
import { defineTool, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type HostCall = <T>(ctx: ExtensionContext, method: string, payload: unknown) => Promise<T | undefined>;
type JsonWrap = (value: unknown) => { content: { type: "text"; text: string }[]; details: unknown };

/** When an agent may make a notification time-sensitive on its own judgment. */
export const TIME_SENSITIVE_RULE =
  "Only when your person asked to be told about this at once, or when waiting until they next look would cause real harm (an outage, a security problem, money, data, something due within hours). Never for a finished task, a question waiting for their decision, good news, or anything that can wait until morning. A few a day at most.";

export function createRoutineTools(host: HostCall, json: JsonWrap) {
  const listSchedulesTool = defineTool({
    name: "list_schedules",
    label: "List routines",
    description:
      "List background routines (cron, one-shot, manual, and follow-ups) with their status, next run time, and last run summary; prompts and precheck scripts are left out (their length shown). Pass `id` to read one routine whole, as before changing its prompt or script. Specialists (and their routines) see their own routines; main sees all.",
    parameters: Type.Object({
      id: Type.Optional(Type.String({ description: "Routine id: return this one with its prompt and precheck script" })),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      return json(await host(ctx, "list_schedules", params));
    },
  });
  const routineRunsTool = defineTool({
    name: "routine_runs",
    label: "Routine runs",
    description:
      "List a routine's recent runs: when each was due and started, its status (ok, notified, skipped, blocked, error) and summary. A status says how the run ended, not whether the work got done: read one with routine_run to explain what happened.",
    parameters: Type.Object({
      id: Type.String({ description: "Routine id" }),
      limit: Type.Optional(Type.Number({ description: "How many recent runs, 1..30 (default 10)" })),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      return json(await host(ctx, "routine_runs", params));
    },
  });
  const routineRunTool = defineTool({
    name: "routine_run",
    label: "Read routine run",
    description: "Read one routine run: its full result and the steps it took (what it said, which tools it called, which failed).",
    parameters: Type.Object({
      run: Type.Number({ description: "Run id from routine_runs" }),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      return json(await host(ctx, "routine_run", params));
    },
  });
  const read = [listSchedulesTool, routineRunsTool, routineRunTool];
  const manage = [
    listSchedulesTool,
    defineTool({
      name: "save_schedule",
      label: "Save routine",
      description:
        "Create a background routine, or update one (`id`). Each run starts fresh and isolated. Before creating one, settle with your person where its results go (`delivery`). Specialists manage their own routines; main can manage any. Which secrets a routine may use is granted by your person (Settings → Schedules, or the card of request_secret called with `routine`), never here.",
      parameters: Type.Object({
        id: Type.Optional(Type.String({ description: "Routine to update, or a slug for a new one" })),
        name: Type.Optional(Type.String({ description: "Short display name (required when creating)" })),
        description: Type.Optional(Type.String({ description: "One line on what it checks" })),
        enabled: Type.Optional(Type.Boolean({ description: "Active (default true)" })),
        kind: Type.Optional(
          Type.Union([Type.Literal("cron"), Type.Literal("once"), Type.Literal("manual"), Type.Literal("watch")], {
            description:
              "cron: on a schedule; once: one run at run_at; manual: only when started by hand; watch: a follow-up on something that has not happened yet (a reply, a review, a release, a delivery): checked from run_at on, then again after 1, 2 and then every 3 days, until a run calls notify_owner (which ends it) or `until` passes",
          }),
        ),
        cron_expr: Type.Optional(Type.String({ description: '5-field cron, e.g. "0 10 * * 1-5" (kind=cron)' })),
        run_at: Type.Optional(
          Type.Union([Type.Number(), Type.String()], {
            description:
              'When to run once (kind=once), or the earliest the watched thing can have happened (kind=watch): ISO-8601 (e.g. "2026-12-02T09:00:00Z") or epoch ms',
          }),
        ),
        until: Type.Optional(
          Type.Union([Type.Number(), Type.String()], {
            description: "kind=watch: when to stop looking if nothing came of it, ISO-8601 or epoch ms (default 14 days after run_at, at most 60)",
          }),
        ),
        task: Type.Optional(
          Type.String({
            description:
              'kind=watch: id of the task it follows up on. What it finds, or that nothing came by `until`, becomes that task\'s to-do and brings it back if set aside; finishing or removing the task turns the follow-up off. "none" lets go of it',
          }),
        ),
        timezone: Type.Optional(Type.String({ description: "IANA timezone (default: the host's)" })),
        project: Type.Optional(Type.String({ description: 'Project id it is scoped to; "" clears' })),
        assistant: Type.Optional(
          Type.String({
            description: 'Id of another assistant that owns it; "" gives it back to Gooko (only Gooko may set it; other assistants own theirs)',
          }),
        ),
        prompt: Type.Optional(
          Type.String({ description: "Self-contained instructions for each run. Empty with a precheck_script: only the script runs, no model." }),
        ),
        precheck_script: Type.Optional(
          Type.String({
            description:
              'Bash run first: exit 0 goes on (stdout, up to 8000 chars, reaches the run as <precheck-output> data), exit 2 skips the run without a model call; "" clears. $GOOKO_ROUTINE_DIR keeps state between runs. For a cursor, read $GOOKO_CURSOR and write the new one to $GOOKO_CURSOR_NEXT: Gooko commits it only when the run succeeds or notifies (or on exit 2, or exit 0 of a script-only routine).',
          }),
        ),
        model: Type.Optional(Type.String({ description: 'provider/model override; "" uses the default' })),
        thinking: Type.Optional(
          Type.String({ description: 'Thinking level of its runs: off, minimal, low, medium, high, xhigh or max; "" uses the assistant\'s' }),
        ),
        delivery: Type.Optional(
          Type.Union([Type.Literal("conversation"), Type.Literal("findings"), Type.Literal("record")], {
            description:
              "conversation: every result is posted into the routine's conversation; findings (default): a note only when it calls notify_owner; record: run history only",
          }),
        ),
        timeout_minutes: Type.Optional(Type.Number({ description: "Stop a run after this many minutes, 1..30 (default 10)" })),
        time_sensitive: Type.Optional(
          Type.Boolean({
            description:
              'Everything it sends your person is time-sensitive: it sounds even in quiet hours and reaches their phone at once. Only when your person asked to be told the moment it happens ("tell me right away", "wake me"); false clears',
          }),
        ),
        notify_limit: Type.Optional(
          Type.Number({
            description:
              "delivery=findings: the most notes a day it may send, 1..20; 0 clears. A note over the limit is kept in $GOOKO_HELD_NOTES, which a morning brief can read",
          }),
        ),
      }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        return json(await host(ctx, "save_schedule", params));
      },
    }),
    defineTool({
      name: "delete_schedule",
      label: "Delete routine",
      description: "Delete a background routine. Confirm with your person first unless they asked for it.",
      parameters: Type.Object({
        id: Type.String({ description: "Routine id to delete" }),
      }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        return json(await host(ctx, "delete_schedule", params));
      },
    }),
    defineTool({
      name: "run_schedule",
      label: "Run routine now",
      description:
        "Run a background routine right now and return its outcome. Pass precheck_only=true to dry-run only its precheck_script against an isolated temporary copy of $GOOKO_ROUTINE_DIR (0 tokens, GOOKO_PRECHECK_DRY_RUN=1, state changes discarded; returns status, exitCode, output).",
      parameters: Type.Object({
        id: Type.String({ description: "Routine id to run" }),
        precheck_only: Type.Optional(
          Type.Boolean({
            description:
              "Run only precheck_script against a disposable copy of $GOOKO_ROUTINE_DIR without starting a model run, mutating state, or recording history",
          }),
        ),
      }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        return json(await host(ctx, "run_schedule", params));
      },
    }),
    routineRunsTool,
    routineRunTool,
  ];

  const notifyOwner = defineTool({
    name: "notify_owner",
    label: "Notify your person",
    description:
      "Deliver a concise, actionable finding from this background routine to your person's conversation, and notify them. Two separate choices: `wake` (should the conversation act on it now) and `time_sensitive` (how loud the notification is).",
    parameters: Type.Object({
      title: Type.String({ description: "Short headline (<= 120 chars)" }),
      body: Type.String({ description: "Concise structured findings with evidence (<= 4000 chars)" }),
      wake: Type.Optional(
        Type.Boolean({
          description:
            "true: the target conversation wakes now to act on it, and your person is notified with its reply (of this note at once when time-sensitive). Default false: a note it reads next turn, and your person is notified of the note now.",
        }),
      ),
      time_sensitive: Type.Optional(
        Type.Boolean({
          description: `true: a time-sensitive notification, which sounds even in your person's quiet hours and reaches their phone at once. ${TIME_SENSITIVE_RULE} Not needed when this routine is already set to time-sensitive. Needs \`reason\`.`,
        }),
      ),
      reason: Type.Optional(Type.String({ description: "With time_sensitive: one sentence on what happens if this waits until your person next looks" })),
      suggestion: Type.Optional(
        Type.Object(
          { title: Type.String() },
          {
            additionalProperties: true,
            description:
              "When the finding comes with work worth doing: the fields of suggest_task (title, why, noticed, plan, source, source_updated_at, priority, list), put among their suggestions so they can add it as a task. The notification goes out either way",
          },
        ),
      ),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      return json(await host(ctx, "notify_owner", params));
    },
  });

  const reportRoutineIssue = defineTool({
    name: "report_routine_issue",
    label: "Report routine issue",
    description:
      "Report that this background routine is blocked and cannot finish reliably (missing sign-in or permission, environment/tool problem, upstream outage, ambiguous instructions, or time budget). Marks the run as `blocked`, keeps `$GOOKO_CURSOR_NEXT` uncommitted, and does not consume the daily notification limit.",
    parameters: Type.Object({
      category: Type.Union([Type.Literal("auth"), Type.Literal("env"), Type.Literal("upstream"), Type.Literal("ambiguous"), Type.Literal("budget")], {
        description: "Issue category: auth, env, upstream, ambiguous, or budget",
      }),
      summary: Type.String({ description: "Short plain-language description of what blocked the run (<= 500 chars)" }),
      evidence: Type.Optional(Type.String({ description: "Optional concrete command output, status code, or error details (<= 2000 chars)" })),
      retryable: Type.Optional(Type.Boolean({ description: "Whether the next scheduled run may succeed on its own without user action (default true)" })),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      return json(await host(ctx, "report_routine_issue", params));
    },
  });

  return { read, manage, notifyOwner, reportRoutineIssue };
}
