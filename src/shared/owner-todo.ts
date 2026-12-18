// The hidden last line older replies say what their person has to do next with (`<!--gooko:todo Review the PR-->`).
// A turn now says it with the `wrap_up` tool (src/shared/wrap-up.ts, which reads this line where no call gives one);
// replies stored before that, and a model that still writes the line, keep working.

import { safeSlice } from "./message-format.ts";

// Only as the message's last line: the same words shown as an example elsewhere in a message stay text.
const OWNER_TODO_RE = /\n?[ \t]*<!--gooko:todo[ \t]+([^\n]*?)-->\s*$/;

/** What a message says the owner has to do next (`<!--gooko:todo Review the PR-->` as its last line), a few words. */
export function ownerTodo(text: string): string | undefined {
  const said = OWNER_TODO_RE.exec(text)?.[1]?.replace(/\s+/g, " ").trim();
  if (!said || /^none$/i.test(said)) return undefined;
  return said.length > 40 ? `${safeSlice(said, 0, 39)}…` : said;
}

/** The message without its hidden to-do line. */
export const stripOwnerTodo = (text: string) => (text.includes("<!--gooko:todo") ? text.replace(OWNER_TODO_RE, "") : text);
