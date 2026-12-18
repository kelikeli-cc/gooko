// Video probing, poster generation (`thumbs/<aa>/<id>.jpg`), and keyframe extraction (`frames/<aa>/<id>/<ms>.jpg`),
// strictly bounded by `withFfmpegSlot`, per-id dedup, atomic temp+rename writes, and `-protocol_whitelist file` container pinning.
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { GookoHome } from "../home.ts";
import { framesDir, makeTmpFilePath, storedBlobPath, thumbPath } from "./blobs.ts";
import { withFfmpegSlot } from "./semaphore.ts";
import { FILE_ID_RE, imageSize, MAX_INLINE_PI_IMAGE_BYTES } from "./types.ts";

const MAX_FRAMES = 8;
const POSTER_SCALE = "scale='min(960,iw)':'min(960,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2";
const FRAME_SCALE = "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2";
const videoJobs = new Map<string, Promise<VideoProbeMeta>>();

export interface VideoProbeMeta {
  readonly durationMs?: number;
  readonly width?: number;
  readonly height?: number;
  readonly frames?: readonly number[];
}

/** Container format pinned from `mediaType`; `file:` prefix prevents colons in `home.root` from being misparsed as a protocol. */
const inputArgs = (blobFile: string, mediaType: string) => [
  "-protocol_whitelist",
  "file",
  "-f",
  mediaType === "video/webm" ? "matroska" : "mov",
  "-i",
  `file:${blobFile}`,
];

const probeArgs = (blobFile: string, mediaType: string) => [
  "-v",
  "error",
  "-show_entries",
  "format=duration",
  "-of",
  "default=nw=1:nk=1",
  ...inputArgs(blobFile, mediaType),
];

const frameArgs = (blobFile: string, mediaType: string, ms: number, out: string, scale: string) => [
  "-v",
  "error",
  "-ss",
  (ms / 1000).toFixed(3),
  ...inputArgs(blobFile, mediaType),
  "-frames:v",
  "1",
  "-vf",
  scale,
  "-q:v",
  "4",
  "-y",
  out,
];

const toMs = (out: string): number | undefined => {
  const seconds = Number.parseFloat(out.trim());
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : undefined;
};

const posterAt = (durationMs?: number) => (durationMs ? Math.min(500, durationMs / 2) : 0);
const posterSize = (poster: string) => {
  if (!existsSync(poster)) return undefined;
  try {
    return imageSize(readFileSync(poster));
  } catch {
    return undefined;
  }
};

function runExec(cmd: string, args: readonly string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 16 * 2 ** 20 }, (error, stdout, stderr) => (error ? reject(error) : resolve(`${stdout}${stderr}`)));
  });
}

/** Picks up to `max` keyframe timestamps (ms) across a video: start, scene cuts, even fill, and end. */
export function pickFrameTimes(durationMs: number, scenes: readonly number[], max = MAX_FRAMES): number[] {
  if (max <= 0) return [];
  const end = Math.max(0, Math.round(durationMs) - 200);
  const gap = 1000;
  const kept: number[] = [];
  const add = (list: number[], at: number) => {
    const clamped = Math.max(0, Math.min(end, at));
    if (list.every((t) => Math.abs(t - clamped) >= gap)) list.push(clamped);
  };
  const sceneTimes = scenes.filter((s) => Number.isFinite(s) && s >= 0).map((s) => Math.max(0, Math.min(Math.round(s) + 500, end)));
  for (const at of [Math.min(300, end), ...sceneTimes].sort((a, b) => a - b)) add(kept, at);
  if (kept.length > 0 && end - kept.at(-1)! < gap && kept.length > 1) kept.pop();
  add(kept, end);
  const target = Math.min(max, Math.max(2, Math.round(durationMs / 5000) + 1));
  for (let i = 0; kept.length < target && i < target; i++) add(kept, Math.round((end * i) / Math.max(1, target - 1)));
  kept.sort((a, b) => a - b);
  if (kept.length <= max) return kept;
  if (max === 1) return [kept[0]!];
  return Array.from({ length: max }, (_, i) => kept[Math.round((i * (kept.length - 1)) / (max - 1))]!);
}

