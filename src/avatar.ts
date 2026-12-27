// Avatars in Gooko's own style (the Gooko and Starlight marks): one flat creature on a dark square, big eyes,
// two or three colors. An avatar is stored as a small list of shapes (AvatarArt) that the desktop draws as SVG and iOS
// draws natively; `designAvatars` makes variations from a seed, so the same seed always gives the same choices.
import { clientError } from "./client-errors.ts";
import type { AvatarArt, AvatarShape } from "./protocol.ts";

/** Background, body, eye (ink) and accent, chosen to sit together on a dark square. */
const PALETTES: readonly (readonly [bg: string, body: string, accent: string])[] = [
  ["#192532", "#D5FA5F", "#FFD27A"],
  ["#143B28", "#FBF0DE", "#FF963F"],
  ["#3D1B26", "#FFB4D2", "#FFE394"],
  ["#1E1B3D", "#B9A7FF", "#FFD27A"],
  ["#2B1A0F", "#FFC27A", "#FF6F59"],
  ["#0F2A3D", "#7FE0FF", "#FFE08A"],
  ["#1A2E25", "#8FE3B0", "#FFD166"],
  ["#33124A", "#F6A6FF", "#9BF6FF"],
  ["#3A2410", "#F7D59C", "#E76F51"],
  ["#202020", "#F2F2F2", "#FF7A7A"],
  ["#10302F", "#FFE7A3", "#6FD3C7"],
  ["#2E1530", "#FF9E7A", "#FFD6E0"],
];

type Family = "peep" | "signal" | "star";
export const AVATAR_FAMILIES: readonly Family[] = ["peep", "signal", "star"];

const PEEP_BODY =
  "M72 134 C74 105 94 81 122 81 C138 81 153 89 161 102 C170 89 185 81 201 81 C228 81 249 105 250 134 C269 144 282 161 282 183 C282 203 268 218 249 224 C249 234 245 240 238 240 C232 240 228 235 228 230 C222 231 218 232 214 232 C212 237 207 240 202 240 C198 240 195 237 192 235 C172 237 145 237 120 235 C117 238 114 240 109 240 C104 240 100 236 98 232 L91 230 C89 236 86 240 80 240 C73 240 69 234 70 224 C49 218 38 202 38 183 C38 162 52 143 72 134 Z";
const SIGNAL_BODY =
  "M47.2 262.1 C45.9 262.7 45.1 261.4 46 260.1 L78.1 215.2 C62.6 203.2 54.3 187.4 54.3 170.7 C54.3 140.5 80.2 115 115.2 105.5 C124.6 79.6 147.5 62 176.7 62 C210.8 62 238.1 86.3 241.3 121.2 C264.6 127.9 279.9 144.2 279.9 163 C279.9 191.8 246 216.9 198.1 222.8 C168 226.5 144 225.4 115.3 233.7 C92.1 240.5 70.8 251.3 47.2 262.1 Z";
const STAR_BODY =
  "M40 226 C38 225 42 214 54 198 C50 189 48 180 48 170 C48 139 75 113 112 104 C122 77 146 58 178 58 C214 58 242 84 246 121 C270 128 286 146 286 167 C286 198 250 225 198 231 C166 235 138 234 108 240 C82 245 58 242 40 226 Z";
const SPARKLE = "M82 64 C84 82 88 86 106 88 C88 90 84 94 82 112 C80 94 76 90 58 88 C76 86 80 82 82 64 Z";

