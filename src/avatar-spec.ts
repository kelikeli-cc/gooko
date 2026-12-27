// How a person's Gooko and their assistants look (AvatarSpec, docs/multi-user.md D12): a picture that comes with Gooko,
// a drawn avatar (src/avatar.ts), a picture the person chose (src/avatar-store.ts) or the initials. Checked here before
// anything is stored.
import { parseAvatarArt } from "./avatar.ts";
import { clientError } from "./client-errors.ts";
import type { AvatarSpec } from "./protocol.ts";
import { FILE_ID_RE } from "./shared/gooko-uri.ts";

/** Whose avatar: a person's own Gooko, or one of their assistants. */
export type AvatarOwner = "main" | "assistant";

/**
 * The avatar `owner` may show, checked. Undefined is its default (Gooko's picture for a person's own Gooko, the
 * initials for an assistant), which is not stored. Throws when it is not an avatar, or not one for `owner`.
 */
export function parseAvatarSpec(raw: unknown, owner: AvatarOwner): AvatarSpec | undefined {
  if (raw === null || raw === undefined) return undefined;
  const value = raw as { kind?: unknown; id?: unknown; art?: unknown; fileId?: unknown };
  switch (value.kind) {
    case "preset":
      if (value.id === "starlight") return { kind: "preset", id: value.id };
      if (value.id === "gooko") {
        if (owner === "main") return undefined;
        throw clientError("Only Gooko can use the default Gooko avatar", "只有默认助手可以使用 Gooko 头像");
      }
      break;
    case "art":
      return { kind: "art", art: parseAvatarArt(value.art) };
    case "image":
      if (typeof value.fileId === "string" && FILE_ID_RE.test(value.fileId)) return { kind: "image", fileId: value.fileId };
      break;
    case "monogram":
      if (owner === "assistant") return undefined;
      break;
  }
  throw clientError("Invalid avatar", "头像设置无效", "invalid_params");
}

/**
 * The avatar kept in identity.json or assistant.json; never throws. What no longer parses reads as the default, so a
 * preset Gooko has since stopped shipping, still in stored data, shows the initials or Gooko's picture instead of
 * breaking the person or assistant it belongs to; a client that asks for it anew gets "Invalid avatar".
 */
export function storedAvatar(raw: { readonly avatar?: unknown }, owner: AvatarOwner): AvatarSpec | undefined {
  try {
    return raw.avatar && typeof raw.avatar === "object" ? parseAvatarSpec(raw.avatar, owner) : undefined;
  } catch {
    return undefined;
  }
}

/** A word for an agent about how Gooko or an assistant looks (the drawing itself is no use to it). */
export function describeAvatar(spec: AvatarSpec | undefined, owner: AvatarOwner): string {
  if (!spec) return owner === "main" ? "gooko" : "initials";
  if (spec.kind === "preset") return spec.id;
  return spec.kind === "art" ? "drawn" : spec.kind === "image" ? "picture" : "initials";
}