async function detectScenes(blobFile: string, mediaType: string): Promise<number[]> {
  try {
    const log = await runExec(
      "ffmpeg",
      ["-hide_banner", "-nostats", ...inputArgs(blobFile, mediaType), "-an", "-vf", "fps=2,scale=160:-2,select='gt(scene,0.08)',showinfo", "-f", "null", "-"],
      30_000,
    );
    return [...log.matchAll(/pts_time:([0-9.]+)/g)].map((m) => Math.round(Number.parseFloat(m[1]!) * 1000)).filter((ms) => Number.isFinite(ms) && ms >= 0);
  } catch {
    return [];
  }
}

/** Probes a stored video blob, generates its 960px JPEG poster, and optionally extracts model keyframes (concurrency-capped & deduplicated per id). */
export async function processVideoBlobAsync(
  home: Pick<GookoHome, "root">,
  id: string,
  mediaType: string,
  options?: { readonly extractFrames?: boolean; readonly existingDurationMs?: number | null; readonly existingFrames?: readonly number[] | null },
): Promise<VideoProbeMeta> {
  const blobFile = storedBlobPath(home, id);
  if (!blobFile) return {};
  const jobKey = `${home.root}:${id}:${options?.extractFrames ? "f" : "p"}`;
  const existingJob = videoJobs.get(jobKey);
  if (existingJob !== undefined) return existingJob;

  const job = withFfmpegSlot(async () => {
    let durationMs = options?.existingDurationMs ?? undefined;
    if (durationMs === undefined) {
      durationMs = toMs(await runExec("ffprobe", probeArgs(blobFile, mediaType), 10_000).catch(() => ""));
    }
    const poster = thumbPath(home, id, ".jpg");
    if (!existsSync(poster)) {
      const tmpPoster = makeTmpFilePath(home, "poster", ".jpg");
      try {
        await runExec("ffmpeg", frameArgs(blobFile, mediaType, posterAt(durationMs), tmpPoster, POSTER_SCALE), 15_000);
        if (existsSync(tmpPoster) && statSync(tmpPoster).size > 0) {
          await mkdir(dirname(poster), { recursive: true, mode: 0o700 });
          await rename(tmpPoster, poster);
        } else {
          await rm(tmpPoster, { force: true }).catch(() => undefined);
        }
      } catch {
        await rm(tmpPoster, { force: true }).catch(() => undefined);
      }
    }
    const dims = posterSize(poster);

    let frames: readonly number[] | undefined = options?.existingFrames?.length ? options.existingFrames : undefined;
    // Only extract keyframes when the container actually has a valid video stream (`dims` present).
    if (options?.extractFrames && durationMs && dims && !frames) {
      const times = pickFrameTimes(durationMs, await detectScenes(blobFile, mediaType));
      const dir = framesDir(home, id);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const tmpOutputs = times.map((ms) => ({ ms, tmp: makeTmpFilePath(home, `frame-${ms}`, ".jpg"), final: join(dir, `${ms}.jpg`) }));
      const toExtract = tmpOutputs.filter((item) => !existsSync(item.final));
      if (toExtract.length > 0) {
        const batchArgs: string[] = ["-v", "error"];
        for (const item of toExtract) batchArgs.push("-ss", (item.ms / 1000).toFixed(3), ...inputArgs(blobFile, mediaType));
        for (let i = 0; i < toExtract.length; i += 1) {
          batchArgs.push("-map", `${i}:v:0`, "-frames:v", "1", "-vf", FRAME_SCALE, "-q:v", "4", "-y", toExtract[i]!.tmp);
        }
        await runExec("ffmpeg", batchArgs, 25_000).catch(() => undefined);
        for (const item of toExtract) {
          try {
            if (existsSync(item.tmp) && statSync(item.tmp).size > 0) {
              await rename(item.tmp, item.final);
            } else {
              await rm(item.tmp, { force: true }).catch(() => undefined);
            }
          } catch {
            await rm(item.tmp, { force: true }).catch(() => undefined);
          }
        }
      }

      const hasValidFrame = (ms: number): boolean => {
        const p = join(dir, `${ms}.jpg`);
        try {
          const s = statSync(p);
          if (s.size > 0) return true;
          rmSync(p, { force: true });
        } catch {
          // ignore
        }
        return false;
      };
      const missing = times.filter((ms) => !hasValidFrame(ms));
      for (const ms of missing) {
        const tmp = makeTmpFilePath(home, `frame-${ms}`, ".jpg");
        try {
          await runExec("ffmpeg", frameArgs(blobFile, mediaType, ms, tmp, FRAME_SCALE), 15_000);
          if (existsSync(tmp) && statSync(tmp).size > 0) {
            await rename(tmp, join(dir, `${ms}.jpg`));
          } else {
            await rm(tmp, { force: true }).catch(() => undefined);
          }
        } catch {
          await rm(tmp, { force: true }).catch(() => undefined);
        }
      }
      const extracted = times.filter(hasValidFrame);
      if (extracted.length > 0) frames = extracted;
    }

    return {
      ...(durationMs ? { durationMs } : {}),
      ...(dims ?? {}),
      ...(frames ? { frames } : {}),
    };
  }).finally(() => {
    if (videoJobs.get(jobKey) === job) videoJobs.delete(jobKey);
  });

  videoJobs.set(jobKey, job);
  return job;
}

