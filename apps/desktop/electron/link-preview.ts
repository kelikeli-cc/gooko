// SSRF-safe, cached OpenGraph link metadata fetcher for desktop Markdown hover cards.
// Uses Electron's `net.fetch` when passed in so system proxy settings are always respected.
import dns from "node:dns";
import { Parser } from "htmlparser2";
import ipaddr from "ipaddr.js";
import type { LinkPreview } from "../src/clientTypes.ts";

/** The request a preview fetch makes: never following redirects itself, never sending credentials. */
export interface PreviewFetchInit {
  method: "GET";
  redirect: "manual";
  credentials: "omit";
  signal: AbortSignal;
  headers: Record<string, string>;
}

interface PreviewBodyReader {
  read(): Promise<{ value?: Uint8Array; done: boolean }>;
  cancel(): Promise<unknown>;
}

/** The part of a fetch `Response` the preview reads. */
export interface PreviewResponse {
  readonly url?: string;
  readonly status: number;
  readonly ok: boolean;
  readonly headers?: { get?(name: string): string | null };
  readonly body?: { cancel?(): Promise<unknown>; getReader?(): PreviewBodyReader } | null;
  arrayBuffer?(): Promise<ArrayBuffer>;
  text(): Promise<string>;
}

export type PreviewFetch = (url: string, init: PreviewFetchInit) => Promise<PreviewResponse>;
/** `dns.promises.lookup` asked for every address of a host. */
export type PreviewLookup = (hostname: string, options: { all: true; verbatim: true }) => Promise<readonly { address?: unknown }[]>;

const MAX_BYTES = 64 * 1024;
const MAX_IMAGE_BYTES = 256 * 1024;
const MAX_FAVICON_BYTES = 32 * 1024;
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 3500;
const ASSET_TIMEOUT_MS = 2500;
const CACHE_MAX = 200;
const HIT_TTL_MS = 30 * 60 * 1000;
const MISS_TTL_MS = 5 * 60 * 1000;
// Proxy tools in TUN / fake-IP mode answer DNS with addresses from the benchmarking range (RFC 2544, 198.18.0.0/15) and
// route them to the real host, so a name that resolves there must stay reachable. Only a resolved address gets this:
// a URL whose host is an IP literal never comes from such an answer, and `isSafePreviewUrl` refuses every literal
// (IPv4 in any form the URL parser accepts, and IPv6, IPv4-mapped included) before DNS, on each redirect hop too.
const PROXY_FAKE_IP_CIDR = ipaddr.parseCIDR("198.18.0.0/15");

/**
 * Whether an address a host name resolved to is refused: loopback, private, link-local, CGNAT or reserved, except the
 * fake-IP range above. For resolved addresses only; IP-literal hosts never get here.
 */
export function isPrivateOrReservedIp(rawIp: unknown): boolean {
  if (typeof rawIp !== "string") return true;
  const ip = rawIp
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!ipaddr.isValid(ip)) return true;
  let parsed: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    parsed = ipaddr.parse(ip);
  } catch {
    return true;
  }
  if (parsed instanceof ipaddr.IPv6 && parsed.kind() === "ipv6" && parsed.isIPv4MappedAddress()) {
    parsed = parsed.toIPv4Address();
  }
  const range = parsed.range();
  if (range === "unicast") return false;
  if (parsed.kind() === "ipv4" && parsed.match(PROXY_FAKE_IP_CIDR)) return false;
  return true;
}

/** Rejects hosts whose DNS lookup resolves to any loopback, private, link-local, or CGNAT IP. */
async function isResolvedHostSafe(rawUrl: string, lookupImpl: PreviewLookup | null): Promise<boolean> {
  if (!lookupImpl) return true;
  let hostname: string;
  try {
    hostname = new URL(rawUrl).hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  } catch {
    return false;
  }
  try {
    const records = await lookupImpl(hostname, { all: true, verbatim: true });
    if (!Array.isArray(records) || records.length === 0) return true;
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec?.address)) return false;
    }
    return true;
  } catch {
    // Behind an HTTP proxy, local DNS may not resolve remote domains (ENOTFOUND); lexical checks still apply.
    return true;
  }
}

/** Rejects non-HTTP(S) schemes, credentials, loopback, private IP ranges, and local-network hostnames. */
export function isSafePreviewUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  if (parsed.username || parsed.password) return false;
  // Strip brackets and trailing FQDN dots so `localhost.` or `host.local.` cannot bypass lexical checks.
  const host = parsed.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (!host?.includes(".")) return false;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".localdomain") ||
    host.endsWith(".home.arpa") ||
    host.endsWith(".internal") ||
    host.endsWith(".lan")
  ) {
    return false;
  }
  // Reject bare IPv4/IPv6 literals (including loopback, private, link-local, CGNAT, and IPv4-mapped IPv6).
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return false;
  if (host.includes(":")) return false;
  return true;
}

function cleanText(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}

