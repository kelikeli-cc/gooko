// Pure predicate shared by server and desktop: whether a Markdown link/image target may name a host file or folder.
const HIERARCHICAL_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const OPAQUE_NON_LOCAL_SCHEME = /^(?:mailto|tel|sms|data|javascript|vbscript|about|blob|urn|geo|cid|magnet|news|streamdown):/i;

/** Strips surrounding whitespace and optional matching angle brackets (`<...>`) or quotes. */
export function unwrapTarget(raw: string): string {
  let s = raw.trim();
  if (s.length >= 2 && s.startsWith("<") && s.endsWith(">")) s = s.slice(1, -1).trim();
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

/**
 * True when `raw` is not an external web/mail/data URL or page anchor and could refer to a file/dir on the host.
 * Allows `/abs`, `~/`, `$HOME/`, `$GOOKO_EVIDENCE_DIR/`, `file://`, `file:/`, relative paths (`./`, `../`, `a/b`),
 * and root-level `filename:line` references (`a.ts:42`, `README.md:10-20`).
 */
export function isLocalTarget(raw: string): boolean {
  const s = unwrapTarget(raw);
  if (!s || s.length > 512) return false;
  if (s.startsWith("#") || s.startsWith("//")) return false;
  if (/^file:/i.test(s)) return /^file:\/(?!\/)|^file:\/\/(?:localhost)?\//i.test(s);
  if (HIERARCHICAL_SCHEME.test(s)) return false;
  if (OPAQUE_NON_LOCAL_SCHEME.test(s)) return false;
  return true;
}
