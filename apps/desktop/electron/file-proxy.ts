// Electron main-process pinned-TLS HTTPS file proxy (`gooko-file://`), 200 MiB content-addressed disk LRU cache,
// and native binary file upload (`POST /v1/files`).
// The pinned requests themselves are pinned-https.ts; the upload half is file-upload.ts.
import fs from "node:fs";
import type { IncomingHttpHeaders } from "node:http";
import { Readable } from "node:stream";
import type { CustomScheme, Protocol } from "electron";
import { FILE_ID_RE } from "../../../src/shared/gooko-uri.ts";
import type { CachedEntry, FileDiskCache } from "./file-disk-cache.ts";
import { type HttpTarget, openPinnedHttps } from "./pinned-https.ts";

export { FileDiskCache } from "./file-disk-cache.ts";
export { registerFileIpc, uploadBinaryPinned } from "./file-upload.ts";
export { destroyPinnedAgents, type HttpTarget, openPinnedHttps, unbracketHost } from "./pinned-https.ts";

export type ByteRange = { readonly unsatisfiable: true } | { readonly start: number; readonly end: number; readonly unsatisfiable: false };

const errorField = (error: unknown, field: "code" | "status" | "message"): unknown =>
  error !== null && typeof error === "object" && field in error ? (error as Record<string, unknown>)[field] : undefined;

const CONV_FILES_RE = /^\/([^/?#]+)\/files$/;
const MAX_CACHEABLE_FILE_BYTES = 10 * 1024 * 1024;
const SVG_SANDBOX_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
const INLINE_SAFE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/svg+xml",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "audio/mpeg",
  "audio/mp4",
  "audio/ogg",
  "audio/wav",
  "audio/webm",
  "application/pdf",
  "text/plain",
]);
const STRICT_DIGITS_RE = /^\d+$/;

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-expose-headers": "x-gooko-path, content-disposition, content-type, content-length, etag, x-gooko-files-bytes",
};

const PASSTHROUGH_HEADERS = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
  "etag",
  "cache-control",
  "content-disposition",
  "content-security-policy",
  "x-content-type-options",
  "x-gooko-path",
  "x-gooko-files-bytes",
];

/** Node's web stream of a readable, as the body of a fetch `Response` (the two stream types are one at run time). */
function toWebBody(stream: Readable): BodyInit {
  return Readable.toWeb(stream) as BodyInit;
}

function baseMime(mimeType: unknown): string {
  return (String(mimeType || "").split(";")[0] ?? "").trim().toLowerCase();
}

function isStreamMediaMime(mimeType: unknown): boolean {
  const m = baseMime(mimeType);
  return m.startsWith("video/") || m.startsWith("audio/");
}

function isSvgMime(mimeType: unknown): boolean {
  return baseMime(mimeType) === "image/svg+xml";
}

/** Parses a single HTTP `Range: bytes=...` header against a known `totalSize`. */
export function parseByteRange(rangeHeader: unknown, totalSize: number): ByteRange | undefined {
  if (typeof rangeHeader !== "string" || !/^bytes=/i.test(rangeHeader)) return undefined;
  const rawSpec = rangeHeader.slice("bytes=".length);
  if (rawSpec.includes(",")) return undefined;
  const spec = rawSpec.trim();
  if (!spec) return undefined;
  if (!Number.isInteger(totalSize) || totalSize <= 0) return { unsatisfiable: true };
  const dash = spec.indexOf("-");
  if (dash < 0) return { unsatisfiable: true };
  const startStr = spec.slice(0, dash).trim();
  const endStr = spec.slice(dash + 1).trim();
  if (!startStr && !endStr) return { unsatisfiable: true };
  let start: number;
  let end: number;
  if (!startStr) {
    if (!STRICT_DIGITS_RE.test(endStr)) return { unsatisfiable: true };
    const suffix = Number(endStr);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { unsatisfiable: true };
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    if (!STRICT_DIGITS_RE.test(startStr) || (endStr && !STRICT_DIGITS_RE.test(endStr))) {
      return { unsatisfiable: true };
    }
    start = Number(startStr);
    end = endStr ? Number(endStr) : totalSize - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= totalSize || end < start) {
      return { unsatisfiable: true };
    }
    end = Math.min(end, totalSize - 1);
  }
  return { start, end, unsatisfiable: false };
}

function resolveDispositionHeader(storedDisposition: string | undefined, mimeType: string, requestedDisposition: string | undefined): string {
  const safeInline = INLINE_SAFE_MIMES.has(baseMime(mimeType));
  const desired = requestedDisposition === "inline" && safeInline ? "inline" : "attachment";
  const semi = typeof storedDisposition === "string" ? storedDisposition.indexOf(";") : -1;
  const params = typeof storedDisposition === "string" && semi >= 0 ? storedDisposition.slice(semi) : "";
  return `${desired}${params}`;
}

