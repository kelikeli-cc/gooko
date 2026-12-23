// The hue of an assistant's avatar, for the colors of its chat (src/shared/assistant-color.ts). A picture is kept as a
// PNG under its hash (src/avatar-store.ts), so what one gives never changes and is worked out once per run of the server.
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { storedBlobPath } from "./files/blobs.ts";
import { AVATAR_MAX_PX } from "./files/types.ts";
import type { GookoHome } from "./home.ts";
import type { AssistantInfo, AvatarSpec } from "./protocol.ts";
import { ASSISTANT_COLORS, assistantTint, hueOfArt, hueOfPixels, isAssistantColor, STARLIGHT_HUE, seedHue } from "./shared/assistant-color.ts";

interface Pixels {
  readonly rgba: Uint8Array;
  readonly width: number;
  readonly height: number;
}

/** The pixels of a PNG of at most `AVATAR_MAX_PX`, 8 or 16 bits a channel; undefined for what else a PNG can be (interlaced, 1-bit). */
export function decodePng(png: Buffer): Pixels | undefined {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const depth = png[24]!;
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[png[25]!];
  if (!channels || (depth !== 8 && depth !== 16) || png[28] !== 0 || width > AVATAR_MAX_PX || height > AVATAR_MAX_PX) return undefined;
  const data: Buffer[] = [];
  let palette: Buffer | undefined;
  for (let at = 8; at + 12 <= png.length; ) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === "PLTE") palette = body;
    if (type === "IDAT") data.push(body);
    at += length + 12;
  }
  const sample = depth / 8;
  const bpp = channels * sample;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(data), { maxOutputLength: (stride + 1) * height });
  const rgba = new Uint8Array(width * height * 4);
  let above = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    const filter = raw[start];
    const line = Uint8Array.from(raw.subarray(start + 1, start + 1 + stride));
    for (let i = 0; i < stride; i++) {
      const left = i >= bpp ? line[i - bpp]! : 0;
      const up = above[i]!;
      const corner = i >= bpp ? above[i - bpp]! : 0;
      if (filter === 1) line[i]! += left;
      else if (filter === 2) line[i]! += up;
      else if (filter === 3) line[i]! += (left + up) >> 1;
      else if (filter === 4) {
        const guess = left + up - corner;
        const [dl, du, dc] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
        line[i]! += dl <= du && dl <= dc ? left : du <= dc ? up : corner;
      }
    }
    for (let x = 0; x < width; x++) {
      const at = x * bpp;
      const to = (y * width + x) * 4;
      const color = channels >= 3 ? [line[at]!, line[at + sample]!, line[at + 2 * sample]!] : [line[at]!, line[at]!, line[at]!];
      const entry = palette && png[25] === 3 ? palette.subarray(line[at]! * 3, line[at]! * 3 + 3) : color;
      rgba.set(entry, to);
      rgba[to + 3] = channels === 4 ? line[at + 3 * sample]! : channels === 2 ? line[at + sample]! : 255;
    }
    above = line;
  }
  return { rgba, width, height };
}

const pictureHues = new Map<string, number | undefined>();

function hueOfAvatar(home: Pick<GookoHome, "root">, avatar: AvatarSpec | undefined): number | undefined {
  if (avatar?.kind === "preset") return avatar.id === "starlight" ? STARLIGHT_HUE : undefined;
  if (avatar?.kind === "art") return hueOfArt(avatar.art);
  if (avatar?.kind !== "image") return undefined;
  if (pictureHues.has(avatar.fileId)) return pictureHues.get(avatar.fileId);
  const file = storedBlobPath(home, avatar.fileId);
  if (!file) return undefined;
  let hue: number | undefined;
  try {
    const picture = decodePng(readFileSync(file));
    hue = picture && hueOfPixels(picture.rgba, picture.width, picture.height);
  } catch {
    // A picture that cannot be read still leaves the assistant a color of its own.
  }
  pictureHues.set(avatar.fileId, hue);
  return hue;
}

/** The assistant with the colors of its chat: the one its person chose, else its avatar's, else one of its own. */
export function withTint(home: Pick<GookoHome, "root">, assistant: AssistantInfo): AssistantInfo {
  const hue = isAssistantColor(assistant.color)
    ? ASSISTANT_COLORS[assistant.color]
    : (hueOfAvatar(home, assistant.avatar) ?? seedHue({ userId: assistant.userId, slug: assistant.id }));
  return { ...assistant, tint: assistantTint(hue) };
}
