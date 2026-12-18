// Gooko's own HTML comments in stored text, such as the owner to-do line a reply ends on (`<!--gooko:todo …-->`, see
// owner-todo.ts). They are for Gooko, never shown, searched or notified. Pure: the server and the desktop app share it.

const CLOSED_RE = /<!--gooko:[\s\S]*?-->/g;
const OR_UNCLOSED_RE = /<!--gooko:[\s\S]*?(?:-->|$)/g;

/**
 * `text` without Gooko's comments. `unclosed`: also one still open at the end (a reply being streamed, or cut short);
 * `replacement`: what takes each one's place (a space where words on either side must stay apart).
 */
export function stripGookoComments(text: string, options: { readonly unclosed?: boolean; readonly replacement?: string } = {}): string {
  if (!text.includes("<!--gooko:")) return text;
  return text.replace(options.unclosed ? OR_UNCLOSED_RE : CLOSED_RE, options.replacement ?? "");
}
