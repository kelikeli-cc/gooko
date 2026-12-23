// Unified native binary HTTPS routes mounted on Gooko's pinned-TLS server (:4801):
// - POST     /v1/files                     : binary streaming upload into CAS (`attachment` | `avatar`)
// - GET/HEAD /v1/files/:id                 : pure immutable CAS read (`?variant=thumb`, `?disposition=inline|attachment`)
// - GET      /v1/conversations/:id/files   : keyset-paginated listing of persisted conversation files
// - GET/HEAD /v1/fs                        : live workspace file (`O_NOFOLLOW | O_NONBLOCK`) or directory listing (`?path=&kind=file|dir`)
// - GET/HEAD /v1/export                    : everything of the person's as one ZIP (`?files=0`; src/export/http.ts)
// - POST     /local/update                 : loopback updater control (0600 local secret)
import { constants, createReadStream, createWriteStream, rmSync } from "node:fs";
import { lstat as lstatAsync, open as openAsync, readdir as readdirAsync, stat as statAsync } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream";
import { mayReadPath, ownsConversation, type Principal } from "../access.ts";
import { ClientError, clientLanguage, errorText, localizer } from "../client-errors.ts";
import { handleExport } from "../export/http.ts";
import type { GookoHome } from "../home.ts";
import { checkLocalPair } from "../pairing.ts";
import type { Store } from "../store.ts";
import { makeTmpFilePath, storedBlobPath } from "./blobs.ts";
import { parseByteRange } from "./http-range.ts";
import { ingestUploadedTempFile } from "./ingest.ts";
import { queryConversationFiles, queryOwnedFileMeta, queryUserStagedStats } from "./store.ts";
import { allowedFsRoots, resolveAllowedFsPath } from "./target.ts";
import { resolveThumbOrOriginalAsync } from "./thumbs.ts";
import {
  FILE_ID_RE,
  type FileRole,
  fileMimeForPath,
  MAX_AVATAR_SOURCE_BYTES,
  MAX_UPLOAD_BYTES,
  MAX_VIDEO_BYTES,
  resolveDisplayMediaType,
  resolveDisposition,
  safeFileName,
  sniffMimeFromBytes,
  videoMimeForPath,
} from "./types.ts";

const MAX_CONCURRENT_HTTP_UPLOADS = 64;
const MAX_CONCURRENT_UPLOADS_PER_USER = 16;
const MAX_USER_STAGED_BYTES = 1024 * 1024 * 1024; // 1 GiB pending staged quota per user
const MAX_USER_STAGED_REFS = 5_000;
const UPLOAD_IDLE_TIMEOUT_MS = 60_000;
const MAX_DIR_ENTRIES = 500;
const ALLOWED_ROLES = new Set<FileRole>(["upload", "markdown_media", "markdown_file", "markdown_dir", "tool_inline", "tool_path", "avatar"]);

let activeHttpUploads = 0;
const activeUploadsByUser = new Map<string, number>();
const inFlightBytesByUser = new Map<string, number>();

export interface FilesHttpDeps {
  readonly store: Store;
  /** Direct SQLite handle for `files`/`file_refs` queries (supplied by `Store` or test harness). */
  readonly db: DatabaseSync;
  readonly homeRoot?: string;
  readonly localSecret?: string | (() => string | undefined);
  readonly updateControl?: (op: string, params: Record<string, unknown>) => unknown;
  /** Optional override for avatar/HEIC conversion in unit tests. */
  readonly convertHeic?: (from: string, to: string) => Promise<void>;
  readonly cropAvatar?: (from: string) => Promise<Buffer>;
}

function sayFor(request: IncomingMessage) {
  const header = request.headers["accept-language"];
  return localizer(clientLanguage(typeof header === "string" ? header.trim() : undefined));
}

function sendJson(response: ServerResponse, code: number, body: unknown, closeConnection = false): void {
  if (response.headersSent || response.writableEnded || response.destroyed || response.closed) return;
  response.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...(closeConnection ? { connection: "close" } : {}),
  });
  response.end(JSON.stringify(body));
}

