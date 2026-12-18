// Rasterizes long-term assistant avatars that do not come with the app (drawn AvatarArt, chosen pictures and
// specialist monograms) to 128px PNGs once per unique key and hands them to Electron main, so macOS notifications can
// show each assistant's avatar. The keys match `avatarDescriptor` in `apps/desktop/electron/notifications.ts`.
import { avatarSvg } from "../../../src/avatar.ts";
import type { AssistantInfo, AvatarSpec, ConversationInfo } from "../../../src/protocol.ts";
import { fileResolver } from "./files/resolver.ts";

const AVATAR_PX = 128;
const MONOGRAM_PALETTE = [
  { bg: "#2B3A4A", fg: "#E8F1F8" },
  { bg: "#264034", fg: "#E4F5EC" },
  { bg: "#422A36", fg: "#FCE9F1" },
  { bg: "#2E2A4F", fg: "#ECE9FF" },
  { bg: "#433120", fg: "#FFF0DF" },
  { bg: "#1E3B4A", fg: "#E2F4FC" },
];

const cachedKeys = new Set<string>();

/** Must match `fnv1aHex` in `apps/desktop/electron/notifications.ts` so cache keys align. */
function fnv1aHex(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h = Math.imul(h ^ input.charCodeAt(i), 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function monogramText(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "G";
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    const first = [...parts[0]][0] ?? "";
    const second = [...parts[1]][0] ?? "";
    return `${first}${second}`.toUpperCase();
  }
  const chars = [...trimmed];
  // CJK names read best as one character; Latin names use up to two.
  if (chars.length === 1 || /[\u3400-\u9fff]/.test(chars[0])) return chars[0].toUpperCase();
  return chars.slice(0, 2).join("").toUpperCase();
}

function renderMonogramPng(seed: string, name: string): string | undefined {
  if (typeof document === "undefined") return undefined;
  const canvas = document.createElement("canvas");
  canvas.width = AVATAR_PX;
  canvas.height = AVATAR_PX;
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  const idx = parseInt(fnv1aHex(seed), 16) % MONOGRAM_PALETTE.length;
  const palette = MONOGRAM_PALETTE[idx] ?? MONOGRAM_PALETTE[0];
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, AVATAR_PX, AVATAR_PX);
  const text = monogramText(name);
  ctx.fillStyle = palette.fg;
  ctx.font = `600 ${text.length > 1 ? 48 : 58}px -apple-system, BlinkMacSystemFont, "SF Pro Display", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, AVATAR_PX / 2, AVATAR_PX / 2 + 2);
  return canvas.toDataURL("image/png");
}

/**
 * Draws an image URL into a 128px PNG with an <img> (`createImageBitmap` cannot take an SVG, what a drawn avatar
 * is). A `gooko-file://` picture is fetched as a blob first so it does not taint the canvas; a `data:` URL is drawn
 * as it is (the page's CSP lets an <img> load one but not `fetch`).
 */
async function renderUrlPng(url: string): Promise<string | undefined> {
  if (typeof document === "undefined") return undefined;
  let local: string | undefined;
  if (!url.startsWith("data:")) {
    const res = await fetch(url);
    if (!res.ok) return undefined;
    local = URL.createObjectURL(await res.blob());
  }
  try {
    const img = new Image();
    img.src = local ?? url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = AVATAR_PX;
    canvas.height = AVATAR_PX;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    ctx.drawImage(img, 0, 0, AVATAR_PX, AVATAR_PX);
    return canvas.toDataURL("image/png");
  } finally {
    if (local) URL.revokeObjectURL(local);
  }
}

/** The key Electron main looks a drawn or chosen avatar up by; none for a preset (main has those) or the initials. */
function avatarKey(spec: AvatarSpec | undefined): { readonly key: string; readonly url: string } | undefined {
  if (spec?.kind === "art") {
    return { key: `art:${fnv1aHex(JSON.stringify(spec.art))}`, url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(avatarSvg(spec.art))}` };
  }
  const url = spec?.kind === "image" ? fileResolver.fileUrl(spec.fileId) : undefined;
  return spec?.kind === "image" && url ? { key: `img:${fnv1aHex(spec.fileId)}`, url } : undefined;
}

/**
 * Ensures the avatars of the long-term assistants that Electron main cannot draw itself (a drawn or chosen one of
 * the person's Gooko or an assistant, a specialist's monogram) are rasterized and in its notification avatar cache.
 */
export function syncNotificationAvatars(main: ConversationInfo | undefined, assistants: readonly AssistantInfo[]): void {
  const send = window.gooko?.cacheNotificationAvatar;
  if (!send) return;
  const cache = (key: string, render: () => Promise<string | undefined> | string | undefined) => {
    if (cachedKeys.has(key)) return;
    cachedKeys.add(key);
    void Promise.resolve()
      .then(render)
      .then((dataUrl) => {
        if (dataUrl) send(key, dataUrl);
        else cachedKeys.delete(key);
      })
      .catch(() => cachedKeys.delete(key));
  };
  const own = avatarKey(main?.avatar);
  if (own) cache(own.key, () => renderUrlPng(own.url));

  for (const assistant of assistants) {
    const drawn = avatarKey(assistant.avatar);
    if (drawn) {
      cache(drawn.key, () => renderUrlPng(drawn.url));
      continue;
    }
    if (assistant.avatar?.kind === "preset") continue;
    const title = assistant.name.trim() || "Gooko";
    const seed = assistant.id || assistant.conversationId;
    cache(`mono:${fnv1aHex(`${seed}\n${title}`)}`, () => renderMonogramPng(seed, title));
  }
}
