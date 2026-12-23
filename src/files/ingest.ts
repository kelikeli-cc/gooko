// Unified ingestion pipeline for uploads (attachments & avatars), inline Base64 externalization, and host target snapshots.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, readSync, rmSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { clientError } from "../client-errors.ts";
import type { GookoHome } from "../home.ts";
import {
  blobPath,
  commitTempFileToBlobAsync,
  ingestLocalFileToBlobAsync,
  ingestLocalFileToBlobSync,
  makeTmpFilePath,
  readHeadFromPathAsync,
  storedBlobPath,
  writeBlobBufferSync,
} from "./blobs.ts";
import { withSipsSlot } from "./semaphore.ts";
import { getStoredFile, insertFileRef, upsertFile } from "./store.ts";
import {
  AVATAR_MAX_PX,
  type FileObject,
  type FileRole,
  imageSize,
  isHeicBytes,
  MAX_AVATAR_SOURCE_BYTES,
  MAX_INLINE_PI_IMAGE_BYTES,
  MAX_UPLOAD_BYTES,
  MAX_VIDEO_BYTES,
  PI_IMAGE_MIMES,
  resolveDisplayMediaType,
  safeFileName,
  sniffMimeFromBytes,
  sniffRasterImageMime,
} from "./types.ts";
import { loadVideoKeyframeImages, type PiImageContent, processVideoBlobAsync, processVideoBlobSync } from "./video.ts";

const execFileAsync = promisify(execFile);

export async function convertHeicToJpeg(from: string, to: string): Promise<void> {
  await withSipsSlot(async () => {
    await execFileAsync("/usr/bin/sips", ["-s", "format", "jpeg", "-s", "formatOptions", "85", from, "--out", to], { timeout: 30_000 });
  });
}

