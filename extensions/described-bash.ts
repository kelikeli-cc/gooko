// Pi's own bash tool, re-registered with an optional `description` the apps show instead of the raw command, and run in
// order with the other calls of its message.
import { createBashToolDefinition, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

/**
 * Pi's bash with one more optional argument: a short description the apps show instead of the raw command. Execution,
 * output and rendering stay Pi's (docs/pi-reuse.md); approval still looks at `command` only.
 *
 * Sequential: Pi runs a message's calls at the same time unless one of them is, and models put a command and what
 * depends on it in one message (make an image and read it, wait and then look at a page), as they would where commands
 * run in order. With bash in it, the message's calls run one after another, in the order written.
 */
export function registerDescribedBash(pi: ExtensionAPI) {
  const bash = createBashToolDefinition(process.cwd());
  pi.registerTool({
    ...bash,
    executionMode: "sequential",
    parameters: Type.Object({
      description: Type.Optional(
        Type.String({
          description:
            "What this command does, in a few words, in the language your person writes in (for example: Run the unit tests). Shown to your person in place of the command.",
        }),
      ),
      command: Type.String({ description: "Shell command to execute" }),
      timeout: Type.Optional(Type.Number({ description: "Timeout in seconds (optional, no default timeout)" })),
    }),
    execute(toolCallId, params, signal, onUpdate, ctx) {
      const { description: _description, ...input } = params;
      return bash.execute(toolCallId, input, signal, onUpdate, ctx);
    },
  });
}
