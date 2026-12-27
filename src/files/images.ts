// Picture conversion with what the machine has: `sips` on a Mac; elsewhere ffmpeg, which Gooko already uses for video,
// and libheif's converter for HEIC (ffmpeg takes an iPhone's picture for one of its tiles).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { clientError } from "../client-errors.ts";
import { withFfmpegSlot, withSipsSlot } from "./semaphore.ts";
import { AVATAR_MAX_PX, isHeicBytes } from "./types.ts";

const SIPS = "/usr/bin/sips";
const run = promisify(execFile);
const options = { timeout: 30_000 };

/** Writes the HEIC picture `from` as a JPEG to `to`. Rejects when the machine has nothing that reads HEIC. */
export async function convertHeicToJpeg(from: string, to: string): Promise<void> {
  if (existsSync(SIPS)) return void (await withSipsSlot(() => run(SIPS, ["-s", "format", "jpeg", "-s", "formatOptions", "85", from, "--out", to], options)));
  await withSipsSlot(async () => {
    // Its name since libheif 1.18, and before.
    for (const tool of ["heif-dec", "heif-convert"]) {
      try {
        return void (await run(tool, ["-q", "85", from, to], options));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    throw new Error("nothing here reads HEIC (package libheif-examples)");
  });
}

async function cropWithSips(file: string, out: string): Promise<void> {
  const { stdout } = await run(SIPS, ["-g", "pixelWidth", "-g", "pixelHeight", file], options);
  const width = Number(/pixelWidth: (\d+)/.exec(stdout)?.[1]);
  const height = Number(/pixelHeight: (\d+)/.exec(stdout)?.[1]);
  if (!width || !height) throw new Error("no size");
  const side = String(Math.min(width, height));
  await run(SIPS, ["-s", "format", "png", "--cropToHeightWidth", side, side, file, "--out", out], options);
  if (Number(side) > AVATAR_MAX_PX) await run(SIPS, ["-Z", String(AVATAR_MAX_PX), out], options);
}

async function cropWithFfmpeg(file: string, out: string, dir: string): Promise<void> {
  let source = file;
  if (isHeicBytes(await readFile(file))) {
    source = join(dir, "source.jpg");
    await convertHeicToJpeg(file, source);
  }
  const square = `crop='min(iw,ih)':'min(iw,ih)',scale='min(${AVATAR_MAX_PX},iw)':-1:flags=lanczos`;
  await withFfmpegSlot(() => run("ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", source, "-frames:v", "1", "-vf", square, "-f", "image2", out], options));
}

/** A picture as a square PNG of at most 512 px, cut from its middle. */
export async function squareAvatarPng(file: string): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "gooko-avatar-"));
  const out = join(dir, "avatar.png");
  try {
    if (existsSync(SIPS)) await withSipsSlot(() => cropWithSips(file, out));
    else await cropWithFfmpeg(file, out, dir);
    return await readFile(out);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw clientError(
        "The computer running Gooko needs ffmpeg to use this image. A square PNG of at most 512 px works without it.",
        "运行 Gooko 的电脑需要安装 ffmpeg 才能处理这张图片；不超过 512 像素的正方形 PNG 可以直接用",
        "not_configured",
      );
    throw clientError("This image can’t be used as an avatar", "这张图片无法用作头像", "invalid_params");
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