function buildCachedFileHeaders(entry: CachedEntry, requestedDisposition: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    ...CORS_HEADERS,
    "content-type": entry.mimeType,
    "content-length": String(entry.size),
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
    "content-disposition": resolveDispositionHeader(entry.contentDisposition, entry.mimeType, requestedDisposition),
  };
  if (entry.csp) headers["content-security-policy"] = entry.csp;
  else if (isSvgMime(entry.mimeType)) headers["content-security-policy"] = SVG_SANDBOX_CSP;
  return headers;
}

function respondFromCachedFile(entry: CachedEntry, request: Request, requestedDisposition: string | undefined): Response {
  const headers = buildCachedFileHeaders(entry, requestedDisposition);
  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }
  const rangeHeader = request.headers.get("range");
  if (rangeHeader) {
    const parsed = parseByteRange(rangeHeader, entry.size);
    if (parsed?.unsatisfiable) {
      return new Response(null, {
        status: 416,
        headers: { ...headers, "content-range": `bytes */${entry.size}`, "content-length": "0" },
      });
    }
    if (parsed) {
      const len = parsed.end - parsed.start + 1;
      const rangeHeaders = {
        ...headers,
        "content-length": String(len),
        "content-range": `bytes ${parsed.start}-${parsed.end}/${entry.size}`,
      };
      if (entry.file !== undefined) {
        return new Response(toWebBody(fs.createReadStream(entry.file, { start: parsed.start, end: parsed.end })), {
          status: 206,
          headers: rangeHeaders,
        });
      }
      return new Response(entry.buffer.subarray(parsed.start, parsed.end + 1), { status: 206, headers: rangeHeaders });
    }
  }
  if (entry.file !== undefined) {
    return new Response(toWebBody(fs.createReadStream(entry.file)), { status: 200, headers });
  }
  return new Response(entry.buffer, { status: 200, headers });
}

function copyPassthroughHeaders(upstreamHeaders: IncomingHttpHeaders): Record<string, string> {
  const resHeaders: Record<string, string> = { ...CORS_HEADERS, "x-content-type-options": "nosniff" };
  for (const name of PASSTHROUGH_HEADERS) {
    const val = upstreamHeaders[name];
    if (typeof val === "string") resHeaders[name] = val;
  }
  if (isSvgMime(resHeaders["content-type"]) && !resHeaders["content-security-policy"]) {
    resHeaders["content-security-policy"] = SVG_SANDBOX_CSP;
  }
  return resHeaders;
}

async function streamPassthrough(target: HttpTarget, request: Request, reqPath: string, timeoutMs: number): Promise<Response> {
  const fwdHeaders: Record<string, string> = {};
  const range = request.headers.get("range");
  if (range) fwdHeaders.range = range;
  const ifNoneMatch = request.headers.get("if-none-match");
  if (ifNoneMatch) fwdHeaders["if-none-match"] = ifNoneMatch;
  const { response, req } = await openPinnedHttps(target, {
    method: request.method === "HEAD" ? "HEAD" : "GET",
    reqPath,
    headers: fwdHeaders,
    timeoutMs,
    signal: request.signal,
  });
  const resHeaders = copyPassthroughHeaders(response.headers);
  if (request.method === "HEAD" || response.statusCode === 304 || response.statusCode === 416) {
    response.resume();
    return new Response(null, { status: response.statusCode || 200, headers: resHeaders });
  }
  if (request.signal?.aborted) {
    response.destroy();
    req.destroy();
    return new Response("aborted", { status: 499, headers: CORS_HEADERS });
  }
  const onAbort = () => {
    response.destroy();
    req.destroy();
  };
  request.signal?.addEventListener("abort", onAbort, { once: true });
  response.once("close", () => request.signal?.removeEventListener("abort", onAbort));
  return new Response(toWebBody(response), { status: response.statusCode || 200, headers: resHeaders });
}

/** Answers one `gooko-file://` request, with its body still to come. */
export type FileFetch = (request: Request) => Promise<Response>;

/** To be registered before the app is ready. */
export const FILE_SCHEME: CustomScheme = {
  scheme: "gooko-file",
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
};

/** Registers the Electron `gooko-file://` custom scheme. */
export function registerFileProtocol(protocol: Pick<Protocol, "handle">, fetchFile: FileFetch): void {
  protocol.handle(FILE_SCHEME.scheme, fetchFile);
}

