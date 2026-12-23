// Registers the in-process `subagent` tool for a person's conversations: their Gooko, assistants and coding sessions.

import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { THIS_MACHINE } from "../../src/shared/machine.ts";
import { ConcurrencySemaphore, runSubagent, SUBAGENT_MAX_CONCURRENCY } from "./runner.ts";

export { SUBAGENT_MAX_CONCURRENCY };

const subagentParameters = Type.Object({
  label: Type.String({ description: "Short task label (<= 60 chars) shown in the progress timeline" }),
  task: Type.String({
    description:
      "Self-contained instructions: background, goal, and what to hand back. The subagent sees nothing of this conversation (history, memory, projects): include the exact paths, IDs, links and facts it needs.",
  }),
  type: Type.Optional(
    Type.Union([Type.Literal("general"), Type.Literal("explore")], {
      description: `Split by whether the task changes anything. explore: changes nothing (no edit/write, read-only Gooko tools; bash only to look); for searching, reading, reviewing code and any read-only analysis, deep ones too (raise \`thinking\` for those). general (default): can also edit files and run commands that change things in its working directory. Neither gets what reaches outside ${THIS_MACHINE} or speaks for you: MCP tools that write (sending, posting, changing tickets), the browser and the computer, saved secrets, project notes, talking to people, starting sessions or routines, changing assistants or settings.`,
    }),
  ),
  cwd: Type.Optional(Type.String({ description: "Optional working directory for its files and commands (defaults to yours)" })),
  model: Type.Optional(
    Type.String({
      description:
        "Only when your person or a skill names a model: provider/id, or a model id that is unambiguous, with a sign-in or key on this host. A name it does not know returns the list of those models. Defaults to your current model.",
    }),
  ),
  thinking: Type.Optional(
    Type.Union(
      [
        Type.Literal("off"),
        Type.Literal("minimal"),
        Type.Literal("low"),
        Type.Literal("medium"),
        Type.Literal("high"),
        Type.Literal("xhigh"),
        Type.Literal("max"),
      ],
      { description: "Optional thinking level; defaults to 'low'. Raise it for a deep review or analysis, or when your person or a skill asks for it." },
    ),
  ),
});

export function setupSubagent(pi: ExtensionAPI): void {
  const semaphore = new ConcurrencySemaphore(SUBAGENT_MAX_CONCURRENCY);

  pi.registerTool(
    defineTool({
      name: "subagent",
      label: "Subagent",
      // Model-only: never callable from another subagent or a codemode script.
      exposure: "model-only",
      // It may reach any MCP tool: Pi's MCP extension finishes connecting servers before `execute` runs.
      reachesTools: () => "all",
      description:
        "Run a subagent inside this turn: a fresh context that works on one task with its own tools and hands back a summary. " +
        "Use it only when your person explicitly asks for subagents (or names a type), or when a skill you are following says to; " +
        "being asked to be thorough or to look from several angles is not such a request: do that yourself. " +
        "You wait for it, and you cannot read your person's new messages meanwhile: give it short work that runs in parallel; " +
        "long or interactive work belongs in a coding session, not a subagent. Each one starts from zero, so it costs more than doing a small thing yourself. " +
        `Emit several \`subagent\` calls in one message to run them together (up to ${SUBAGENT_MAX_CONCURRENCY} at once), never mixed with \`bash\` (that makes the whole batch wait in turn); ` +
        "when more than one may edit files, give each its own files. " +
        "It never talks to your person: anything that needs their approval comes back to you to ask. " +
        "Defaults to your current model with `low` thinking.",
      parameters: subagentParameters,
      async execute(_toolCallId, params, signal, onUpdate, ctx) {
        return await runSubagent({ pi, ctx, input: params, signal, onUpdate, semaphore });
      },
    }),
  );
}
