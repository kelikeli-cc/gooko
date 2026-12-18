// Stops a reply as soon as it holds a whole tool call written as text (src/shared/leaked-tool-call.ts), instead of
// letting the model write it again and again, and marks the reply so the server and the apps can say why it stopped.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { findLeakedToolCall, LEAKED_TOOL_CALL_ERROR } from "../src/shared/leaked-tool-call.ts";

export function stopLeakedToolCalls(pi: ExtensionAPI): void {
  let leaked: string | undefined;
  pi.on("message_start", () => {
    leaked = undefined;
  });
  pi.on("message_update", (event, ctx) => {
    const update = event.assistantMessageEvent;
    const message = event.message;
    // A call is whole once its closing tag streams in.
    if (leaked || update.type !== "text_delta" || !update.delta.includes(">") || message.role !== "assistant") return;
    // A reply that also called a tool for real is left alone: stopping it would cancel that call too.
    if (message.content.some((part) => part.type === "toolCall")) return;
    const text = message.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
    const tools = new Set(pi.getAllTools().map((tool) => tool.name));
    const name = findLeakedToolCall(text, (candidate) => tools.has(candidate));
    if (!name) return;
    leaked = name;
    ctx.abort();
  });
  pi.on("message_end", (event) => {
    if (!leaked || event.message.role !== "assistant") return undefined;
    const name = leaked;
    leaked = undefined;
    return { message: { ...event.message, errorMessage: `${LEAKED_TOOL_CALL_ERROR} ${name}` } };
  });
}
