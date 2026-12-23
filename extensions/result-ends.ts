// Long tool results cut to their start and their end before a run is serialized for a model (the settle check, the
// long-term checkpoint). Pi's `serializeConversation` keeps only the first 2,000 characters of one, and what a reader
// needs is usually at the end: a test run's totals, a command's exit code and last lines, the id a call returned.
import type { convertToLlm } from "@earendil-works/pi-coding-agent";
import { safeSlice } from "../src/shared/message-format.ts";

type Messages = Parameters<typeof convertToLlm>[0];

/** A tool result's share: its start and its end, together under Pi's 2,000 so that its cut leaves them whole. */
export const RESULT_HEAD_CHARS = 500;
export const RESULT_TAIL_CHARS = 1_300;

const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((part) => (part && typeof part === "object" && part.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("\n");
};

/** The messages with the text of each long tool result cut to its start and end (`RESULT_HEAD_CHARS`, `RESULT_TAIL_CHARS`). */
export function withResultEnds(messages: Messages): Messages {
  return messages.map((m) => {
    if (m.role !== "toolResult") return m;
    const text = textOf(m.content);
    if (text.length <= RESULT_HEAD_CHARS + RESULT_TAIL_CHARS) return m;
    const cut = text.length - RESULT_HEAD_CHARS - RESULT_TAIL_CHARS;
    const kept = `${safeSlice(text, 0, RESULT_HEAD_CHARS)}\n[… ${cut} characters left out …]\n${safeSlice(text, text.length - RESULT_TAIL_CHARS)}`;
    return { ...m, content: [{ type: "text", text: kept }] };
  });
}
