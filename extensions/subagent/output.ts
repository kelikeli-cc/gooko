// What passes between a subagent's model and text: the tool results it reads, the final answer its caller reads, the
// transcript a wrap-up falls back to, and the line that says a run did not finish.

import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionToolContext, serializeConversation, truncateHead, truncateTail } from "@earendil-works/pi-coding-agent";
import type { ToolContentBlock } from "./tools.ts";

/** The cap on a result from the conversation's own tools (`ctx.executeTool`); Pi's own tools bound theirs (tools.ts). */
export const SUBAGENT_MAX_TOOL_RESULT_BYTES = 20 * 1024;
export const SUBAGENT_MAX_TOOL_RESULT_LINES = 600;
export const SUBAGENT_MAX_FINAL_BYTES = 24 * 1024;
export const SUBAGENT_MAX_FINAL_LINES = 600;
const FALLBACK_TOOL_RESULT_BYTES = 3 * 1024;
const FALLBACK_TRANSCRIPT_BYTES = 48 * 1024;

type StreamMessages = Parameters<ExtensionToolContext["modelRegistry"]["streamSimple"]>[1]["messages"];

/** Why a run stopped before a finished answer: a limit, a reply that was no answer, or an upstream error. */
export type UnfinishedReason = "turn_limit" | "context_limit" | "soft_timeout" | "output_limit" | "no_output" | "error";

/**
 * What a tool result looks like to the subagent's model. Text from Pi's own tools (`bounded`) goes as Pi bounded it, at
 * most 50 KB (about 13k tokens) and 2,000 lines plus Pi's closing note: cutting its head would drop the end of a
 * command's output (where a failure is said) and the note naming the full-output file or the `offset` to read on. It is
 * what the conversation itself gets from the same tools: a tenth of the budget of a 200k window (140k), a seventh of
 * that of a window of unknown size (89k). A window under about 20k tokens fills with one such result; the budget check
 * after each turn then wraps the run up, and the wrap-up falls back to a bounded transcript when the context is refused.
 * Other tools' text, which nothing bounds, is cut to 20 KB and 600 lines.
 */
export function formatToolContentForSubagent(
  blocks: readonly ToolContentBlock[],
  supportsImages: boolean,
  imageBudget: { remaining: number },
  bounded: boolean,
): ToolContentBlock[] {
  const out: ToolContentBlock[] = [];
  for (const block of blocks) {
    if (block.type === "image") {
      if (!supportsImages) {
        out.push({ type: "text", text: "[image omitted: model does not support image input]" });
      } else if (imageBudget.remaining <= 0) {
        out.push({ type: "text", text: "[image omitted: per-subagent inline image cap reached]" });
      } else {
        imageBudget.remaining -= 1;
        out.push(block);
      }
      continue;
    }
    if (bounded) {
      out.push(block);
      continue;
    }
    const truncated = truncateHead(block.text, { maxBytes: SUBAGENT_MAX_TOOL_RESULT_BYTES, maxLines: SUBAGENT_MAX_TOOL_RESULT_LINES });
    const text = truncated.truncated ? `${truncated.content}\n\n[Truncated: ${truncated.totalBytes - truncated.outputBytes} bytes omitted]` : truncated.content;
    out.push({ type: "text", text });
  }
  return out.length > 0 ? out : [{ type: "text", text: "(empty result)" }];
}

/**
 * The final answer as the calling model gets it: at most 24 KB and 600 lines. When it is longer, the whole answer goes
 * to a file in the conversation's scratch folder (its TMPDIR, src/scratch.ts) and the notice names it, so the caller
 * can read the rest; without a scratch folder, or when the file cannot be written, the rest is only counted.
 */
export function capFinalText(text: string, scratchDir: string | undefined, label: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "(subagent produced no output)";
  const truncated = truncateHead(trimmed, { maxBytes: SUBAGENT_MAX_FINAL_BYTES, maxLines: SUBAGENT_MAX_FINAL_LINES });
  if (!truncated.truncated) return truncated.content;
  const omitted = `${truncated.totalBytes - truncated.outputBytes} bytes omitted`;
  if (!scratchDir) return `${truncated.content}\n\n[Subagent output truncated: ${omitted}]`;
  const slug =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "subagent";
  const file = join(scratchDir, `subagent-${slug}-${randomUUID().slice(0, 8)}.md`);
  try {
    writeFileSync(file, trimmed, { mode: 0o600 });
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return `${truncated.content}\n\n[Subagent output truncated: ${omitted}. Could not save the whole answer: ${oneLine(why)}]`;
  }
  const next = truncated.outputLines + 1;
  return `${truncated.content}\n\n[Subagent output truncated: ${omitted}. The whole answer is in ${file}: read it from line ${next} (offset=${next}).]`;
}

/**
 * Builds a bounded fallback transcript preserving the original user task + the most recent findings (tail),
 * compacting each toolResult first so one large early output never crowds out later turns.
 */
export function buildFallbackTranscript(messages: StreamMessages): string {
  const [first, ...rest] = messages;
  const taskBlock = first ? truncateHead(serializeConversation([first]), { maxBytes: 4 * 1024, maxLines: 120 }).content : "";
  if (rest.length === 0) return taskBlock;
  const compacted = rest.map((msg) => {
    if (msg.role !== "toolResult" || !Array.isArray(msg.content)) return msg;
    const content = msg.content.map((block) => {
      if (typeof block === "object" && block !== null && "type" in block && block.type === "text" && "text" in block && typeof block.text === "string") {
        const cut = truncateHead(block.text, { maxBytes: FALLBACK_TOOL_RESULT_BYTES, maxLines: 80 });
        return cut.truncated ? { ...block, text: `${cut.content}\n[…${cut.totalBytes - cut.outputBytes} bytes omitted]` } : block;
      }
      return block;
    });
    return { ...msg, content };
  }) as StreamMessages;
  const bodyBudget = Math.max(8 * 1024, FALLBACK_TRANSCRIPT_BYTES - Buffer.byteLength(taskBlock, "utf8") - 128);
  const body = truncateTail(serializeConversation(compacted), { maxBytes: bodyBudget, maxLines: 1000 }).content;
  return taskBlock ? `${taskBlock}\n\n${body}` : body;
}

/** Why a run that did not finish stopped, for the line that opens what the calling model reads. */
export function unfinishedWhy(
  reason: UnfinishedReason,
  limits: { readonly maxTurns: number; readonly softTimeoutMs: number; readonly midLoopError?: string },
): string {
  switch (reason) {
    case "soft_timeout": {
      const ms = limits.softTimeoutMs;
      return `it ran out of time (${ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.max(1, Math.round(ms / 1000))} s`})`;
    }
    case "turn_limit":
      return `it reached its limit of ${limits.maxTurns} turn${limits.maxTurns === 1 ? "" : "s"}`;
    case "context_limit":
      return "its context filled up";
    case "output_limit":
      return "its final answer was cut off at the model's output limit";
    case "no_output":
      return "its final reply had no text";
    case "error":
      return `an error stopped it (${oneLine(limits.midLoopError ?? "model error")})`;
  }
}

/** An error or reason as one short line, for a header. */
export function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 240 ? `${flat.slice(0, 239)}…` : flat;
}
