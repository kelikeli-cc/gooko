// Cached thumbnail generation (960px; a tall picture keeps a readable width instead) under `~/.gooko/files/thumbs/<aa>/<id>.<jpg|png>` (concurrency-capped via `withSipsSlot`).
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { open, stat as statAsync } from "node:fs/promises";
import { dirname } from "node:path";
import type { GookoHome } from "../home.ts";
import { isTallImage } from "../shared/file-preview.ts";
import { makeTmpFilePath, storedBlobPath, storedThumbInfo, thumbPath } from "./blobs.ts";
import { withSipsSlot } from "./semaphore.ts";
import { FILE_ID_RE, imageSize, pngHasAlpha } from "./types.ts";

const THUMB_MAX_DIM = 960;
/** A tall picture is shown cut to its top, across the whole box: what has to be sharp is its width (240 pt at 3x). */
const TALL_THUMB_WIDTH = 720;
/** What a client may have to decode for one tall thumbnail; a picture so long that it passes this gets narrower. */
const TALL_THUMB_MAX_PIXELS = 12_000_000;
const THUMB_MIN_BYTES = 120 * 1024;
const GIF_ANIMATED_LIMIT_BYTES = 10 * 1024 * 1024;
const MAX_NEGATIVE_THUMB_CACHE = 512;

const thumbJobs = new Map<string, Promise<{ readonly file: string; readonly mimeType: string } | undefined>>();
const unshrinkableThumbs = new Set<string>();

function markUnshrinkable(key: string): void {
  if (unshrinkableThumbs.size >= MAX_NEGATIVE_THUMB_CACHE) {
    const oldest = unshrinkableThumbs.values().next().value;
    if (oldest) unshrinkableThumbs.delete(oldest);
  }
  unshrinkableThumbs.add(key);
}

/**
 * How long a thumbnail's longer side is. 960 px, except for a tall picture (a long screenshot, a poster): 960 px of
 * height would leave it a sliver a hundred pixels wide, which the chat then blows up to fill its box.
 */
export function thumbMaxDim(size: { readonly width: number; readonly height: number } | undefined): number {
  if (!size || !isTallImage(size.width, size.height)) return THUMB_MAX_DIM;
  const ratio = size.height / size.width;
  const width = Math.min(size.width, TALL_THUMB_WIDTH, Math.floor(Math.sqrt(TALL_THUMB_MAX_PIXELS / ratio)));
  return Math.max(THUMB_MAX_DIM, Math.min(size.height, Math.round(width * ratio)));
}

/** Pixel size from a picture's header, without reading the rest of it. */
async function readImageSize(file: string): Promise<{ readonly width: number; readonly height: number } | undefined> {
  try {
    const handle = await open(file, "r");
    try {
      const head = Buffer.alloc(65_536);
      const { bytesRead } = await handle.read(head, 0, head.length, 0);
      return imageSize(head.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

/** A tall picture's thumbnail made before `thumbMaxDim` knew tall pictures: too narrow to show, so made again. */
async function isStaleTallThumb(file: string, maxDim: number): Promise<boolean> {
  if (maxDim <= THUMB_MAX_DIM) return false;
  const size = await readImageSize(file);
  return size !== undefined && Math.max(size.width, size.height) < maxDim * 0.9;
}

function sipsResize(from: string, to: string, format: "jpeg" | "png", maxDim: number): Promise<void> {
  const args =
    format === "jpeg"
      ? ["-Z", String(maxDim), "-s", "format", "jpeg", "-s", "formatOptions", "82", from, "--out", to]
      : ["-Z", String(maxDim), "-s", "format", "png", from, "--out", to];
  return new Promise((resolveDone, rejectDone) => {
    execFile("/usr/bin/sips", args, { timeout: 20_000 }, (error) => (error ? rejectDone(error) : resolveDone()));
  });
}

/**
 * Returns a cached thumbnail (or video poster) for `id`, generating one on demand for large raster images.
 * Small images (< 120 KiB), normal GIFs (<= 10 MiB), SVGs, and unshrinkable images cleanly fall back to the original blob.
 */
export async function resolveThumbOrOriginalAsync(
  home: Pick<GookoHome, "root">,
  id: string,
  mediaType: string,
  /** The picture's size as displayed, when the caller has it; read from the file otherwise. */
  knownSize?: { readonly width: number; readonly height: number },
  resize: typeof sipsResize = sipsResize,
): Promise<{ readonly file: string; readonly mimeType: string; readonly isThumb: boolean } | undefined> {
  if (!FILE_ID_RE.test(id)) return undefined;
  const blob = storedBlobPath(home, id);
  const raster = mediaType.startsWith("image/") && mediaType !== "image/svg+xml";
  const maxDim = blob && raster ? thumbMaxDim(knownSize ?? (await readImageSize(blob))) : THUMB_MAX_DIM;
  const cached = storedThumbInfo(home, id);
  if (cached && !(blob && (await isStaleTallThumb(cached.file, maxDim)))) return { ...cached, isThumb: true };

  if (!blob) return undefined;
  if (mediaType.startsWith("video/")) {
    // Video posters are generated at video ingest; if unavailable, there is no image thumbnail.
    return undefined;
  }
  if (!mediaType.startsWith("image/") || mediaType === "image/svg+xml") {
    return { file: blob, mimeType: mediaType, isThumb: false };
  }

  let origSize: number;
  try {
    origSize = (await statAsync(blob)).size;
  } catch {
    return undefined;
  }
  if (mediaType === "image/gif" && origSize <= GIF_ANIMATED_LIMIT_BYTES) {
    return { file: blob, mimeType: mediaType, isThumb: false };
  }
  if (origSize < THUMB_MIN_BYTES) {
    return { file: blob, mimeType: mediaType, isThumb: false };
  }

  const key = `${home.root}:${id}`;
  if (unshrinkableThumbs.has(key)) return { file: blob, mimeType: mediaType, isThumb: false };

  const preserveAlpha = mediaType === "image/png" && pngHasAlpha(blob);
  const format: "jpeg" | "png" = preserveAlpha ? "png" : "jpeg";
  const thumbExt: ".jpg" | ".png" = format === "jpeg" ? ".jpg" : ".png";
  const thumbMime = format === "jpeg" ? "image/jpeg" : "image/png";
  const outFile = thumbPath(home, id, thumbExt);

  let pending = thumbJobs.get(key);
  if (!pending) {
    pending = withSipsSlot(async () => {
      if (existsSync(outFile) && !(await isStaleTallThumb(outFile, maxDim))) return { file: outFile, mimeType: thumbMime };
      const tmp = makeTmpFilePath(home, "thumb", thumbExt);
      try {
        await resize(blob, tmp, format, maxDim);
        const thumbSize = statSync(tmp).size;
        if (thumbSize > 0 && thumbSize < origSize * 0.9) {
          mkdirSync(dirname(outFile), { recursive: true, mode: 0o700 });
          renameSync(tmp, outFile);
          return { file: outFile, mimeType: thumbMime };
        }
        rmSync(tmp, { force: true });
        markUnshrinkable(key);
        return undefined;
      } catch {
        rmSync(tmp, { force: true });
        return undefined;
      }
    }).finally(() => {
      if (thumbJobs.get(key) === pending) thumbJobs.delete(key);
    });
    thumbJobs.set(key, pending);
  }
  const generated = await pending;
  return generated ? { ...generated, isThumb: true } : { file: blob, mimeType: mediaType, isThumb: false };
}