function etagMatches(ifNoneMatch: string, etag: string): boolean {
  const trimmed = ifNoneMatch.trim();
  if (!trimmed) return false;
  if (trimmed === "*") return true;
  return trimmed.split(",").some((part) => part.trim().replace(/^W\//, "") === etag);
}

function authenticateBearer(
  deps: FilesHttpDeps,
  request: IncomingMessage,
): { ok: true; principal: Principal; deviceId: string } | { ok: false; code: number; error: string } {
  const auth = typeof request.headers.authorization === "string" ? request.headers.authorization.trim() : "";
  if (!auth.startsWith("Bearer ")) return { ok: false, code: 401, error: "unauthorized" };
  const token = auth.slice(7).trim();
  if (!token || token.length > 200) return { ok: false, code: 401, error: "unauthorized" };
  const device = deps.store.deviceByToken(token);
  const user = device && deps.store.accounts.user(device.userId);
  if (!device || !user) return { ok: false, code: 401, error: "unauthorized" };
  return { ok: true, principal: { userId: user.id, role: user.role }, deviceId: device.id };
}

function unlinkAfterClose(writer: ReturnType<typeof createWriteStream>, tmpPath: string): void {
  const remove = () => {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
  };
  if (writer.closed) {
    remove();
  } else {
    writer.once("close", remove);
    writer.destroy();
  }
}

async function streamFileResponse(
  request: IncomingMessage,
  response: ServerResponse,
  file: string,
  mimeType: string,
  etag: string,
  extra: Record<string, string> = {},
): Promise<void> {
  if (response.destroyed || response.closed || response.writableEnded) return;
  let size: number;
  try {
    size = (await statAsync(file)).size;
  } catch {
    return void sendJson(response, 404, { error: "not found" });
  }
  if (response.destroyed || response.closed || response.writableEnded) return;

  const baseHeaders: Record<string, string> = {
    "content-type": mimeType,
    "accept-ranges": "bytes",
    etag,
    "cache-control": "private, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
    ...extra,
  };
  const ifNoneMatch = typeof request.headers["if-none-match"] === "string" ? request.headers["if-none-match"] : "";
  if (etagMatches(ifNoneMatch, etag)) {
    response.writeHead(304, baseHeaders);
    response.end();
    return;
  }

  const parsedRange = parseByteRange(typeof request.headers.range === "string" ? request.headers.range : undefined, size);
  if (parsedRange === "invalid") {
    response.writeHead(416, { ...baseHeaders, "content-range": `bytes */${size}` });
    response.end();
    return;
  }

  const start = parsedRange === "none" ? 0 : parsedRange.start;
  const end = parsedRange === "none" ? Math.max(0, size - 1) : parsedRange.end;
  const contentLength = size === 0 ? 0 : end - start + 1;
  if (parsedRange === "none") {
    response.writeHead(200, { ...baseHeaders, "content-length": String(contentLength) });
  } else {
    response.writeHead(206, {
      ...baseHeaders,
      "content-range": `bytes ${start}-${end}/${size}`,
      "content-length": String(contentLength),
    });
  }
  if (request.method === "HEAD" || contentLength === 0) {
    response.end();
    return;
  }
  if (response.destroyed || response.closed || response.writableEnded) return;

  const stream = createReadStream(file, { start, end });
  pipeline(stream, response, () => {
    if (!stream.destroyed) stream.destroy();
  });
}

async function handleFileUpload(deps: FilesHttpDeps, home: GookoHome, principal: Principal, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const say = sayFor(request);
  const conversation = typeof request.headers["x-gooko-conversation"] === "string" ? request.headers["x-gooko-conversation"].trim() : "";
  const rawNameHeader = typeof request.headers["x-gooko-filename"] === "string" ? request.headers["x-gooko-filename"].trim() : "";
  const rawPurpose = typeof request.headers["x-gooko-purpose"] === "string" ? request.headers["x-gooko-purpose"].trim().toLowerCase() : "attachment";
  const purpose = rawPurpose === "avatar" ? "avatar" : rawPurpose === "attachment" || !rawPurpose ? "attachment" : undefined;

  if (!conversation || conversation.length > 200) return void sendJson(response, 400, { error: "conversation header is required" }, true);
  if (!purpose) return void sendJson(response, 400, { error: "invalid upload purpose" }, true);
  if (!ownsConversation(deps.store, principal, conversation)) {
    return void sendJson(response, 403, { error: say("Conversation not found", "找不到这个对话") }, true);
  }
  const userActive = activeUploadsByUser.get(principal.userId) ?? 0;
  if (activeHttpUploads >= MAX_CONCURRENT_HTTP_UPLOADS || userActive >= MAX_CONCURRENT_UPLOADS_PER_USER) {
    return void sendJson(response, 429, { error: say("Too many uploads at once; try again in a moment", "同时上传的文件过多，请稍后再试") }, true);
  }
  const stagedStats = queryUserStagedStats(deps.db, principal.userId);
  const inFlightBytes = inFlightBytesByUser.get(principal.userId) ?? 0;
  if (stagedStats.bytes + inFlightBytes >= MAX_USER_STAGED_BYTES || stagedStats.count >= MAX_USER_STAGED_REFS) {
    return void sendJson(response, 429, { error: say("Too many pending uploads; try again later", "待发送的上传文件过多，请稍后再试") }, true);
  }

  let decodedName = "attachment";
  if (rawNameHeader) {
    try {
      decodedName = decodeURIComponent(rawNameHeader);
    } catch {
      decodedName = rawNameHeader;
    }
  }
  const cleanName = safeFileName(decodedName);
  const rawContentType = typeof request.headers["content-type"] === "string" ? request.headers["content-type"].split(";")[0]!.trim().toLowerCase() : "";
  const limit =
    purpose === "avatar" ? MAX_AVATAR_SOURCE_BYTES : videoMimeForPath(cleanName) || rawContentType.startsWith("video/") ? MAX_VIDEO_BYTES : MAX_UPLOAD_BYTES;
  const tooLarge = () => {
    const mb = Math.round(limit / (1024 * 1024));
    return say(`Files cannot be larger than ${mb} MB`, `文件不能超过 ${mb} MB`);
  };
  const declaredLen = Number(request.headers["content-length"]);
  if (Number.isFinite(declaredLen) && declaredLen > limit) {
    sendJson(response, 413, { error: tooLarge() }, true);
    response.once("finish", () => request.destroy());
    return;
  }
  const reservedBytes = Number.isFinite(declaredLen) && declaredLen > 0 ? declaredLen : 0;
  if (stagedStats.bytes + inFlightBytes + reservedBytes > MAX_USER_STAGED_BYTES) {
    return void sendJson(response, 429, { error: say("Too many pending uploads; try again later", "待发送的上传文件过多，请稍后再试") }, true);
  }

  activeHttpUploads += 1;
  activeUploadsByUser.set(principal.userId, userActive + 1);
  let trackedInFlight = reservedBytes;
  if (trackedInFlight > 0) {
    inFlightBytesByUser.set(principal.userId, inFlightBytes + trackedInFlight);
  }
  let tmpPath: string | undefined;
  let writer: ReturnType<typeof createWriteStream> | undefined;
  let aborted = false;

  const fail = (code: number, message: string, closeConn = true) => {
    if (aborted) return;
    aborted = true;
    if (writer && tmpPath) unlinkAfterClose(writer, tmpPath);
    else if (tmpPath) rmSync(tmpPath, { force: true });
    sendJson(response, code, { error: message }, closeConn);
    if (closeConn) response.once("finish", () => request.destroy());
  };

  try {
    tmpPath = makeTmpFilePath(home, "upload");
    writer = createWriteStream(tmpPath, { mode: 0o600 });
    let bytes = 0;
    try {
      await new Promise<void>((resolveWrite, rejectWrite) => {
        const w = writer!;
        let settled = false;
        let idleTimer: NodeJS.Timeout | undefined;
        const resetIdle = () => {
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(() => {
            if (settled) return;
            fail(408, say("The upload timed out", "上传超时"), true);
            done(new Error("timeout"));
          }, UPLOAD_IDLE_TIMEOUT_MS);
          idleTimer.unref();
        };
        const cleanupListeners = () => {
          if (idleTimer) clearTimeout(idleTimer);
          request.off("aborted", onAbort);
          request.off("close", onClose);
          request.off("error", onError);
          request.off("data", onData);
          request.off("end", onEnd);
          w.off("error", onError);
        };
        const done = (err?: Error) => {
          if (settled) return;
          settled = true;
          cleanupListeners();
          if (err) rejectWrite(err);
          else resolveWrite();
        };
        const onAbort = () => {
          aborted = true;
          unlinkAfterClose(w, tmpPath!);
          done(new Error("aborted"));
        };
        const onClose = () => {
          // On Node 18+, abrupt client disconnect may emit `close` without `aborted` when `!request.complete`.
          if (!request.complete && !aborted) {
            aborted = true;
            unlinkAfterClose(w, tmpPath!);
            done(new Error("closed"));
          }
        };
        const onError = (err: Error) => done(err);
        const onData = (chunk: Buffer) => {
          if (aborted || settled) return;
          resetIdle();
          bytes += chunk.length;
          if (bytes > trackedInFlight) {
            const delta = bytes - trackedInFlight;
            trackedInFlight = bytes;
            inFlightBytesByUser.set(principal.userId, (inFlightBytesByUser.get(principal.userId) ?? 0) + delta);
          }
          if (bytes > limit) {
            fail(413, tooLarge(), true);
            request.pause();
            done(new Error("too_large"));
            return;
          }
          if (stagedStats.bytes + (inFlightBytesByUser.get(principal.userId) ?? 0) > MAX_USER_STAGED_BYTES) {
            fail(429, say("Too many pending uploads; try again later", "待发送的上传文件过多，请稍后再试"), true);
            request.pause();
            done(new Error("quota"));
            return;
          }
          if (!w.write(chunk)) {
            request.pause();
            w.once("drain", () => {
              if (!aborted && !settled) request.resume();
            });
          }
        };
        const onEnd = () => {
          if (aborted || settled) return;
          if (idleTimer) clearTimeout(idleTimer);
          w.end(() => done());
        };

        resetIdle();
        request.on("aborted", onAbort);
        request.on("close", onClose);
        request.on("error", onError);
        w.on("error", onError);
        request.on("data", onData);
        request.on("end", onEnd);
      });
    } catch {
      if (!aborted) fail(500, say("The upload failed", "上传失败"), true);
      return;
    }

    const stagedPath = tmpPath;
    tmpPath = undefined;
    writer = undefined;
    const file = await ingestUploadedTempFile(home, deps.db, {
      tmpPath: stagedPath,
      conversationId: conversation,
      name: cleanName,
      purpose,
      convertHeic: deps.convertHeic,
      cropAvatar: deps.cropAvatar,
    });
    sendJson(response, 200, { file });
  } catch (error) {
    if (writer && tmpPath) unlinkAfterClose(writer, tmpPath);
    else if (tmpPath) rmSync(tmpPath, { force: true });
    const isTooLarge = error instanceof ClientError && /cannot be larger than|larger than 30 MB/i.test(error.message);
    const status = isTooLarge ? 413 : error instanceof ClientError ? 400 : 500;
    sendJson(response, status, { error: error instanceof Error ? errorText(error, say.language) : say("The upload failed", "上传失败") }, true);
  } finally {
    activeHttpUploads = Math.max(0, activeHttpUploads - 1);
    const remainingUser = (activeUploadsByUser.get(principal.userId) ?? 1) - 1;
    if (remainingUser <= 0) activeUploadsByUser.delete(principal.userId);
    else activeUploadsByUser.set(principal.userId, remainingUser);
    if (trackedInFlight > 0) {
      const remBytes = (inFlightBytesByUser.get(principal.userId) ?? trackedInFlight) - trackedInFlight;
      if (remBytes <= 0) inFlightBytesByUser.delete(principal.userId);
      else inFlightBytesByUser.set(principal.userId, remBytes);
    }
  }
}

async function handleGetFileById(
  deps: FilesHttpDeps,
  home: GookoHome,
  principal: Principal,
  id: string,
  url: URL,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const say = sayFor(request);
  if (!FILE_ID_RE.test(id)) return void sendJson(response, 400, { error: say("Invalid file ID", "无效的文件 ID") });

  const owned = queryOwnedFileMeta(deps.db, principal.userId, id);
  if (!owned) return void sendJson(response, 404, { error: say("Not found", "未找到") });

  const variant = url.searchParams.get("variant");
  const requestedDisposition = url.searchParams.get("disposition");

  let targetPath: string;
  let serveMime: string;
  let etag: string;

  if (variant === "thumb") {
    const { width, height } = owned.file;
    const thumb = await resolveThumbOrOriginalAsync(home, id, owned.mediaType, width && height ? { width, height } : undefined);
    if (response.destroyed || response.closed || response.writableEnded) return;
    if (!thumb) return void sendJson(response, 404, { error: say("Not found", "未找到") });
    targetPath = thumb.file;
    serveMime = thumb.mimeType;
    etag = thumb.isThumb ? `"${id}-thumb"` : `"${id}"`;
  } else {
    const blob = storedBlobPath(home, id);
    if (!blob) return void sendJson(response, 404, { error: say("Not found", "未找到") });
    targetPath = blob;
    serveMime = owned.mediaType;
    etag = `"${id}"`;
  }

  const effectiveDisposition = variant === "thumb" && !requestedDisposition ? "inline" : requestedDisposition;
  const { contentDisposition, csp } = resolveDisposition(serveMime, owned.name, effectiveDisposition);
  const extra: Record<string, string> = {
    "content-disposition": contentDisposition,
    ...(csp ? { "content-security-policy": csp } : {}),
  };
  await streamFileResponse(request, response, targetPath, serveMime, etag, extra);
}

function handleListConversationFiles(
  deps: FilesHttpDeps,
  principal: Principal,
  conversationId: string,
  url: URL,
  request: IncomingMessage,
  response: ServerResponse,
): void {
  const say = sayFor(request);
  if (!ownsConversation(deps.store, principal, conversationId)) {
    return void sendJson(response, 404, { error: say("Conversation not found", "找不到这个对话") });
  }
  const roleParam = url.searchParams.get("role");
  let role: FileRole | undefined;
  if (roleParam) {
    if (!ALLOWED_ROLES.has(roleParam as FileRole)) {
      return void sendJson(response, 400, { error: "invalid role filter" });
    }
    role = roleParam as FileRole;
  }
  const limitRaw = url.searchParams.get("limit");
  const limit = limitRaw ? Number(limitRaw) : undefined;
  const cursor = url.searchParams.get("cursor") ?? undefined;
  try {
    const page = queryConversationFiles(deps.db, conversationId, {
      role,
      limit: limit && Number.isFinite(limit) ? Math.floor(limit) : undefined,
      cursor,
    });
    sendJson(response, 200, page);
  } catch (error) {
    const status = error instanceof ClientError ? 400 : 500;
    sendJson(response, status, { error: error instanceof Error ? errorText(error, say.language) : "invalid query" });
  }
}

/**
 * Serves a live workspace file:
 * 1. Canonicalizes via `resolveAllowedFsPath` FIRST (avoiding `FILE://` parser differentials & symlink TOCTOU).
 * 2. Authorizes `mayReadPath` on the canonical `real` path.
 * 3. Opens with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` so symlinks fail with `ELOOP` and FIFOs never stall libuv threads.
 */
async function handleFsFile(
  deps: FilesHttpDeps,
  home: GookoHome,
  principal: Principal,
  rawPath: string,
  url: URL,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const say = sayFor(request);
  const real = resolveAllowedFsPath(home, rawPath, allowedFsRoots(home, deps.store));
  if (!real || !mayReadPath(deps.store, home.root, principal.userId, real)) {
    return void sendJson(response, 404, { error: say("This file doesn’t exist or isn’t in an allowed location", "该文件不存在，或不在允许访问的范围内") });
  }

  let handle: Awaited<ReturnType<typeof openAsync>> | undefined;
  try {
    handle = await openAsync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = await handle.stat();
    if (!st.isFile()) {
      await handle.close();
      handle = undefined;
      return void sendJson(response, 400, { error: say("Not a file", "目标不是文件") });
    }
    const size = st.size;
    const headBuf = Buffer.alloc(Math.min(size, 4096));
    let headRead = 0;
    if (headBuf.length > 0) {
      const { bytesRead } = await handle.read(headBuf, 0, headBuf.length, 0);
      headRead = bytesRead;
    }
    if (response.destroyed || response.closed || response.writableEnded) {
      await handle.close();
      handle = undefined;
      return;
    }

    const sniffed = sniffMimeFromBytes(headBuf.subarray(0, headRead)) ?? null;
    const name = basename(real);
    const mediaType = resolveDisplayMediaType(sniffed, name);
    const { contentDisposition, csp } = resolveDisposition(mediaType, name, url.searchParams.get("disposition"));
    const etag = `"${size}-${Math.round(st.mtimeMs)}"`;
    const baseHeaders: Record<string, string> = {
      "content-type": mediaType,
      "accept-ranges": "bytes",
      etag,
      "cache-control": "private, no-cache",
      "x-content-type-options": "nosniff",
      "content-disposition": contentDisposition,
      "x-gooko-path": encodeURIComponent(real),
      ...(csp ? { "content-security-policy": csp } : {}),
    };

    const ifNoneMatch = typeof request.headers["if-none-match"] === "string" ? request.headers["if-none-match"] : "";
    if (etagMatches(ifNoneMatch, etag)) {
      await handle.close();
      handle = undefined;
      response.writeHead(304, baseHeaders);
      response.end();
      return;
    }

    const parsedRange = parseByteRange(typeof request.headers.range === "string" ? request.headers.range : undefined, size);
    if (parsedRange === "invalid") {
      await handle.close();
      handle = undefined;
      response.writeHead(416, { ...baseHeaders, "content-range": `bytes */${size}` });
      response.end();
      return;
    }

    const start = parsedRange === "none" ? 0 : parsedRange.start;
    const end = parsedRange === "none" ? Math.max(0, size - 1) : parsedRange.end;
    const contentLength = size === 0 ? 0 : end - start + 1;
    if (parsedRange === "none") {
      response.writeHead(200, { ...baseHeaders, "content-length": String(contentLength) });
    } else {
      response.writeHead(206, {
        ...baseHeaders,
        "content-range": `bytes ${start}-${end}/${size}`,
        "content-length": String(contentLength),
      });
    }
    if (request.method === "HEAD" || contentLength === 0) {
      await handle.close();
      handle = undefined;
      response.end();
      return;
    }

    const stream = handle.createReadStream({ start, end, autoClose: true });
    handle = undefined;
    pipeline(stream, response, () => {
      if (!stream.destroyed) stream.destroy();
    });
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined);
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ELOOP" || code === "EACCES" || code === "ENOTDIR" || code === "ENXIO") {
      return void sendJson(response, 404, { error: say("File not found", "找不到这个文件") });
    }
    throw error;
  }
}