function resolveSafeUrl(candidate: unknown, baseUrl: string): string | undefined {
  if (!candidate || typeof candidate !== "string") return undefined;
  try {
    const resolved = new URL(candidate.trim(), baseUrl).href;
    return isSafePreviewUrl(resolved) ? resolved : undefined;
  } catch {
    return undefined;
  }
}

/** Extracts OpenGraph/Twitter/HTML head metadata from an HTML snippet (at most `<head>`). */
export function parseLinkPreviewHtml(html: string, baseUrl: string): LinkPreview {
  const meta = new Map<string, string>();
  let favicon: string | undefined;
  let faviconExact = false;
  let inTitle = false;
  let titleBuf = "";
  let done = false;

  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if (done) return;
        if (name === "meta") {
          const key = (attrs.property || attrs.name || "").toLowerCase().trim();
          const content = attrs.content;
          if (key && content && !meta.has(key)) meta.set(key, content);
        } else if (name === "link" && !faviconExact) {
          const rel = (attrs.rel || "").toLowerCase();
          const type = (attrs.type || "").toLowerCase();
          if (
            attrs.href &&
            !type.includes("svg") &&
            (rel === "icon" || rel === "shortcut icon" || rel === "apple-touch-icon" || rel.split(/\s+/).includes("icon"))
          ) {
            const resolved = resolveSafeUrl(attrs.href, baseUrl);
            if (resolved && !/\.svg(?:[?#]|$)/i.test(resolved)) {
              favicon = resolved;
              if (rel === "icon" || rel === "shortcut icon") faviconExact = true;
            }
          }
        } else if (name === "title" && !titleBuf) {
          inTitle = true;
        }
      },
      ontext(text) {
        if (!done && inTitle) titleBuf += text;
      },
      onclosetag(name) {
        if (name === "title") inTitle = false;
        if (name === "head") done = true;
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  );
  parser.write(html);
  parser.end();

  const title = cleanText(meta.get("og:title") || meta.get("twitter:title") || titleBuf, 140);
  const description = cleanText(meta.get("og:description") || meta.get("twitter:description") || meta.get("description"), 220);
  const siteName = cleanText(meta.get("og:site_name"), 60);
  const image = resolveSafeUrl(meta.get("og:image") || meta.get("og:image:secure_url") || meta.get("twitter:image"), baseUrl);

  let host = "";
  try {
    host = new URL(baseUrl).hostname.replace(/^www\./i, "");
  } catch {
    host = "";
  }

  return {
    url: baseUrl,
    host,
    ...(siteName ? { siteName } : {}),
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(image ? { image } : {}),
    ...(favicon ? { favicon } : {}),
  };
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const PREVIEW_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

function cancelBody(res: PreviewResponse | undefined): void {
  if (res?.body && typeof res.body.cancel === "function") {
    res.body.cancel().catch(() => {});
  }
}

/** Follows at most `MAX_REDIRECTS` manually, validating every redirect hop against lexical and DNS IP checks. */
async function fetchWithSafeRedirects(
  fetchImpl: PreviewFetch,
  startUrl: string,
  accept: string,
  signal: AbortSignal,
  lookupImpl: PreviewLookup | null,
): Promise<{ res: PreviewResponse; finalUrl: string } | null> {
  let currentUrl = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!isSafePreviewUrl(currentUrl)) return null;
    if (!(await isResolvedHostSafe(currentUrl, lookupImpl))) return null;
    const res = await fetchImpl(currentUrl, {
      method: "GET",
      redirect: "manual",
      credentials: "omit",
      signal,
      headers: {
        Accept: accept,
        "User-Agent": PREVIEW_UA,
      },
    });
    if (res.url && !isSafePreviewUrl(res.url)) {
      cancelBody(res);
      return null;
    }
    if (REDIRECT_STATUSES.has(res.status)) {
      const location = res.headers?.get?.("location");
      cancelBody(res);
      if (!location || hop === MAX_REDIRECTS) return null;
      let nextUrl: string;
      try {
        nextUrl = new URL(location, currentUrl).href;
      } catch {
        return null;
      }
      if (!isSafePreviewUrl(nextUrl)) return null;
      currentUrl = nextUrl;
      continue;
    }
    return { res, finalUrl: res.url || currentUrl };
  }
  return null;
}

/** Reads at most `maxBytes` from a response body into a Buffer, returning `null` if the payload exceeds `maxBytes`. */
async function readBoundedBytes(res: PreviewResponse, maxBytes: number): Promise<Buffer | null> {
  const contentLength = Number(res.headers?.get?.("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    cancelBody(res);
    return null;
  }
  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) return null;
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
      return Buffer.concat(chunks, total);
    } finally {
      reader.cancel().catch(() => {});
    }
  }
  if (typeof res.arrayBuffer === "function") {
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.byteLength <= maxBytes ? buf : null;
  }
  return null;
}

// Raster image formats only (never inline untrusted active SVG documents).
const ALLOWED_IMAGE_MIME = /^image\/(png|jpeg|jpg|gif|webp|avif|x-icon|vnd\.microsoft\.icon)$/i;

