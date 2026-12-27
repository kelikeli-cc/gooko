// Pictures chosen as avatars (AvatarSpec `image`): a square PNG of at most 512 px in `~/.gooko/files/blobs/`,
// referenced from the conversation of the Gooko or assistant that shows it (`store.files.replaceAvatarRef`).
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { mayReadPath } from "./access.ts";
import { type AvatarOwner, parseAvatarSpec } from "./avatar-spec.ts";
import { clientError } from "./client-errors.ts";
import { storedBlobPath, writeBlobBufferSync } from "./files/blobs.ts";
import { squareAvatarPng } from "./files/images.ts";
import { FileTooLargeError } from "./files/ingest.ts";
import { isDeniedGookoInternalPath, normalizeHostPath } from "./files/target.ts";
import { AVATAR_MAX_PX, imageSize, isHeicBytes, MAX_AVATAR_SOURCE_BYTES, sniffRasterImageMime } from "./files/types.ts";
import type { GookoHome } from "./home.ts";
import type { AvatarSpec } from "./protocol.ts";
import type { Store } from "./store.ts";

export { AVATAR_MAX_PX };

/**
 * Keeps the image at `file` as an avatar in `~/.gooko/files/blobs/` + `files` table: a PNG that is already square
 * and at most 512 px as it is, anything else cropped to a centered square and scaled down. Rejects SVG.
 */
export async function ingestAvatarImage(
  home: Pick<GookoHome, "root">,
  file: string,
  convert: (file: string) => Promise<Buffer> = squareAvatarPng,
): Promise<{ readonly fileId: string; readonly size: number; readonly width: number; readonly height: number }> {
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(file);
  } catch {
    throw clientError("Image not found", "找不到这张图片", "not_found");
  }
  if (!stat.isFile() || stat.size === 0) throw clientError("The image is empty", "图片为空", "invalid_params");
  if (stat.size > MAX_AVATAR_SOURCE_BYTES) throw new FileTooLargeError(MAX_AVATAR_SOURCE_BYTES);
  const raw = readFileSync(file);
  if (!sniffRasterImageMime(raw) && !isHeicBytes(raw)) {
    throw clientError("Choose a PNG, JPEG, HEIC or WebP picture", "请选 PNG、JPEG、HEIC 或 WebP 图片", "invalid_params");
  }
  const fits = (buf: Buffer) => {
    const dims = imageSize(buf);
    return dims && dims.width === dims.height && dims.width <= AVATAR_MAX_PX && sniffRasterImageMime(buf) === "image/png" ? dims : undefined;
  };
  const png = fits(raw) ? raw : await convert(file);
  const dims = fits(png);
  if (!dims) throw clientError("This image can’t be used as an avatar", "这张图片无法用作头像", "invalid_params");
  const blob = writeBlobBufferSync(home, png);
  return { fileId: blob.id, size: blob.size, ...dims };
}

/**
 * Resolves an avatar spec supplied by an app (`{ kind: "image", fileId }`) or by an agent (`{ kind: "image", path }`),
 * enforcing strict ownership (`store.files.owners` or `mayReadPath`).
 */
export async function resolveAvatarInput(
  home: Pick<GookoHome, "root">,
  store: Store,
  userId: string,
  raw: unknown,
  owner: AvatarOwner,
  options: { readonly allowHostPath?: boolean } = {},
): Promise<AvatarSpec | null | undefined> {
  if (raw === undefined) return undefined;
  const value = raw as { kind?: unknown; path?: unknown; fileId?: unknown } | null;
  if (value?.kind === "image" && typeof value.path === "string") {
    if (options.allowHostPath === false) throw clientError("Image not found", "找不到这张图片", "not_found");
    const path = normalizeHostPath(value.path);
    let real: string | undefined;
    if (path && existsSync(path)) {
      try {
        real = typeof realpathSync.native === "function" ? realpathSync.native(path) : realpathSync(path);
      } catch {
        real = undefined;
      }
    }
    if (!real || isDeniedGookoInternalPath(home, real) || !mayReadPath(store, home.root, userId, real)) {
      throw clientError("Image not found", "找不到这张图片", "not_found");
    }
    const ingested = await ingestAvatarImage(home, real);
    store.files.upsertFile({ id: ingested.fileId, sniffedType: "image/png", size: ingested.size, width: ingested.width, height: ingested.height });
    return { kind: "image", fileId: ingested.fileId };
  }
  const spec = parseAvatarSpec(value, owner);
  if (spec?.kind !== "image") return spec ?? null;
  // Enforce ownership via `file_refs` so one user cannot bind another user's fileId as an avatar.
  const owned = store.files.resolveOwned(userId, [{ id: spec.fileId }])[0];
  const blob = owned ? storedBlobPath(home, owned.id) : undefined;
  if (!blob) throw clientError("Image not found", "找不到这张图片", "not_found");
  const ingested = await ingestAvatarImage(home, blob);
  store.files.upsertFile({ id: ingested.fileId, sniffedType: "image/png", size: ingested.size, width: ingested.width, height: ingested.height });
  return { kind: "image", fileId: ingested.fileId };
}

/** Points the `__avatar__` ref of `conversationId` at the picture `spec` shows, or drops it. */
export function syncAvatarRef(home: Pick<GookoHome, "root">, store: Store, conversationId: string, spec: AvatarSpec | undefined): void {
  const blob = spec?.kind === "image" ? storedBlobPath(home, spec.fileId) : undefined;
  if (spec?.kind === "image" && blob) store.files.replaceAvatarRef(conversationId, spec.fileId);
  else store.files.replaceAvatarRef(conversationId, undefined);
}
