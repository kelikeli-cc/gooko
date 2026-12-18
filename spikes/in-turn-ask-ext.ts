// Spike extension for spikes/in-turn-ask.ts: a tool that waits on a host dialog the way an in-turn ask_user will, and
// reports what it can see of its own assistant message while it runs.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export default function inTurnAskSpike(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "wait_ask",
    label: "wait_ask",
    description: "Spike: waits for the host to answer.",
    parameters: Type.Object({ mode: Type.Optional(Type.String()) }),
    async execute(toolCallId, _params, signal, _onUpdate, ctx) {
      const leaf = ctx.sessionManager.getLeafEntry() as { type?: string; message?: { role?: string; content?: { type: string; id?: string }[] } } | undefined;
      const content = leaf?.message?.content ?? [];
      const seen = {
        leafRole: leaf?.message?.role,
        ownCallInLeaf: content.some((part) => part.type === "toolCall" && part.id === toolCallId),
        toolCalls: content.filter((part) => part.type === "toolCall").length,
        hasText: content.some((part) => part.type === "text"),
      };
      const answer = await ctx.ui.input("gooko:spike_wait", JSON.stringify({ toolCallId, seen }), { signal });
      const status = answer === undefined ? "cancelled" : (JSON.parse(answer) as { status: string }).status;
      return {
        content: [{ type: "text", text: `status: ${status}` }],
        details: { status, seen },
        ...(status === "answered" ? {} : { terminate: true }),
      };
    },
  });
}
