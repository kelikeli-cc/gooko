// What a person reads and types to pair with a short code: the 8 digits, and the server's address. Used by the CLI and
// the desktop app; iOS has the same in apps/ios/Gooko/Network/PairingCode.swift.

export const SHORT_CODE_DIGITS = 8;
/** The port an address without one means. */
const DEFAULT_PORT = "4801";

/** `4829 1730`: how the digits are shown, also while they are typed. */
export const spacedCode = (digits: string): string => digits.replace(/^(\d{4})(\d)/, "$1 $2");

/** The digits typed so far (full-width ones too), without the spaces or dashes between them; undefined for any other text. */
export function codeDigits(text: string): string | undefined {
  const digits = text.normalize("NFKC").replace(/[\s-]/g, "");
  return /^\d*$/.test(digits) && digits.length <= SHORT_CODE_DIGITS ? digits : undefined;
}

/** `wss://192.168.1.20:4801` as a person would type it: `192.168.1.20`. */
export function shortAddress(url: string): string {
  try {
    const { hostname, port } = new URL(url);
    return port === DEFAULT_PORT ? hostname : `${hostname}:${port || "443"}`;
  } catch {
    return url;
  }
}

/** Validates and normalizes a remote server address to `wss://host[:port]` (no path, query, hash, or credentials). */
export function normalizeServerUrl(value: string): string | undefined {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "wss:" || !url.hostname) return undefined;
    if (url.username || url.password) return undefined;
    if ((url.pathname !== "" && url.pathname !== "/") || url.search || url.hash) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

/** The server a typed address means (`host.local`, `192.168.1.20:4801`, `wss://…`), as `wss://host:port`; undefined when it is none. */
export function addressUrl(text: string): string | undefined {
  const typed = text.normalize("NFKC").trim();
  if (/\s/.test(typed)) return undefined;
  if (/^wss:\/\//i.test(typed)) return normalizeServerUrl(typed);
  // A bare IPv6 address has no brackets to tell its port from it.
  const host = (typed.match(/:/g)?.length ?? 0) > 1 && !typed.startsWith("[") ? `[${typed}]` : typed;
  const url = normalizeServerUrl(`wss://${host}`);
  // `origin` leaves out 443, the scheme's own port, also when it was typed.
  return url && !new URL(url).port && !/:443$/.test(host) ? `${url}:${DEFAULT_PORT}` : url;
}