/**
 * What answers `gooko-file://`, for the window (`registerFileProtocol`) and for copies on this Mac (file-copies.ts), with
 * fixed hostnames:
 * - `gooko-file://files/<id>[?variant=thumb&disposition=inline|attachment]` -> `/v1/files/<id>` (200 MiB LRU cache)
 * - `gooko-file://fs/?path=<enc>[&kind=file|dir]` -> `/v1/fs` (uncached live host file/directory)
 * - `gooko-file://conversations/<convId>/files[?...]` -> `/v1/conversations/<convId>/files`
 * - `gooko-file://export/[?files=0]` -> `/v1/export` (everything of the person's as one ZIP)
 */
export function createFileFetch(getTarget: () => HttpTarget | undefined, getCache: () => FileDiskCache): FileFetch {
  return async (request) => {
    const cache = getCache();
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return new Response("invalid url", { status: 400, headers: CORS_HEADERS });
    }
    const host = url.hostname;

    if (host === "files") {
      const id = url.pathname.replace(/^\/+/, "");
      if (!FILE_ID_RE.test(id)) return new Response("not found", { status: 404, headers: CORS_HEADERS });
      const variant = url.searchParams.get("variant");
      if (variant !== null && variant !== "thumb") return new Response("bad variant", { status: 400, headers: CORS_HEADERS });
      const disposition = url.searchParams.get("disposition");
      if (disposition !== null && disposition !== "inline" && disposition !== "attachment") {
        return new Response("bad disposition", { status: 400, headers: CORS_HEADERS });
      }
      const isThumb = variant === "thumb";
      // `thumb2`: a tall picture's thumbnail got wider, and one kept under the old name would stay blurred.
      const cacheKey = isThumb ? `${id}-thumb2` : id;
      const diskHit = await cache.get(cacheKey);
      if (diskHit) {
        return respondFromCachedFile(diskHit, request, disposition ?? undefined);
      }

      const target = getTarget();
      if (!target) return new Response("offline", { status: 503, headers: CORS_HEADERS });
      const qs = new URLSearchParams();
      if (isThumb) qs.set("variant", "thumb");
      if (disposition) qs.set("disposition", disposition);
      const reqPath = `/v1/files/${id}${qs.size > 0 ? `?${qs.toString()}` : ""}`;

      try {
        if (isThumb && request.method === "GET" && !request.headers.get("range")) {
          const thumbReqPath = `/v1/files/${id}?variant=thumb`;
          try {
            const entry = await cache.getOrFetch(cacheKey, async () => {
              const { response, req } = await openPinnedHttps(target, { method: "GET", reqPath: thumbReqPath, timeoutMs: 30_000 });
              if (response.statusCode !== 200) {
                response.resume();
                throw Object.assign(new Error(`HTTP ${response.statusCode}`), { status: response.statusCode || 502 });
              }
              const cl = Number(response.headers["content-length"]);
              if (Number.isFinite(cl) && cl > MAX_CACHEABLE_FILE_BYTES) {
                response.destroy();
                req.destroy();
                throw Object.assign(new Error("thumb too large"), { code: "TOO_LARGE" });
              }
              const chunks: Buffer[] = [];
              let size = 0;
              for await (const chunk of response as AsyncIterable<Buffer>) {
                size += chunk.length;
                if (size > MAX_CACHEABLE_FILE_BYTES) {
                  response.destroy();
                  req.destroy();
                  throw Object.assign(new Error("thumb too large"), { code: "TOO_LARGE" });
                }
                chunks.push(chunk);
              }
              const mimeType = typeof response.headers["content-type"] === "string" ? response.headers["content-type"] : "application/octet-stream";
              const csp = typeof response.headers["content-security-policy"] === "string" ? response.headers["content-security-policy"] : undefined;
              const contentDisposition = typeof response.headers["content-disposition"] === "string" ? response.headers["content-disposition"] : undefined;
              return { buffer: Buffer.concat(chunks), mimeType, csp, contentDisposition };
            });
            return respondFromCachedFile(entry, request, disposition ?? undefined);
          } catch (thumbErr) {
            if (errorField(thumbErr, "code") === "TOO_LARGE") {
              return await streamPassthrough(target, request, reqPath, 60_000);
            }
            throw thumbErr;
          }
        }

        if (request.method === "HEAD" || request.headers.get("range")) {
          return await streamPassthrough(target, request, reqPath, 60_000);
        }

        const cacheGen = cache.generation;
        const { response, req } = await openPinnedHttps(target, {
          method: "GET",
          reqPath,
          timeoutMs: 60_000,
          signal: request.signal,
        });
        const resHeaders = copyPassthroughHeaders(response.headers);
        const mimeType = resHeaders["content-type"] || "application/octet-stream";
        const contentLength = Number(response.headers["content-length"]);
        const shouldBufferAndCache =
          response.statusCode === 200 &&
          !isStreamMediaMime(mimeType) &&
          (!Number.isFinite(contentLength) || (contentLength > 0 && contentLength <= MAX_CACHEABLE_FILE_BYTES));

        if (!shouldBufferAndCache) {
          if (request.signal?.aborted) {
            response.destroy();
            req.destroy();
            return new Response("aborted", { status: 499, headers: CORS_HEADERS });
          }
          const onAbort = () => {
            response.destroy();
            req.destroy();
          };
          request.signal?.addEventListener("abort", onAbort, { once: true });
          response.once("close", () => request.signal?.removeEventListener("abort", onAbort));
          return new Response(toWebBody(response), { status: response.statusCode || 200, headers: resHeaders });
        }

        if (request.signal?.aborted) {
          response.destroy();
          req.destroy();
          return new Response("aborted", { status: 499, headers: CORS_HEADERS });
        }
        const onAbort = () => {
          response.destroy();
          req.destroy();
        };
        request.signal?.addEventListener("abort", onAbort, { once: true });
        response.once("close", () => request.signal?.removeEventListener("abort", onAbort));

        const chunks: Buffer[] = [];
        let total = 0;
        let overflowed = false;
        const iter: AsyncIterator<Buffer> = response[Symbol.asyncIterator]();
        while (true) {
          const step = await iter.next();
          if (step.done) break;
          const chunk = step.value;
          total += chunk.length;
          chunks.push(chunk);
          if (total > MAX_CACHEABLE_FILE_BYTES) {
            overflowed = true;
            break;
          }
        }
        if (overflowed) {
          // Larger than 10 MiB without Content-Length: continue draining the same iterator without destroying `response`.
          const remainder = async function* () {
            try {
              for (const c of chunks) yield c;
              while (true) {
                const step = await iter.next();
                if (step.done) break;
                yield step.value;
              }
            } finally {
              request.signal?.removeEventListener("abort", onAbort);
              if (!response.complete) {
                response.destroy();
                req.destroy();
              }
            }
          };
          return new Response(toWebBody(Readable.from(remainder())), { status: 200, headers: resHeaders });
        }
        request.signal?.removeEventListener("abort", onAbort);
        const buffer = Buffer.concat(chunks);
        const csp = resHeaders["content-security-policy"];
        const contentDisposition = resHeaders["content-disposition"];
        if (buffer.length > 0) {
          void cache.put(cacheKey, buffer, mimeType, cacheGen, { csp, contentDisposition });
        }
        return new Response(buffer, {
          status: 200,
          headers: { ...resHeaders, "content-length": String(buffer.length) },
        });
      } catch (error) {
        const errorStatus = errorField(error, "status");
        const status = typeof errorStatus === "number" ? errorStatus : 502;
        return new Response(String(errorField(error, "message") || "file error"), { status, headers: CORS_HEADERS });
      }
    }

    if (host === "fs") {
      const filePath = url.searchParams.get("path");
      if (!filePath) return new Response("missing path", { status: 400, headers: CORS_HEADERS });
      const target = getTarget();
      if (!target) return new Response("offline", { status: 503, headers: CORS_HEADERS });
      const qs = new URLSearchParams({ path: filePath });
      const kind = url.searchParams.get("kind");
      if (kind === "file" || kind === "dir") qs.set("kind", kind);
      try {
        return await streamPassthrough(target, request, `/v1/fs?${qs.toString()}`, 60_000);
      } catch (error) {
        return new Response(String(errorField(error, "message") || "fs error"), { status: 502, headers: CORS_HEADERS });
      }
    }

    if (host === "export") {
      const target = getTarget();
      if (!target) return new Response("offline", { status: 503, headers: CORS_HEADERS });
      try {
        return await streamPassthrough(target, request, `/v1/export${url.search}`, 60_000);
      } catch (error) {
        return new Response(String(errorField(error, "message") || "export error"), { status: 502, headers: CORS_HEADERS });
      }
    }

    if (host === "conversations") {
      const match = CONV_FILES_RE.exec(url.pathname);
      if (!match) return new Response("not found", { status: 404, headers: CORS_HEADERS });
      const target = getTarget();
      if (!target) return new Response("offline", { status: 503, headers: CORS_HEADERS });
      try {
        return await streamPassthrough(
          target,
          request,
          `/v1/conversations/${encodeURIComponent(decodeURIComponent(match[1] ?? ""))}/files${url.search}`,
          30_000,
        );
      } catch (error) {
        return new Response(String(errorField(error, "message") || "files list error"), { status: 502, headers: CORS_HEADERS });
      }
    }

    return new Response("not found", { status: 404, headers: CORS_HEADERS });
  };
}