async function cropSquareAvatarPng(file: string): Promise<Buffer> {
  const sips = "/usr/bin/sips";
  if (!existsSync(sips)) throw clientError("Couldn’t process this image on this computer", "这台电脑无法处理这张图片");
  return await withSipsSlot(async () => {
    const dir = await mkdtemp(join(tmpdir(), "gooko-avatar-"));
    try {
      const { stdout } = await execFileAsync(sips, ["-g", "pixelWidth", "-g", "pixelHeight", file], { timeout: 30_000 });
      const width = Number(/pixelWidth: (\d+)/.exec(stdout)?.[1]);
      const height = Number(/pixelHeight: (\d+)/.exec(stdout)?.[1]);
      if (!width || !height) throw new Error("no size");
      const side = String(Math.min(width, height));
      const out = join(dir, "avatar.png");
      await execFileAsync(sips, ["-s", "format", "png", "--cropToHeightWidth", side, side, file, "--out", out], { timeout: 30_000 });
      if (Number(side) > AVATAR_MAX_PX) await execFileAsync(sips, ["-Z", String(AVATAR_MAX_PX), out], { timeout: 30_000 });
      return await readFile(out);
    } catch {
      throw clientError("This image can’t be used as an avatar", "这张图片无法用作头像");
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });
}

function readHeadSync(filePath: string, maxBytes = 65_536): Buffer | undefined {
  let fd: number;
  try {
    fd = openSync(filePath, "r");
  } catch {
    return undefined;
  }
  try {
    const buf = Buffer.alloc(maxBytes);
    const bytesRead = readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead);
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

export interface IngestUploadOptions {
  readonly tmpPath: string;
  readonly conversationId: string;
  readonly name: string;
  readonly purpose: "attachment" | "avatar";
  readonly convertHeic?: (from: string, to: string) => Promise<void>;
  readonly cropAvatar?: (from: string) => Promise<Buffer>;
}

/**
 * Ingests a streamed temporary upload file into `~/.gooko/files/` and SQLite `files` + `file_refs` (`__staged__`).
 * Always consumes (moves or removes) `tmpPath`.
 */
export async function ingestUploadedTempFile(home: Pick<GookoHome, "root">, db: DatabaseSync, options: IngestUploadOptions): Promise<FileObject> {
  let workingPath = options.tmpPath;
  let displayName = safeFileName(options.name);
  const purpose = options.purpose;
  const now = Date.now();

  try {
    const st = statSync(workingPath);
    if (!st.isFile() || st.size === 0) throw clientError("File is empty", "文件内容为空");
    const head = await readHeadFromPathAsync(workingPath, 65_536);
    const sniffedInitial = sniffMimeFromBytes(head);

    if (purpose === "avatar") {
      if (st.size > MAX_AVATAR_SOURCE_BYTES) throw clientError("The image is empty or larger than 30 MB", "图片为空或超过 30 MB");
      // Strictly require magic-byte proof of raster image or HEIC (never trust filename extension alone).
      if (!sniffRasterImageMime(head) && !isHeicBytes(head)) {
        throw clientError("Choose a PNG, JPEG, HEIC or WebP picture", "请选 PNG、JPEG、HEIC 或 WebP 图片");
      }
      const fitsPng = (buf: Buffer) => {
        const dims = imageSize(buf);
        return dims && dims.width === dims.height && dims.width <= AVATAR_MAX_PX && sniffRasterImageMime(buf) === "image/png" ? dims : undefined;
      };
      const raw = await readFile(workingPath);
      const png = fitsPng(raw) ? raw : await (options.cropAvatar ?? cropSquareAvatarPng)(workingPath);
      const dims = fitsPng(png);
      if (!dims) throw clientError("This image can’t be used as an avatar", "这张图片无法用作头像");
      const blob = writeBlobBufferSync(home, png);
      upsertFile(db, {
        id: blob.id,
        sniffedType: "image/png",
        size: blob.size,
        width: dims.width,
        height: dims.height,
        createdAt: now,
      });
      insertFileRef(db, {
        fileId: blob.id,
        conversationId: options.conversationId,
        entryId: "__staged__",
        role: "avatar",
        name: "avatar.png",
        mediaType: "image/png",
        createdAt: now,
      });
      return { id: blob.id, name: "avatar.png", mediaType: "image/png", size: blob.size, width: dims.width, height: dims.height };
    }

    // Attachment upload: only invoke HEIC conversion when magic bytes confirm HEIC/HEIF.
    let heicFailed = false;
    if (isHeicBytes(head)) {
      const convertedPath = makeTmpFilePath(home, "heic", ".jpg");
      try {
        await (options.convertHeic ?? convertHeicToJpeg)(workingPath, convertedPath);
        const convertedStat = statSync(convertedPath);
        if (convertedStat.isFile() && convertedStat.size > 0) {
          rmSync(workingPath, { force: true });
          workingPath = convertedPath;
          displayName = `${displayName.replace(/\.hei[cf]$/i, "")}.jpg`;
        } else {
          rmSync(convertedPath, { force: true });
          heicFailed = true;
        }
      } catch {
        rmSync(convertedPath, { force: true });
        heicFailed = true;
      }
    }

    // Only grant the 200 MB video size budget when magic bytes actually confirm a video container.
    const isSniffedVideo = Boolean(sniffedInitial?.startsWith("video/"));
    const limit = isSniffedVideo ? MAX_VIDEO_BYTES : MAX_UPLOAD_BYTES;
    const blob = await commitTempFileToBlobAsync(home, workingPath, limit);
    workingPath = "";
    if (!blob) {
      const mb = Math.round(limit / (1024 * 1024));
      throw clientError(`Files cannot be larger than ${mb} MB`, `文件不能超过 ${mb} MB`);
    }

    const sniffed = heicFailed ? null : (sniffMimeFromBytes(blob.head) ?? null);
    const mediaType = heicFailed ? "application/octet-stream" : resolveDisplayMediaType(sniffed, displayName);
    const existing = getStoredFile(db, blob.id);

    let width = existing?.width ?? undefined;
    let height = existing?.height ?? undefined;
    let durationMs = existing?.durationMs ?? undefined;
    let frames = existing?.frames ?? undefined;

    if (sniffed?.startsWith("video/")) {
      if (!existing?.frames?.length || !existing.durationMs) {
        const meta = await processVideoBlobAsync(home, blob.id, mediaType, {
          extractFrames: true,
          existingDurationMs: existing?.durationMs,
          existingFrames: existing?.frames,
        });
        durationMs = meta.durationMs ?? durationMs;
        width = meta.width ?? width;
        height = meta.height ?? height;
        frames = meta.frames ?? frames;
      }
    } else if (mediaType.startsWith("image/") && mediaType !== "image/svg+xml" && (!width || !height)) {
      const dims = imageSize(blob.head);
      if (dims) {
        width = dims.width;
        height = dims.height;
      }
    }

    upsertFile(db, {
      id: blob.id,
      sniffedType: sniffed,
      size: blob.size,
      width: width ?? null,
      height: height ?? null,
      durationMs: durationMs ?? null,
      frames: frames ?? null,
      createdAt: now,
    });
    insertFileRef(db, {
      fileId: blob.id,
      conversationId: options.conversationId,
      entryId: "__staged__",
      role: "upload",
      name: displayName,
      mediaType,
      createdAt: now,
    });

    return {
      id: blob.id,
      name: displayName,
      mediaType,
      size: blob.size,
      ...(width && height ? { width, height } : {}),
      ...(durationMs ? { durationMs } : {}),
      ...(frames?.length ? { frames } : {}),
    };
  } finally {
    if (workingPath) rmSync(workingPath, { force: true });
  }
}

export interface ExternalizedEntryImage {
  readonly index: number;
  readonly file: FileObject;
  readonly bytes: number;
  readonly created: boolean;
}

/**
 * Extracts inline Base64 image blocks from a session entry into `~/.gooko/files/blobs/` and replaces each block
 * with `{ type: "image", mimeType, fileId, width?, height? }` (or `{ omitted: true }` if bytes are not a valid image).
 */
export function externalizeEntryImages<T>(
  home: Pick<GookoHome, "root">,
  entry: T,
  options?: { readonly dryRun?: boolean },
): { readonly entry: T; readonly images: readonly ExternalizedEntryImage[]; readonly omitted: number; readonly changed: boolean } {
  const rec = entry as { type?: unknown; message?: { content?: unknown } } | null;
  if (rec?.type !== "message" || !rec.message || !Array.isArray(rec.message.content)) {
    return { entry, images: [], omitted: 0, changed: false };
  }
  const content = rec.message.content as unknown[];
  const images: ExternalizedEntryImage[] = [];
  let omitted = 0;
  let changed = false;
  const nextContent = content.map((block, index) => {
    if (!block || typeof block !== "object") return block;
    const obj = block as Record<string, unknown>;
    if (obj.type !== "image" || typeof obj.data !== "string" || obj.data.length === 0) return block;
    const raw = Buffer.from(obj.data, "base64");
    const mediaType = sniffRasterImageMime(raw);
    changed = true;
    if (!mediaType) {
      omitted += 1;
      return {
        type: "image",
        ...(typeof obj.mimeType === "string" ? { mimeType: obj.mimeType } : {}),
        omitted: true,
      };
    }
    const dims = imageSize(raw);
    let id: string;
    let created: boolean;
    if (options?.dryRun) {
      id = createHash("sha256").update(raw).digest("hex");
      created = !existsSync(blobPath(home, id));
    } else {
      const written = writeBlobBufferSync(home, raw);
      id = written.id;
      created = written.created;
    }
    const ext = mediaType === "image/jpeg" ? ".jpg" : `.${mediaType.split("/")[1] ?? "bin"}`;
    const file: FileObject = {
      id,
      name: `image-${index}${ext}`,
      mediaType,
      size: raw.length,
      ...(dims ?? {}),
    };
    images.push({ index, file, bytes: raw.length, created });
    return {
      type: "image",
      mimeType: mediaType,
      fileId: id,
      ...(dims ?? {}),
    };
  });
  if (!changed) return { entry, images: [], omitted: 0, changed: false };
  const cloned = { ...rec, message: { ...rec.message, content: nextContent } } as T;
  return { entry: cloned, images, omitted, changed: true };
}

/** Loads a CAS-stored uploaded image or video keyframes for Pi's multimodal `images` input. */
export function loadPiImagesForFiles(home: Pick<GookoHome, "root">, files: readonly FileObject[]): PiImageContent[] {
  const out: PiImageContent[] = [];
  for (const file of files) {
    if (file.mediaType.startsWith("video/") && file.frames?.length) {
      out.push(...loadVideoKeyframeImages(home, file.id, file.frames));
      continue;
    }
    if (!file.mediaType.startsWith("image/") || file.size > MAX_INLINE_PI_IMAGE_BYTES) continue;
    const path = storedBlobPath(home, file.id);
    if (!path) continue;
    try {
      const raw = readFileSync(path);
      if (raw.length === 0 || raw.length > MAX_INLINE_PI_IMAGE_BYTES) continue;
      const detected = sniffRasterImageMime(raw);
      if (!detected || !PI_IMAGE_MIMES.has(detected)) continue;
      out.push({ type: "image", data: raw.toString("base64"), mimeType: detected });
    } catch {
      // ignore missing/unreadable blob
    }
  }
  return out;
}

export interface ArchiveHostResult {
  readonly file?: FileObject;
  readonly bytes: number;
  readonly deferred?: boolean;
  /** True when the file exists on disk but is ineligible for the requested role (should not be retried). */
  readonly rejected?: boolean;
}

function isRoleEligible(role: Extract<FileRole, "markdown_media" | "markdown_file" | "tool_path">, sniffedType: string | null, name: string): boolean {
  if (role === "markdown_media") {
    return Boolean(sniffedType?.startsWith("image/") || sniffedType?.startsWith("video/")) || (!sniffedType && extname(name).toLowerCase() === ".svg");
  }
  if (role === "tool_path") {
    return Boolean(sniffedType?.startsWith("image/"));
  }
  return true;
}

/** Archives an already-resolved host file into CAS + SQLite `files` (sync bounded path for live projection). */
export function archiveHostFileSync(
  home: Pick<GookoHome, "root">,
  db: DatabaseSync,
  real: string,
  role: Extract<FileRole, "markdown_media" | "markdown_file" | "tool_path">,
  maxInlineBytes?: number,
): ArchiveHostResult {
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(real);
  } catch {
    return { bytes: 0 };
  }
  if (!st.isFile() || st.size === 0) return { bytes: 0 };

  // Pre-sniff header BEFORE committing to CAS so role-rejected files never write orphan blobs and videos always defer in live projection.
  const name = safeFileName(basename(real));
  const preHead = readHeadSync(real, 65_536);
  if (!preHead || preHead.length === 0) return { bytes: 0 };
  const preSniffed = sniffMimeFromBytes(preHead) ?? null;
  const preMediaType = resolveDisplayMediaType(preSniffed, name);
  if (!isRoleEligible(role, preSniffed, name)) {
    return { bytes: 0, rejected: true };
  }

  const isVideo = Boolean(preSniffed?.startsWith("video/"));
  if (maxInlineBytes !== undefined) {
    if (isVideo || preMediaType.startsWith("video/")) return { bytes: 0, deferred: true };
    if (st.size > maxInlineBytes) return { bytes: 0, deferred: true };
  }

  const limit = isVideo ? MAX_VIDEO_BYTES : MAX_UPLOAD_BYTES;
  if (st.size > limit) return { bytes: 0, rejected: true };
  const blob = ingestLocalFileToBlobSync(home, real, limit);
  if (!blob) return { bytes: 0 };

  const sniffed = sniffMimeFromBytes(blob.head) ?? null;
  const mediaType = resolveDisplayMediaType(sniffed, name);
  if (!isRoleEligible(role, sniffed, name)) {
    return { bytes: blob.size, rejected: true };
  }

  let width: number | undefined;
  let height: number | undefined;
  let durationMs: number | undefined;
  if (sniffed?.startsWith("video/")) {
    const existing = getStoredFile(db, blob.id);
    if (existing?.durationMs || (existing?.width && existing.height)) {
      durationMs = existing.durationMs ?? undefined;
      width = existing.width ?? undefined;
      height = existing.height ?? undefined;
    } else {
      const meta = processVideoBlobSync(home, blob.id, mediaType);
      durationMs = meta.durationMs;
      width = meta.width;
      height = meta.height;
    }
  } else if (mediaType.startsWith("image/") && mediaType !== "image/svg+xml") {
    const dims = imageSize(blob.head);
    width = dims?.width;
    height = dims?.height;
  }

  upsertFile(db, {
    id: blob.id,
    sniffedType: sniffed,
    size: blob.size,
    width: width ?? null,
    height: height ?? null,
    durationMs: durationMs ?? null,
  });

  return {
    bytes: blob.size,
    file: {
      id: blob.id,
      name,
      mediaType,
      size: blob.size,
      ...(width && height ? { width, height } : {}),
      ...(durationMs ? { durationMs } : {}),
      sourcePath: real,
    },
  };
}

/** Async counterpart to `archiveHostFileSync` for background media scans and videos. */
export async function archiveHostFileAsync(
  home: Pick<GookoHome, "root">,
  db: DatabaseSync,
  real: string,
  role: Extract<FileRole, "markdown_media" | "markdown_file" | "tool_path">,
): Promise<ArchiveHostResult> {
  let preHead: Buffer;
  try {
    preHead = await readHeadFromPathAsync(real, 65_536);
  } catch {
    return { bytes: 0 };
  }
  if (preHead.length === 0) return { bytes: 0 };
  const name = safeFileName(basename(real));
  const preSniffed = sniffMimeFromBytes(preHead) ?? null;
  if (!isRoleEligible(role, preSniffed, name)) {
    return { bytes: 0, rejected: true };
  }

  const isVideo = Boolean(preSniffed?.startsWith("video/"));
  const limit = isVideo ? MAX_VIDEO_BYTES : MAX_UPLOAD_BYTES;
  const blob = await ingestLocalFileToBlobAsync(home, real, limit);
  if (!blob) return { bytes: 0 };

  const sniffed = sniffMimeFromBytes(blob.head) ?? null;
  const mediaType = resolveDisplayMediaType(sniffed, name);
  if (!isRoleEligible(role, sniffed, name)) {
    return { bytes: blob.size, rejected: true };
  }

  let width: number | undefined;
  let height: number | undefined;
  let durationMs: number | undefined;
  if (sniffed?.startsWith("video/")) {
    const existing = getStoredFile(db, blob.id);
    if (existing?.durationMs || (existing?.width && existing.height)) {
      durationMs = existing.durationMs ?? undefined;
      width = existing.width ?? undefined;
      height = existing.height ?? undefined;
    } else {
      const meta = await processVideoBlobAsync(home, blob.id, mediaType, { extractFrames: false });
      durationMs = meta.durationMs;
      width = meta.width;
      height = meta.height;
    }
  } else if (mediaType.startsWith("image/") && mediaType !== "image/svg+xml") {
    const dims = imageSize(blob.head);
    width = dims?.width;
    height = dims?.height;
  }

  upsertFile(db, {
    id: blob.id,
    sniffedType: sniffed,
    size: blob.size,
    width: width ?? null,
    height: height ?? null,
    durationMs: durationMs ?? null,
  });

  return {
    bytes: blob.size,
    file: {
      id: blob.id,
      name,
      mediaType,
      size: blob.size,
      ...(width && height ? { width, height } : {}),
      ...(durationMs ? { durationMs } : {}),
      sourcePath: real,
    },
  };
}
