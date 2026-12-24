// Pi's own bash tool, re-registered with an optional `description` the apps show instead of the raw command, run in
// order with the other calls of its message, and moved to the background when it takes long.
import { createBashToolDefinition, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { type MoveCall, MovedToBackground, type MoveOptions, movingBashOperations, runningTwin } from "./bash-to-background.ts";
import type { HostCall } from "./host.ts";

interface Moving extends MoveOptions {
  readonly host: HostCall;
}

/**
 * Pi's bash with one more optional argument: a short description the apps show instead of the raw command. Execution,
 * output and rendering stay Pi's (docs/pi-reuse.md); approval still looks at `command` only.
 *
 * Sequential: Pi runs a message's calls at the same time unless one of them is, and models put a command and what
 * depends on it in one message (make an image and read it, wait and then look at a page), as they would where commands
 * run in order. With bash in it, the message's calls run one after another, in the order written.
 *
 * With `moving`, a command that takes long goes on in the background (extensions/bash-to-background.ts). A codemode
 * script's does not: the script needs its exit code.
 */
export function registerDescribedBash(pi: ExtensionAPI, moving?: Moving) {
  const bash = createBashToolDefinition(process.cwd());
  /** Messages to be read now that the model has not got yet: Pi hands them over one a turn. */
  let steers = 0;
  let movedId: string | undefined;
  if (moving) {
    pi.on("input", (event) => {
      if (event.streamingBehavior === "steer") steers += 1;
      return undefined;
    });
    pi.on("message_start", (event) => {
      if (event.message.role === "user" && steers > 0) steers -= 1;
    });
    pi.on("agent_end", () => {
      steers = 0;
    });
    pi.on("turn_start", () => {
      movedId = undefined;
    });
    // What follows a command in its message was written for its result.
    pi.on("tool_call", () =>
      movedId
        ? {
            block: true,
            reason: `Not run: the command before it in this message still runs (${movedId}). Do this once it has ended, or now if it does not depend on it.`,
          }
        : undefined,
    );
  }
  pi.registerTool({
    ...bash,
    ...(moving
      ? { description: `${bash.description} One that takes longer than a minute goes on in the background: you get its job id, and are told when it ends.` }
      : {}),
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
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const { description, ...input } = params;
      // Pi gives a call made by another tool the id `<calling id>/<n>`.
      if (!moving || toolCallId.includes("/")) return bash.execute(toolCallId, input, signal, onUpdate, ctx);
      const twin = runningTwin(moving.dir, input.command, ctx.cwd);
      if (twin) {
        throw new Error(
          `Not started: this same command still runs in the background as ${twin}, and a message comes when it ends. To run it anew, stop_job ${twin} first.`,
        );
      }
      const call: MoveCall = {
        steered: () => steers > 0 && ctx.hasPendingMessages(),
        handOver: (command) => moving.host("adopt_job", { ...command, description: description ?? "" }),
        stop: (id) => moving.host("stop_job", { id }),
      };
      try {
        return await createBashToolDefinition(ctx.cwd, { operations: movingBashOperations(moving, call) }).execute(toolCallId, input, signal, onUpdate, ctx);
      } catch (error) {
        if (!(error instanceof MovedToBackground)) throw error;
        movedId = error.id;
        // For scripts, whose commands are never moved; but a result without it is reported as a fault of the tool.
        const structuredContent = { output: error.text, truncated: false, exit_code: -1, wall_time_seconds: 0 };
        return { content: [{ type: "text", text: error.text }], details: undefined, structuredContent };
      }
    },
  });
}
