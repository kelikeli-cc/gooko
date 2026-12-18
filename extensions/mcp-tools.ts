// Gooko's and assistants' tools for their person's own MCP servers (src/mcp/dialog.ts on the server): the layer
// Settings writes too, so a server added in a conversation is the same as one added by hand, and the conversations
// relaunch with it after their turn (no new conversation needed).
import { defineTool, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type HostCall = <T>(ctx: ExtensionContext, method: string, payload: unknown) => Promise<T | undefined>;
type JsonWrap = (value: unknown) => { content: { type: "text"; text: string }[]; details: unknown };

// What `{ secret, prefix }` means is said once, in save_mcp_server's description: this schema is repeated for every
// header, env value and client secret.
const secretValue = Type.Union([Type.String(), Type.Object({ secret: Type.String(), prefix: Type.Optional(Type.String()) })]);

export function createMcpTools(host: HostCall, json: JsonWrap) {
  return [
    defineTool({
      name: "list_mcp_servers",
      label: "List MCP servers",
      description:
        "List your person's MCP servers: their own and the shared ones, where each points, which tools are hidden, which conversations may use it, and whether it is signed in. " +
        "Header and env values are never shown, only their names. Pass probe: true to also connect to each and report its state and tool count (slower).",
      parameters: Type.Object({
        probe: Type.Optional(Type.Boolean({ description: "Also connect to each server and report state, tool count and errors" })),
      }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        return json(await host(ctx, "list_mcp_servers", params));
      },
    }),
    defineTool({
      name: "save_mcp_server",
      label: "Save MCP server",
      description:
        "Add or change one of your person's own MCP servers. It is the only way to: the mcp.json Pi reads is generated, never edit one by hand. " +
        "For an existing server, pass only what changes. " +
        'Credentials never go in as text: a header, env value or OAuth client secret is { secret: NAME } (prefix: "Bearer " for a bearer header), NAME a saved secret your person allowed in this conversation (list_available_secrets); when it is not, call request_secret first (permanent), then this. ' +
        "Hide tools that write or send (send, delete, update) unless your person wants them. " +
        "The server is usable after this turn, when your person's conversations relaunch with it: end your turn after saving. " +
        "Pass resume: true when the task at hand needs it: you are woken once it is usable (after the turn, or after its sign-in). " +
        "One with its own OAuth client (oauth) has your person sign in on a card above their composer.",
      parameters: Type.Object({
        name: Type.String({ description: "Letters, digits, - and _ (1–64)" }),
        url: Type.Optional(Type.String({ description: "Remote server URL" })),
        command: Type.Optional(Type.String({ description: "Local command, e.g. npx or uvx" })),
        args: Type.Optional(Type.Array(Type.String(), { description: "Its arguments" })),
        headers: Type.Optional(Type.Record(Type.String(), secretValue, { description: "HTTP headers" })),
        env: Type.Optional(Type.Record(Type.String(), secretValue, { description: "Environment of the command" })),
        oauth: Type.Optional(
          Type.Object(
            {
              clientId: Type.Optional(Type.String()),
              clientSecret: Type.Optional(secretValue),
              callbackPort: Type.Optional(Type.Number()),
              callbackUrl: Type.Optional(Type.String()),
              scope: Type.Optional(Type.String()),
              clientRegistration: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("dcr"), Type.Literal("cimd")])),
            },
            { description: "Only for a server that needs its own registered OAuth client; most need nothing here" },
          ),
        ),
        description: Type.Optional(Type.String({ description: "One line on what it is for" })),
        exposure: Type.Optional(
          Type.Union([Type.Literal("codemode"), Type.Literal("deferred"), Type.Literal("direct")], {
            description: "How its tools load: codemode (default, from scripts), deferred (found by search), direct (always listed)",
          }),
        ),
        hidden_tools: Type.Optional(Type.Array(Type.String(), { description: "Tools to hide (they stay hidden on later saves)" })),
        shown_tools: Type.Optional(Type.Array(Type.String(), { description: "Hidden tools to show again" })),
        in_sessions: Type.Optional(Type.Boolean({ description: "Also usable in coding sessions" })),
        in_routines: Type.Optional(Type.Boolean({ description: "Also usable in routines" })),
        resume: Type.Optional(Type.Boolean({ description: "Wake me once the server is usable" })),
      }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        return json(await host(ctx, "save_mcp_server", params));
      },
    }),
  ];
}