/** Fetches a remote OG image or favicon in main (respecting proxy & strict renderer CSP `img-src 'self' data: blob:`). */
async function fetchSafeImageDataUrl(fetchImpl: PreviewFetch, rawUrl: string, maxBytes: number, lookupImpl: PreviewLookup | null): Promise<string | undefined> {
  if (!isSafePreviewUrl(rawUrl)) return undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ASSET_TIMEOUT_MS);
  try {
    const result = await fetchWithSafeRedirects(
      fetchImpl,
      rawUrl,
      "image/avif,image/webp,image/png,image/jpeg,image/gif,image/x-icon,*/*;q=0.1",
      controller.signal,
      lookupImpl,
    );
    if (!result) return undefined;
    const { res } = result;
    if (!res.ok) {
      cancelBody(res);
      return undefined;
    }
    const rawMime = ((res.headers?.get?.("content-type") || "").split(";")[0] ?? "").trim().toLowerCase();
    if (!ALLOWED_IMAGE_MIME.test(rawMime)) {
      cancelBody(res);
      return undefined;
    }
    const bytes = await readBoundedBytes(res, maxBytes);
    if (!bytes || bytes.byteLength === 0) return undefined;
    const mime = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
    return `data:${mime};base64,${bytes.toString("base64")}`;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export function createLinkPreviewFetcher(
  fetchImpl: PreviewFetch,
  options: { lookup?: PreviewLookup | null } = {},
): (rawUrl: unknown) => Promise<LinkPreview | null> {
  const lookupImpl: PreviewLookup | null = options.lookup === null ? null : (options.lookup ?? dns.promises.lookup);
  const cache = new Map<string, { value: LinkPreview | null; expiresAt: number }>();
  const inFlight = new Map<string, Promise<LinkPreview | null>>();

  function setCache(key: string, value: LinkPreview | null, ttl: number): void {
    cache.delete(key);
    if (cache.size >= CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, { value, expiresAt: Date.now() + ttl });
  }

  async function fetchOnce(url: string): Promise<LinkPreview | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const result = await fetchWithSafeRedirects(fetchImpl, url, "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", controller.signal, lookupImpl);
      if (!result) return null;
      const { res, finalUrl } = result;
      if (!res.ok) {
        cancelBody(res);
        return null;
      }
      const contentType = (res.headers?.get?.("content-type") || "").toLowerCase();
      if (!contentType.includes("text/html") && !contentType.includes("application/xhtml+xml")) {
        cancelBody(res);
        return null;
      }

      let html = "";
      if (res.body && typeof res.body.getReader === "function") {
        const reader = res.body.getReader();
        const decoder = new TextDecoder("utf-8", { fatal: false });
        let bytes = 0;
        try {
          while (bytes < MAX_BYTES) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) {
              const remaining = MAX_BYTES - bytes;
              const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
              bytes += slice.byteLength;
              html += decoder.decode(slice, { stream: true });
              if (/<\/head>/i.test(html)) break;
            }
          }
          html += decoder.decode();
        } finally {
          reader.cancel().catch(() => {});
        }
      } else {
        html = (await res.text()).slice(0, MAX_BYTES);
      }
      clearTimeout(timer);

      const parsed = parseLinkPreviewHtml(html, finalUrl);
      if (!parsed.title && !parsed.description && !parsed.image) return null;

      // Inline OG cover & favicon as bounded data URLs so the renderer's strict CSP (`img-src 'self' data: blob:`) allows them.
      const [imageData, faviconData] = await Promise.all([
        parsed.image ? fetchSafeImageDataUrl(fetchImpl, parsed.image, MAX_IMAGE_BYTES, lookupImpl) : Promise.resolve(undefined),
        parsed.favicon ? fetchSafeImageDataUrl(fetchImpl, parsed.favicon, MAX_FAVICON_BYTES, lookupImpl) : Promise.resolve(undefined),
      ]);
      const out = {
        url: parsed.url,
        host: parsed.host,
        ...(parsed.siteName ? { siteName: parsed.siteName } : {}),
        ...(parsed.title ? { title: parsed.title } : {}),
        ...(parsed.description ? { description: parsed.description } : {}),
        ...(imageData ? { image: imageData } : {}),
        ...(faviconData ? { favicon: faviconData } : {}),
      };
      if (!out.title && !out.description && !out.image) return null;
      return out;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return async function fetchLinkPreview(rawUrl: unknown): Promise<LinkPreview | null> {
    if (!isSafePreviewUrl(rawUrl)) return null;
    const now = Date.now();
    const cached = cache.get(rawUrl);
    if (cached && cached.expiresAt > now) return cached.value;

    let pending = inFlight.get(rawUrl);
    if (!pending) {
      pending = fetchOnce(rawUrl)
        .then((result) => {
          setCache(rawUrl, result, result ? HIT_TTL_MS : MISS_TTL_MS);
          return result;
        })
        .finally(() => {
          inFlight.delete(rawUrl);
        });
      inFlight.set(rawUrl, pending);
    }
    return pending;
  };
}
