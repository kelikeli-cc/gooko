// What a person reads and types to pair with a short code: the 8 digits, and the address of a server that is not on the
// same network. Used by the server, the CLI and the desktop app; iOS has the same in
// apps/ios/Gooko/Network/PairingCode.swift.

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

/** The server a typed address means (`host.local`, `192.168.1.20:4801`, `wss://…`), as `wss://host:port`; undefined when it is none. */
export function addressUrl(text: string): string | undefined {
  const typed = text.normalize("NFKC").trim();
  if (!typed || /\s/.test(typed)) return undefined;
  const given = /^wss:\/\//i.test(typed);
  // A bare IPv6 address has no brackets to tell its port from it.
  const host = !given && (typed.match(/:/g)?.length ?? 0) > 1 && !typed.startsWith("[") ? `[${typed}]` : typed;
  try {
    const url = new URL(given ? typed : `wss://${host}`);
    if (url.username || url.password || (url.pathname !== "/" && url.pathname !== "") || url.search || url.hash || !url.hostname) return undefined;
    if (!given && !url.port && !/:443$/.test(host)) url.port = DEFAULT_PORT;
    return url.origin;
  } catch {
    return undefined;
  }
}
