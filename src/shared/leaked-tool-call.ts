// Claude now and then writes a tool call into its reply as text (`<invoke name="…"><parameter …>` without the
// namespace that makes it a call) instead of calling the tool: nothing runs, and it tends to write the same call again
// and again until someone stops it (anthropics/claude-code#86625, earendil-works/pi#8189). Pure: the Pi extension that
// stops such a reply, the server's notes and the desktop renderer share it.

import { nextFence } from "./markdown-fences.ts";

/** The `errorMessage` the extension gives a reply it stopped, followed by the tool's name. */
export const LEAKED_TOOL_CALL_ERROR = "gooko:leaked-tool-call";

const CALL_RE = /<(?:antml:)?invoke\s+name="([^"\n]+)"\s*>[\s\S]*?<\/(?:antml:)?invoke>/g;
const OPEN_RE = /<(?:antml:)?invoke\s+name="([^"\n]+)"\s*>/g;
const CLOSE_RE = /<\/(?:antml:)?invoke>/g;
// How often the identical call stands in a block still open before it is a loop: an example may show one call twice.
const LOOP_REPEATS = 3;
// Inline code on one line: the format written as an example.
const INLINE_CODE_RE = /(`+)[^\n]*?\1/g;

/**
 * The tool of the first whole call written as text outside code, when it is one of the conversation's tools. Only
 * where the call opens decides: outside a fenced block and inline code, it runs to its closing tag whatever it holds
 * (a heredoc writing Markdown may hold one fence line), and its body opens no block for what follows. Inside a block
 * it is an example, but for one the model writes a third time, the same, in a block that is still open: as a reply streams
 * that is a code block not yet closed, or a fence the model never closed with a call looping after it.
 */
export function findLeakedToolCall(text: string, isTool: (name: string) => boolean): string | undefined {
  if (!text.includes("invoke>")) return undefined;
  let fence: string | undefined;
  let fenceLine = 0;
  let lineStart = 0;
  const inOpenBlock = new Map<string, number>();
  const feedTo = (end: number) => {
    while (lineStart < end) {
      const next = text.indexOf("\n", lineStart);
      const wasOpen = fence !== undefined;
      fence = nextFence(fence, text.slice(lineStart, next));
      if (!wasOpen && fence) fenceLine = lineStart;
      lineStart = next + 1;
    }
  };
  OPEN_RE.lastIndex = 0;
  for (let open = OPEN_RE.exec(text); open; open = OPEN_RE.exec(text)) {
    const tagLine = text.lastIndexOf("\n", open.index - 1) + 1;
    feedTo(tagLine);
    CLOSE_RE.lastIndex = OPEN_RE.lastIndex;
    const close = CLOSE_RE.exec(text);
    if (!close) return undefined;
    const name = open[1]!;
    const lineEnd = text.indexOf("\n", tagLine);
    const line = text.slice(tagLine, lineEnd < 0 ? undefined : lineEnd);
    const at = open.index - tagLine;
    // A line starting with a fence that the tag follows opens a block with the tag in its info string.
    const fenced = fence !== undefined || nextFence(undefined, line) !== undefined;
    const inline = [...line.matchAll(INLINE_CODE_RE)].some((span) => span.index < at && at < span.index + span[0].length);
    if (!fenced && !inline) {
      if (isTool(name)) return name;
      // Not a tool of this conversation: still a call, not Markdown, so its body opens no block.
      lineStart = text.lastIndexOf("\n", close.index) + 1;
      OPEN_RE.lastIndex = CLOSE_RE.lastIndex;
      continue;
    }
    if (!fenced || !isTool(name)) continue;
    const key = `${fence ? fenceLine : tagLine}\0${text.slice(open.index, CLOSE_RE.lastIndex)}`;
    const times = (inOpenBlock.get(key) ?? 0) + 1;
    inOpenBlock.set(key, times);
    if (times >= LOOP_REPEATS && stillOpen(fence ?? nextFence(undefined, line), text.slice(lineStart))) return name;
  }
  return undefined;
}

/** Whether the block open at the start of `rest` (its marker `fence`) is still open at its end. */
function stillOpen(fence: string | undefined, rest: string): boolean {
  let open = fence;
  for (const line of rest.split("\n")) {
    open = nextFence(open, line);
    if (!open) return false;
  }
  return true;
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
