// Pure renderer-side pairing helpers: safe link parsing, fingerprint formatting, loopback detection, error mapping.
import type { PlainMessageKey } from "./i18n.ts";

export interface ParsedPairingLink {
  readonly link: string;
  readonly urls: readonly string[];
  readonly fp: string;
  readonly code: string;
}

/** Validates a `wss://` server address without embedded credentials (explicit or default port allowed). */
export function isServerUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "wss:" && Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** Parses `gooko://pair#<base64url>` in the browser/renderer without Node APIs. */
export function parseClientPairingLink(raw: string): ParsedPairingLink | undefined {
  const trimmed = raw.trim();
  const match = /^gooko:\/\/pair#([A-Za-z0-9_-]+)$/.exec(trimmed);
  if (!match) return undefined;
  try {
    const base64 = match[1]!.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    const data = JSON.parse(new TextDecoder().decode(bytes)) as { v?: unknown; urls?: unknown; fp?: unknown; code?: unknown } | null;
    if (
      !data ||
      typeof data !== "object" ||
      data.v !== 1 ||
      !Array.isArray(data.urls) ||
      typeof data.fp !== "string" ||
      !data.fp.trim() ||
      typeof data.code !== "string" ||
      !data.code.trim()
    ) {
      return undefined;
    }
    const urls = data.urls.filter((u): u is string => typeof u === "string" && isServerUrl(u));
    if (urls.length === 0) return undefined;
    return { link: trimmed, urls, fp: data.fp, code: data.code };
  } catch {
    return undefined;
  }
}

/** Compact fingerprint summary for visual verification: first 4 bytes + last 2 bytes of SHA-256 hex pairs. */
export function shortFingerprint(fp: string): string {
  const parts = fp.split(":").filter(Boolean);
  if (parts.length <= 6) return fp;
  return `${parts.slice(0, 4).join(":")} … ${parts.slice(-2).join(":")}`;
}

const ATTEMPTS = / attempts=(\[.*\])$/;

/** The addresses a pairing tried and why each failed (electron/transport.ts `pair`), each reason in plain words. */
export function pairingAttempts(reason: unknown): { url: string; why: PlainMessageKey }[] {
  let list: { url?: unknown; reason?: unknown }[] = [];
  try {
    list = JSON.parse(ATTEMPTS.exec(String(reason))?.[1] ?? "[]");
  } catch {}
  return list.map((a) => {
    const raw = String(a.reason);
    const why: PlainMessageKey = /FINGERPRINT/.test(raw)
      ? "pair.tried.fingerprint"
      : /ECONNREFUSED/.test(raw)
        ? "pair.tried.refused"
        : /ENOTFOUND|EAI_AGAIN/.test(raw)
          ? "pair.tried.notFound"
          : /EHOSTUNREACH|ENETUNREACH|EHOSTDOWN|EADDRNOTAVAIL/.test(raw)
            ? "pair.tried.unreachable"
            : /ETIMEDOUT|timed out|timeout/i.test(raw)
              ? "pair.tried.timeout"
              : "pair.tried.other";
    return { url: String(a.url), why };
  });
}

/** Whether an address failed because nothing leads there from this network. */
export const pathBlocked = (attempts: readonly { readonly why: PlainMessageKey }[]): boolean =>
  attempts.some(({ why }) => why === "pair.tried.unreachable" || why === "pair.tried.timeout" || why === "pair.tried.notFound");

/** The server refused the code itself: the same digits will not do, unlike after an address that did not answer. */
export const codeRefused = (reason: unknown): boolean => /pairing failed: (?:unknown|used|expired|locked)\b/.test(String(reason));

/** Maps raw IPC/transport errors into localized user-facing pairing errors. */
export function pairingErrorMessage(reason: unknown, t: (key: PlainMessageKey) => string, local = false): string {
  const unreachable = local ? "pair.localUnreachable" : "pair.unreachable";
  const raw = String(reason)
    .replace(/^Error: (Error invoking remote method 'gooko:(?:pair|localConnect)': )?(Error: )?/, "")
    .replace(ATTEMPTS, "");
  if (/server_outdated|bad message|unknown request/i.test(raw)) return t("pair.serverOutdated");
  if (/local_unavailable/i.test(raw)) return t("pair.localUnavailable");
  const why = /pairing failed: (\w+)/.exec(raw)?.[1];
  const known: Record<string, PlainMessageKey> = {
    unknown: "pair.unknown",
    used: "pair.used",
    expired: "pair.expired",
    locked: "pair.locked",
    rate_limited: "pair.rateLimited",
    unauthorized: "pair.localUnauthorized",
  };
  if (why && known[why]) return t(known[why]);
  if (/FINGERPRINT|fingerprint/i.test(raw)) return t("pair.fingerprint");
  if (/closed before TLS check|closed \d|ECONN|ETIMEDOUT|EHOST|ENETUNREACH|ENOTFOUND|EAI_AGAIN|handshake|timed out|timeout/i.test(raw)) {
    return t(unreachable);
  }
  if (/link|wss:|address/i.test(raw)) return t("pair.badLink");
  return raw || t(unreachable);
}
