// Which URLs the managed browser may open: http(s) only, never a cloud metadata endpoint.

const BLOCKED_HOSTS = new Set([
  "169.254.169.254",
  "::ffff:169.254.169.254",
  "::ffff:a9fe:a9fe",
  "metadata.google.internal",
  "metadata.goog",
  "100.100.100.200", // guard: example
  "::ffff:100.100.100.200", // guard: example
  "::ffff:6464:64c8",
]);

/** Validates http(s) URLs and blocks dangerous schemes and cloud metadata endpoints. */
export function validateBrowserUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: "URL is required." };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: `Invalid URL: ${trimmed}` };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: `Blocked URL protocol "${parsed.protocol}"; only http:// and https:// are allowed.` };
  }
  const host = parsed.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (BLOCKED_HOSTS.has(host)) {
    return { ok: false, error: `Blocked cloud metadata host: ${host}` };
  }
  return { ok: true, url: parsed.toString() };
}
