// Claude now and then writes a tool call into its reply as text (`<invoke name="…"><parameter …>` without the
// namespace that makes it a call) instead of calling the tool: nothing runs, and it tends to write the same call again
// and again until someone stops it (anthropics/claude-code#86625, earendil-works/pi#8189). Pure: the Pi extension that
// stops such a reply, the server's notes and the desktop renderer share it.

import { withoutFencedBlocks } from "./markdown-fences.ts";

/** The `errorMessage` the extension gives a reply it stopped, followed by the tool's name. */
export const LEAKED_TOOL_CALL_ERROR = "gooko:leaked-tool-call";

const CALL_RE = /<(?:antml:)?invoke\s+name="([^"\n]+)"\s*>[\s\S]*?<\/(?:antml:)?invoke>/g;
// Inline code, after fenced blocks: the format written as an example.
const INLINE_CODE_RE = /(`+)[^\n]*?\1/g;

/** The tool of the first whole call written as text outside code, when it is one of the conversation's tools. */
export function findLeakedToolCall(text: string, isTool: (name: string) => boolean): string | undefined {
  if (!text.includes("invoke>")) return undefined;
  const prose = withoutFencedBlocks(text).replace(INLINE_CODE_RE, "");
  for (const match of prose.matchAll(CALL_RE)) if (isTool(match[1]!)) return match[1];
  return undefined;
}

/** The tool named by a stopped reply's `errorMessage`. */
export function leakedToolCallName(errorMessage: string | undefined): string | undefined {
  if (!errorMessage?.startsWith(LEAKED_TOOL_CALL_ERROR)) return undefined;
  return errorMessage.slice(LEAKED_TOOL_CALL_ERROR.length).trim() || "?";
}

/** The reply without the calls it wrote as text. */
export function stripLeakedToolCalls(text: string): string {
  return text
    .replace(CALL_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
