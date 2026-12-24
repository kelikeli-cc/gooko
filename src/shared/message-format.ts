// Shared pure message-format helpers used by both the server (`src/`) and desktop renderer (`apps/desktop/src/`).
// Keep zero Node.js imports here so Vite can bundle it directly into the browser renderer.

/** Slices `str` without splitting UTF-16 surrogate pairs (prevents invalid lone surrogates in JSON / iOS JSONDecoder). */
export function safeSlice(str: string, start: number, end = str.length): string {
  let s = Math.max(0, Math.min(str.length, start));
  let e = Math.max(s, Math.min(str.length, end));
  if (s > 0 && s < str.length) {
    const code = str.charCodeAt(s);
    if (code >= 0xdc00 && code <= 0xdfff) s += 1;
  }
  if (e > s && e < str.length) {
    const prev = str.charCodeAt(e - 1);
    if (prev >= 0xd800 && prev <= 0xdbff) e -= 1;
  }
  return str.slice(s, e);
}

/** At most `max` characters, the last an ellipsis when some were left out; never half of an emoji. */
export function cut(text: string, max: number): string {
  return text.length > max ? `${safeSlice(text, 0, max - 1)}…` : text;
}

/** Placeholder text written to Pi when a person sends files without accompanying words. */
export const ATTACHMENT_ONLY_LINES = new Set(["See the attached images.", "See the attached video.", "See the attached files."]);

export interface ToolResultLikeEntry {
  readonly message?: {
    readonly content?: unknown;
    readonly isError?: unknown;
  };
}

/** A tool's own output: its first text block. What ended in the background may follow it (extensions/job-tools.ts). */
function ownText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const block = content.find((b) => b && typeof b === "object" && (b as { type?: unknown }).type === "text") as { text?: unknown } | undefined;
  return String(block?.text ?? "");
}

/** Returns true when a toolResult entry failed (`isError === true` or JSON body with `ok: false`). */
export function isFailedToolResultEntry(entry: ToolResultLikeEntry): boolean {
  if (entry.message?.isError === true) return true;
  const text = ownText(entry.message?.content);
  if (!text.trim().startsWith("{")) return false;
  try {
    return (JSON.parse(text) as { ok?: unknown }).ok === false;
  } catch {
    return false;
  }
}
