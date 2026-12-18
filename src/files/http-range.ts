// The `Range` header of a file download (RFC 9110): one byte range or none. Shared by the files routes and the
// desktop release feed.

const DIGITS_RE = /^\d+$/;

export interface ByteRange {
  readonly start: number;
  readonly end: number;
}

/**
 * Parses a single RFC 9110 `bytes=` Range header for a file of `size` bytes.
 * Returns `"none"` when absent or multi-range, `"invalid"` for unsatisfiable ranges (`416`), or `{ start, end }`.
 */
export function parseByteRange(header: string | undefined, size: number): ByteRange | "none" | "invalid" {
  if (!header) return "none";
  const trimmed = header.trim();
  if (!trimmed.toLowerCase().startsWith("bytes=")) return "none";
  const spec = trimmed.slice(6).trim();
  if (!spec || spec.includes(",")) return "none";
  if (size <= 0) return "invalid";
  const dash = spec.indexOf("-");
  if (dash < 0) return "invalid";
  const left = spec.slice(0, dash).trim();
  const right = spec.slice(dash + 1).trim();
  if (!left && !right) return "invalid";
  if (!left) {
    if (!DIGITS_RE.test(right)) return "invalid";
    const suffix = Number(right);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return "invalid";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  if (!DIGITS_RE.test(left)) return "invalid";
  const start = Number(left);
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) return "invalid";
  if (!right) return { start, end: size - 1 };
  if (!DIGITS_RE.test(right)) return "invalid";
  const end = Number(right);
  if (!Number.isSafeInteger(end) || end < start) return "invalid";
  return { start, end: Math.min(end, size - 1) };
}