async function handleFsDir(
  deps: FilesHttpDeps,
  home: GookoHome,
  principal: Principal,
  rawPath: string,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const say = sayFor(request);
  const real = resolveAllowedFsPath(home, rawPath, allowedFsRoots(home, deps.store));
  if (!real || !mayReadPath(deps.store, home.root, principal.userId, real)) {
    return void sendJson(response, 404, {
      error: say("This folder doesn’t exist or isn’t in an allowed location", "该文件夹不存在，或不在允许访问的范围内"),
    });
  }
  let st: Awaited<ReturnType<typeof lstatAsync>>;
  try {
    st = await lstatAsync(real);
  } catch {
    return void sendJson(response, 404, { error: say("Folder not found", "找不到这个文件夹") });
  }
  if (!st.isDirectory() || st.isSymbolicLink()) return void sendJson(response, 400, { error: say("Not a folder", "目标不是目录") });

  const dirents = await readdirAsync(real, { withFileTypes: true });
  const hasUnknownType = dirents.some(
    (d) => !d.isFile() && !d.isDirectory() && !d.isSymbolicLink() && !d.isFIFO() && !d.isSocket() && !d.isCharacterDevice() && !d.isBlockDevice(),
  );
  const CONCURRENCY = 32;

  type DirEntry = {
    readonly name: string;
    readonly kind: "file" | "dir";
    readonly size: number;
    readonly mtimeMs: number;
    readonly mediaType: string;
  };

  if (hasUnknownType) {
    const all: (DirEntry | null)[] = new Array(dirents.length).fill(null);
    let idxCursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, dirents.length) }, async () => {
        for (;;) {
          const idx = idxCursor++;
          if (idx >= dirents.length) return;
          const name = dirents[idx]!.name;
          try {
            const child = await lstatAsync(join(real, name));
            if (!child.isFile() && !child.isDirectory()) {
              all[idx] = null;
              continue;
            }
            const isDir = child.isDirectory();
            all[idx] = {
              name,
              kind: isDir ? "dir" : "file",
              size: isDir ? 0 : child.size,
              mtimeMs: Math.round(child.mtimeMs),
              mediaType: isDir ? "inode/directory" : fileMimeForPath(name),
            };
          } catch {
            all[idx] = null;
          }
        }
      }),
    );
    const list = all.filter((e) => e !== null).sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1));
    const truncated = list.length > MAX_DIR_ENTRIES;
    sendJson(response, 200, { path: real, entries: truncated ? list.slice(0, MAX_DIR_ENTRIES) : list, truncated });
    return;
  }

  const rawItems = dirents
    .filter((d) => d.isFile() || d.isDirectory())
    .map((d) => ({
      name: d.name,
      kind: (d.isDirectory() ? "dir" : "file") as "dir" | "file",
    }));
  rawItems.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1));
  const truncated = rawItems.length > MAX_DIR_ENTRIES;
  const kept = truncated ? rawItems.slice(0, MAX_DIR_ENTRIES) : rawItems;
  const entries: (DirEntry | null)[] = new Array(kept.length).fill(null);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, kept.length) }, async () => {
      for (;;) {
        const idx = cursor++;
        if (idx >= kept.length) return;
        const item = kept[idx]!;
        try {
          const child = await lstatAsync(join(real, item.name));
          if (!child.isFile() && !child.isDirectory()) {
            entries[idx] = null;
            continue;
          }
          const isDir = child.isDirectory();
          entries[idx] = {
            name: item.name,
            kind: isDir ? "dir" : "file",
            size: isDir ? 0 : child.size,
            mtimeMs: Math.round(child.mtimeMs),
            mediaType: isDir ? "inode/directory" : fileMimeForPath(item.name),
          };
        } catch {
          entries[idx] = null;
        }
      }
    }),
  );
  sendJson(response, 200, { path: real, entries: entries.filter((e) => e !== null), truncated });
}