/** Synchronous best-effort video probe + atomic poster write (only for non-live CLI/test callers; live projection always defers videos). */
export function processVideoBlobSync(home: Pick<GookoHome, "root">, id: string, mediaType: string): VideoProbeMeta {
  const blobFile = storedBlobPath(home, id);
  if (!blobFile) return {};
  const runSync = (cmd: string, args: readonly string[], timeout: number): string => {
    try {
      return execFileSync(cmd, args, { encoding: "utf8", timeout, stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      return "";
    }
  };
  const durationMs = toMs(runSync("ffprobe", probeArgs(blobFile, mediaType), 5_000));
  const poster = thumbPath(home, id, ".jpg");
  if (!existsSync(poster)) {
    const tmpPoster = makeTmpFilePath(home, "poster", ".jpg");
    try {
      runSync("ffmpeg", frameArgs(blobFile, mediaType, posterAt(durationMs), tmpPoster, POSTER_SCALE), 8_000);
      if (existsSync(tmpPoster) && statSync(tmpPoster).size > 0) {
        mkdirSync(dirname(poster), { recursive: true, mode: 0o700 });
        renameSync(tmpPoster, poster);
      } else {
        rmSync(tmpPoster, { force: true });
      }
    } catch {
      rmSync(tmpPoster, { force: true });
    }
  }
  const dims = posterSize(poster);
  return { ...(durationMs ? { durationMs } : {}), ...(dims ?? {}) };
}

export interface PiImageContent {
  readonly type: "image";
  readonly data: string;
  readonly mimeType: string;
}

/** Loads previously extracted video keyframes from `~/.gooko/files/frames/<aa>/<id>/` for Pi multimodal input. */
export function loadVideoKeyframeImages(home: Pick<GookoHome, "root">, id: string, frames: readonly number[]): PiImageContent[] {
  if (!FILE_ID_RE.test(id)) return [];
  const dir = framesDir(home, id);
  return frames.flatMap((ms) => {
    try {
      const raw = readFileSync(join(dir, `${ms}.jpg`));
      if (raw.length === 0 || raw.length > MAX_INLINE_PI_IMAGE_BYTES) return [];
      return [{ type: "image" as const, data: raw.toString("base64"), mimeType: "image/jpeg" }];
    } catch {
      return [];
    }
  });
}