/** A small seeded generator (mulberry32): the same seed, the same avatars. */
function random(seed: string): () => number {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const round = (n: number) => Math.round(n * 10) / 10;

function creature(family: Family, [bg, body, accent]: readonly [string, string, string], next: () => number): AvatarShape[] {
  const eye = 0.92 + next() * 0.2;
  const shift = (next() - 0.5) * 8;
  if (family === "peep") {
    const shapes: AvatarShape[] = [{ kind: "path", d: PEEP_BODY, fill: body }];
    for (const cx of [122.5, 202.5]) {
      shapes.push({ kind: "ellipse", cx: round(cx + shift), cy: 133, rx: round(26.5 * eye), ry: round(30.5 * eye), fill: bg });
      shapes.push({ kind: "circle", cx: round(cx + shift + 8), cy: 122, r: round(8 * eye), fill: body });
    }
    if (next() < 0.5) for (const cx of [148, 174]) shapes.push({ kind: "circle", cx, cy: 186, r: 4.1, fill: bg });
    else for (const cx of [86, 234]) shapes.push({ kind: "circle", cx, cy: 184, r: 14, fill: accent });
    return shapes;
  }
  const signal = family === "signal";
  const [cx, cy, rx, ry, px, py, prx, pry] = signal ? [188.5, 117.3, 32.1, 35.6, 197, 116.8, 15.2, 22.7] : [190, 116, 32, 36, 199, 115.5, 15, 22.5];
  const shapes: AvatarShape[] = [{ kind: "path", d: signal ? SIGNAL_BODY : STAR_BODY, fill: body }];
  if (!signal || next() < 0.3) shapes.unshift({ kind: "path", d: SPARKLE, fill: accent });
  shapes.push({ kind: "ellipse", cx: round(cx + shift), cy, rx: round(rx * eye), ry: round(ry * eye), rotate: -7, fill: bg });
  shapes.push({ kind: "ellipse", cx: round(px + shift), cy: py, rx: round(prx * eye), ry: round(pry * eye), rotate: -7, fill: body });
  if (next() < 0.8) shapes.push({ kind: "circle", cx: signal ? 119 : 118, cy: signal ? 159.6 : 162, r: signal ? 20.8 : 21, fill: accent });
  shapes.push({ kind: "circle", cx: signal ? 255.2 : 260, cy: signal ? 160.7 : 163, r: 6.7, fill: bg });
  return shapes;
}

/** `count` avatars in Gooko's style from `seed`: different families and palettes, slight changes of the eyes. */
export function designAvatars(seed: string, count = 6): AvatarArt[] {
  const next = random(seed);
  const start = Math.floor(next() * PALETTES.length);
  return Array.from({ length: count }, (_, i) => {
    const family = AVATAR_FAMILIES[(i + Math.floor(next() * 3)) % AVATAR_FAMILIES.length]!;
    const palette = PALETTES[(start + i * 5) % PALETTES.length]!;
    return { v: 1, bg: palette[0], mirror: next() < 0.3, shapes: creature(family, palette, next) };
  });
}

/** The avatar as an SVG document (the desktop shows it as an image; the size is the viewBox's, 320). */
export function avatarSvg(art: AvatarArt): string {
  const shape = (s: AvatarShape) => {
    const rotate = "rotate" in s && s.rotate ? ` transform="rotate(${s.rotate} ${s.cx} ${s.cy})"` : "";
    if (s.kind === "path") return `<path fill="${s.fill}" d="${s.d}"/>`;
    if (s.kind === "circle") return `<circle cx="${s.cx}" cy="${s.cy}" r="${s.r}" fill="${s.fill}"/>`;
    return `<ellipse cx="${s.cx}" cy="${s.cy}" rx="${s.rx}" ry="${s.ry}" fill="${s.fill}"${rotate}/>`;
  };
  const body = art.shapes.map(shape).join("");
  const group = art.mirror ? `<g transform="translate(320 0) scale(-1 1)">${body}</g>` : body;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320" viewBox="0 0 320 320"><rect width="320" height="320" fill="${art.bg}"/>${group}</svg>`;
}

const COLOR = /^#[0-9A-Fa-f]{6}$/;
const PATH = /^[MCLZ0-9 .-]+$/;

/** An avatar from outside (the app, an agent) checked before it is stored: shapes and colors only, nothing else. */
export function parseAvatarArt(raw: unknown): AvatarArt {
  const value = raw as Partial<AvatarArt> | undefined;
  if (value?.v !== 1 || typeof value.bg !== "string" || !COLOR.test(value.bg) || !Array.isArray(value.shapes) || value.shapes.length > 24) {
    throw clientError("Invalid avatar format", "头像格式不对", "invalid_params");
  }
  const num = (n: unknown) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 640;
  const shapes = value.shapes.map((s: AvatarShape) => {
    if (!s || typeof s.fill !== "string" || !COLOR.test(s.fill)) throw clientError("Invalid avatar format", "头像格式不对", "invalid_params");
    if (s.kind === "path" && typeof s.d === "string" && s.d.length <= 2000 && PATH.test(s.d)) return { kind: "path", d: s.d, fill: s.fill } as const;
    if (s.kind === "circle" && num(s.cx) && num(s.cy) && num(s.r)) return { kind: "circle", cx: s.cx, cy: s.cy, r: s.r, fill: s.fill } as const;
    if (s.kind === "ellipse" && num(s.cx) && num(s.cy) && num(s.rx) && num(s.ry) && (s.rotate === undefined || num(s.rotate))) {
      return { kind: "ellipse", cx: s.cx, cy: s.cy, rx: s.rx, ry: s.ry, ...(s.rotate ? { rotate: s.rotate } : {}), fill: s.fill } as const;
    }
    throw clientError("Invalid avatar format", "头像格式不对", "invalid_params");
  });
  return { v: 1, bg: value.bg, mirror: value.mirror === true, shapes };
}
