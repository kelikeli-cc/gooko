// The colors of an assistant's chat: one hue, the person's choice or the avatar's, made into a deep bubble and a send
// button for each theme. OKLCH keeps the lightness and the strength even across hues, so white text reads the same on
// every bubble (over 7:1). Shared with the desktop app, which shows a choice before it is saved.
import type { AssistantShades, AssistantTint, AvatarArt } from "../protocol.ts";

/** The colors a person may choose, as OKLCH hues. No yellow: made deep it is the same brown as orange. */
export const ASSISTANT_COLORS = { red: 22, orange: 55, green: 150, teal: 192, blue: 252, violet: 295, pink: 350 } as const;
export type AssistantColor = keyof typeof ASSISTANT_COLORS;

export const isAssistantColor = (value: unknown): value is AssistantColor => typeof value === "string" && Object.hasOwn(ASSISTANT_COLORS, value);

/** The hues of assistants whose avatar has no color (initials, black and white). */
const SEED_HUES = [315, 216, 0, 283, 56, 249] as const;

/** One of those hues, always the same for the same assistant whatever it is called. */
export function seedHue({ userId, slug }: { readonly userId: string; readonly slug: string }): number {
  let hash = 0;
  for (const c of `${userId}:${slug}`) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return SEED_HUES[hash % SEED_HUES.length]!;
}

/** A dark yellow or lime looks dirty: made deep, yellow goes to brown and lime to green ([hue, deep hue]). */
const DEEP: readonly (readonly [number, number])[] = [
  [45, 45],
  [60, 50],
  [85, 56],
  [105, 62],
  [112, 140],
  [130, 147],
  [150, 153],
  [165, 165],
];

function deepHue(hue: number): number {
  const next = DEEP.findIndex(([from]) => from >= hue);
  if (next <= 0) return hue;
  const [a, x] = DEEP[next - 1]!;
  const [b, y] = DEEP[next]!;
  return x + ((y - x) * (hue - a)) / (b - a);
}

const RADIANS = Math.PI / 180;

/** Linear sRGB of an OKLCH color; outside 0–1 where the screen has no such color. */
function linearRgb(l: number, c: number, hue: number): readonly [number, number, number] {
  const a = c * Math.cos(hue * RADIANS);
  const b = c * Math.sin(hue * RADIANS);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ];
}

/** An OKLCH color as `#rrggbb`, less strong where sRGB cannot show it as asked. */
export function oklchHex(lightness: number, chroma: number, hue: number): string {
  let c = chroma;
  let rgb = linearRgb(lightness, c, hue);
  while (c > 0 && rgb.some((v) => v < -0.0001 || v > 1.0001)) {
    c = Math.max(0, c - 0.002);
    rgb = linearRgb(lightness, c, hue);
  }
  const byte = (v: number) => {
    const x = Math.min(1, Math.max(0, v));
    return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055));
  };
  return `#${rgb.map((v) => byte(v).toString(16).padStart(2, "0")).join("")}`;
}

/** The chat's colors for a hue, in both themes. */
export function assistantTint(hue: number): AssistantTint {
  const deep = deepHue(hue);
  // On white a darker bubble reads as black whatever its hue; the send button is the same color.
  const own = oklchHex(0.42, 0.09, deep);
  const light: AssistantShades = {
    bubble: own,
    bubbleHover: oklchHex(0.47, 0.095, deep),
    send: own,
    onSend: "#ffffff",
  };
  const dark: AssistantShades = {
    bubble: oklchHex(0.325, 0.058, deep),
    bubbleHover: oklchHex(0.385, 0.066, deep),
    // Light enough to be told from the composer; the hue as it is, since nothing here is deep.
    send: oklchHex(0.82, 0.12, hue),
    onSend: oklchHex(0.21, 0.04, deep),
  };
  return { light, dark };
}

/** How strong a color is and its hue, or undefined for one that is gray, near black or see-through. */
function colorOf(r: number, g: number, b: number): { readonly chroma: number; readonly hue: number } | undefined {
  const lin = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const x = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const y = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const chroma = Math.hypot(x, y);
  if (lightness < 0.3 || chroma < 0.05) return undefined;
  return { chroma, hue: (Math.atan2(y, x) / RADIANS + 360) % 360 };
}

const SAMPLES_PER_SIDE = 64;
const BIN = 15;
/** Below this share of the picture a color is a speck (a sticker, a blush), not what the picture looks like. */
const MIN_SHARE = 0.03;

/** The hue a picture is remembered by: how much of it there is times how strong it is. Undefined without one. */
export function hueOfPixels(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): number | undefined {
  const bins = Array.from({ length: 360 / BIN }, () => ({ x: 0, y: 0, weight: 0, count: 0 }));
  const step = Math.max(1, Math.floor(Math.min(width, height) / SAMPLES_PER_SIDE));
  let seen = 0;
  for (let py = 0; py < height; py += step) {
    for (let px = 0; px < width; px += step) {
      seen++;
      const i = (py * width + px) * 4;
      if (rgba[i + 3]! < 128) continue;
      const color = colorOf(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!);
      if (!color) continue;
      const bin = bins[Math.floor(color.hue / BIN) % bins.length]!;
      bin.x += color.chroma * Math.cos(color.hue * RADIANS);
      bin.y += color.chroma * Math.sin(color.hue * RADIANS);
      bin.weight += color.chroma;
      bin.count++;
    }
  }
  // With its neighbors, so a color on the line between two bins is not counted as two small ones.
  const around = bins.map((bin, i) => {
    const all = [bins.at(i - 1)!, bin, bins[(i + 1) % bins.length]!];
    const sum = (key: keyof typeof bin) => all.reduce((n, b) => n + b[key], 0);
    return { x: sum("x"), y: sum("y"), weight: sum("weight"), count: sum("count") };
  });
  const best = around.reduce((a, b) => (b.weight > a.weight ? b : a));
  if (best.count < seen * MIN_SHARE) return undefined;
  return (Math.atan2(best.y, best.x) / RADIANS + 360) % 360;
}

/** The hue of a drawn avatar: its creature's, else (a white or gray one) its strongest other color's. */
export function hueOfArt(art: AvatarArt): number | undefined {
  const color = (fill: string) => colorOf(...([1, 3, 5].map((at) => Number.parseInt(fill.slice(at, at + 2), 16)) as [number, number, number]));
  // The creature is the last path drawn; a sparkle goes behind it (src/avatar.ts).
  const body = art.shapes.findLast((s) => s.kind === "path");
  const own = body && color(body.fill);
  if (own) return own.hue;
  return art.shapes.flatMap((s) => color(s.fill) ?? []).sort((a, b) => b.chroma - a.chroma)[0]?.hue;
}

/** The pink of the Starlight picture. */
export const STARLIGHT_HUE = 352;
