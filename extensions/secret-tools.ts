// Pi bridge tools for out-of-band secret requests and controlled single-command env injection.
import { defineTool, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type HostCall = <T>(ctx: ExtensionContext, method: string, payload: unknown) => Promise<T | undefined>;
type JsonWrap = (value: unknown) => { content: { type: "text"; text: string }[]; details: unknown };

export function createSecretTools(host: HostCall, json: JsonWrap) {
  return [
    defineTool({
      name: "request_secret",
      label: "Request secret",
      // Asks the person: the model's own call, not a script's.
      exposure: "model-only",
      description:
        "Show a masked credential card above your person's composer, where they supply an API key, token or password out of band (it never enters the chat, the logs or your context). " +
        "Use it when your person wants to give a secret, or a task needs one not yet authorized in this conversation; one saved already gets a one-tap allow. " +
        "For several secrets, call it once each in the same turn: the cards come one after another, and you get one message once all are handled. " +
        "Pass `routine` (its id) when the secret is for a routine, or `project` (its id) when the coding sessions you open there will need it: the card then offers a checkbox to also allow that routine, or every session of that project (a session's own card offers its project anyway). You can only ask; your person decides. " +
        "Put why it is needed and where to get it in `reason`: text you write before the call may reach them only as a short summary. " +
        "After the calls, end your turn at once.",
      parameters: Type.Object({
        name: Type.String({
          description: "Env-var name of the secret (2–64 letters, digits, underscores; e.g. OPENAI_API_KEY)",
        }),
        label: Type.Optional(Type.String({ description: "Display title (<= 80 chars)" })),
        reason: Type.Optional(Type.String({ description: "Why it is needed (<= 240 chars)" })),
        suggestedScope: Type.Optional(
          Type.Union([Type.Literal("session"), Type.Literal("hour"), Type.Literal("permanent")], {
            description: "session (default: in memory for this conversation), hour (in memory for an hour) or permanent (saved, encrypted on the host)",
          }),
        ),
        routine: Type.Optional(Type.String({ description: "Routine that needs it: adds the checkbox to allow it (permanent secrets only)" })),
        project: Type.Optional(
          Type.String({
            description: "Project of your person whose sessions need it: adds the checkbox to allow every session of it (permanent secrets only)",
          }),
        ),
      }),
      async execute(id, params, _signal, _onUpdate, ctx) {
        const result = await host<Record<string, unknown>>(ctx, "request_secret", { ...params, callId: id });
        if (result?.ok === true && result.status === "awaiting_owner_secret") {
          return { ...json(result), terminate: true };
        }
        return json(result);
      },
    }),
    defineTool({
      name: "list_available_secrets",
      label: "List available secrets",
      description:
        'List secret names & metadata (never values) currently authorized for this conversation (in a coding session, also those your person allowed every session of its project: via "project"), plus the names of saved secrets you may ask to reuse via request_secret (saved).',
      parameters: Type.Object({}),
      async execute(_id, _params, _signal, _onUpdate, ctx) {
        return json(await host(ctx, "list_available_secrets", {}));
      },
    }),
    defineTool({
      name: "run_with_secrets",
      label: "Run with secrets",
      description:
        "Execute a shell command with only the explicitly listed, authorized secrets injected into its child process environment (e.g. $EXAMPLE_TOKEN). " +
        "Stdout and stderr are automatically scrubbed against raw and encoded secret variants before returning. " +
        "Never echo, print, or pass verbose debug flags (like `curl -v`) that expose secret headers. If a secret is not yet authorized, call request_secret first. " +
        "It runs 5 minutes at most: for a longer one, start_job with `secrets` if you have start_job.",
      parameters: Type.Object({
        secrets: Type.Array(Type.String(), {
          minItems: 1,
          maxItems: 8,
          description: "Exact names of authorized secrets to inject as environment variables for this command only",
        }),
        command: Type.String({
          description: 'Shell command referencing the secret env vars (e.g. `curl -fsS -H "Authorization: Bearer $EXAMPLE_TOKEN" ...`)',
        }),
        cwd: Type.Optional(Type.String({ description: "Optional working directory (defaults to the conversation's cwd)" })),
        timeoutSec: Type.Optional(Type.Number({ description: "Optional timeout in seconds (1–300, default 60)" })),
      }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        return json(await host(ctx, "run_with_secrets", params));
      },
    }),
  ];
}