function handleLocalUpdate(deps: FilesHttpDeps, request: IncomingMessage, response: ServerResponse): void {
  const forwarded = Boolean(request.headers["x-forwarded-for"] || request.headers.forwarded);
  if (request.method !== "POST" || !deps.updateControl) return void sendJson(response, 404, { error: "not found" });
  const chunks: Buffer[] = [];
  let size = 0;
  request.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > 65_536) request.destroy();
    else chunks.push(chunk);
  });
  request.on("end", () => {
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      const expected = typeof deps.localSecret === "function" ? deps.localSecret() : deps.localSecret;
      const secret = typeof body.secret === "string" ? body.secret : "";
      if (forwarded || !checkLocalPair(request.socket.remoteAddress, secret, expected)) return void sendJson(response, 403, { error: "forbidden" });
      sendJson(response, 200, deps.updateControl?.(String(body.op ?? ""), body) ?? {});
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
  });
}

const CONV_FILES_ROUTE_RE = /^\/v1\/conversations\/([^/]+)\/files$/;

/** Handles all HTTPS requests on Gooko's :4801 server (`/v1/files`, `/v1/files/:id`, `/v1/conversations/:id/files`, `/v1/fs`, `/local/update`). */
export function handleFilesHttpRequest(deps: FilesHttpDeps, request: IncomingMessage, response: ServerResponse): void {
  let url: URL;
  try {
    url = new URL(request.url ?? "/", "https://localhost");
  } catch {
    return void sendJson(response, 400, { error: "invalid url" });
  }

  if (url.pathname === "/local/update") {
    handleLocalUpdate(deps, request, response);
    return;
  }

  const say = sayFor(request);
  if (!deps.homeRoot) return void sendJson(response, 404, { error: say("Not found", "未找到") });
  const home: GookoHome = { root: deps.homeRoot, piDir: join(deps.homeRoot, "pi"), sessionsDir: join(deps.homeRoot, "sessions") };

  const auth = authenticateBearer(deps, request);
  if (!auth.ok) return void sendJson(response, auth.code, { error: auth.error });

  if (url.pathname === "/v1/files" && request.method === "POST") {
    void handleFileUpload(deps, home, auth.principal, request, response).catch((error) => {
      sendJson(response, 500, { error: error instanceof Error ? errorText(error, say.language) : say("The upload failed", "上传失败") }, true);
    });
    return;
  }

  if ((request.method === "GET" || request.method === "HEAD") && url.pathname.startsWith("/v1/files/")) {
    const id = url.pathname.slice("/v1/files/".length);
    void handleGetFileById(deps, home, auth.principal, id, url, request, response).catch(() => {
      sendJson(response, 500, { error: say("Couldn’t read the file", "无法读取文件") });
    });
    return;
  }

  const convMatch = request.method === "GET" ? CONV_FILES_ROUTE_RE.exec(url.pathname) : null;
  if (convMatch) {
    let conversationId: string;
    try {
      conversationId = decodeURIComponent(convMatch[1]!);
    } catch {
      return void sendJson(response, 400, { error: "invalid conversation id" });
    }
    handleListConversationFiles(deps, auth.principal, conversationId, url, request, response);
    return;
  }

  if ((request.method === "GET" || request.method === "HEAD") && url.pathname === "/v1/export") {
    const { principal, deviceId } = auth;
    const withFiles = url.searchParams.get("files") !== "0";
    void handleExport({ home, store: deps.store, userId: principal.userId, deviceId, withFiles, say }, request, response);
    return;
  }

  if ((request.method === "GET" || request.method === "HEAD") && url.pathname === "/v1/fs") {
    const rawPath = url.searchParams.get("path");
    if (!rawPath) return void sendJson(response, 400, { error: say("Path is required", "缺少路径参数") });
    const kind = url.searchParams.get("kind");
    if (kind === "dir") {
      if (request.method !== "GET") return void sendJson(response, 405, { error: "method not allowed" });
      void handleFsDir(deps, home, auth.principal, rawPath, request, response).catch(() => {
        sendJson(response, 500, { error: say("Couldn’t list the folder", "无法读取文件夹") });
      });
      return;
    }
    void handleFsFile(deps, home, auth.principal, rawPath, url, request, response).catch(() => {
      sendJson(response, 500, { error: say("Couldn’t read the file", "无法读取文件") });
    });
    return;
  }

  sendJson(response, 404, { error: say("Not found", "未找到") });
}
