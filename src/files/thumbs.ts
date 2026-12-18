// Cached 960px thumbnail generation under `~/.gooko/files/thumbs/<aa>/<id>.<jpg|png>` (concurrency-capped via `withSipsSlot`).
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { stat as statAsync } from "node:fs/promises";
import { dirname } from "node:path";
import type { GookoHome } from "../home.ts";
import { makeTmpFilePath, storedBlobPath, storedThumbInfo, thumbPath } from "./blobs.ts";
import { withSipsSlot } from "./semaphore.ts";
import { FILE_ID_RE, pngHasAlpha } from "./types.ts";

const THUMB_MAX_DIM = 960;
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

function sipsResize(from: string, to: string, format: "jpeg" | "png"): Promise<void> {
  const args =
    format === "jpeg"
      ? ["-Z", String(THUMB_MAX_DIM), "-s", "format", "jpeg", "-s", "formatOptions", "82", from, "--out", to]
      : ["-Z", String(THUMB_MAX_DIM), "-s", "format", "png", from, "--out", to];
  return new Promise((resolveDone, rejectDone) => {
    execFile("/usr/bin/sips", args, { timeout: 20_000 }, (error) => (error ? rejectDone(error) : resolveDone()));
  });
}

/**
 * Returns a cached thumbnail (or video poster) for `id`, generating a 960px thumbnail on demand for large raster images.
 * Small images (< 120 KiB), normal GIFs (<= 10 MiB), SVGs, and unshrinkable images cleanly fall back to the original blob.
 */
export async function resolveThumbOrOriginalAsync(
  home: Pick<GookoHome, "root">,
  id: string,
  mediaType: string,
): Promise<{ readonly file: string; readonly mimeType: string; readonly isThumb: boolean } | undefined> {
  if (!FILE_ID_RE.test(id)) return undefined;
  const cached = storedThumbInfo(home, id);
  if (cached) return { ...cached, isThumb: true };

  const blob = storedBlobPath(home, id);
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
  if (existsSync(outFile)) return { file: outFile, mimeType: thumbMime, isThumb: true };

  let pending = thumbJobs.get(key);
  if (!pending) {
    pending = withSipsSlot(async () => {
      if (existsSync(outFile)) return { file: outFile, mimeType: thumbMime };
      const tmp = makeTmpFilePath(home, "thumb", thumbExt);
      try {
        await sipsResize(blob, tmp, format);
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
