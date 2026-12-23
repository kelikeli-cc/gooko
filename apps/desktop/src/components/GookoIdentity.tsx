// The person's own Gooko as they shaped it (name and avatar, docs/multi-user.md D12), for everything that draws it,
// and how any avatar (AvatarSpec) shows as an image.
import { createContext, useContext } from "react";
import { avatarSvg } from "../../../../src/avatar.ts";
import type { AvatarArt, AvatarSpec } from "../../../../src/protocol.ts";
// Drawn for small sizes, which is every size an avatar has here; the full picture is GookoFace's.
import gookoAvatarUrl from "../assets/gooko-avatar-small.svg";
import starlightAvatarUrl from "../assets/starlight-avatar.svg";
import { fileResolver } from "../files/resolver.ts";

export interface GookoIdentityValue {
  readonly name: string;
  /** An image URL: the person's own avatar, or the default Gooko. */
  readonly src: string;
}

export const DEFAULT_GOOKO: GookoIdentityValue = { name: "Gooko", src: gookoAvatarUrl };

export const GookoIdentityContext = createContext<GookoIdentityValue>(DEFAULT_GOOKO);

export const useGookoIdentity = () => useContext(GookoIdentityContext);

/** A drawn avatar as an image URL the apps can show anywhere an image goes. */
export const avatarUrl = (art: AvatarArt): string => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(avatarSvg(art))}`;

/** By preset id. Looked up as any string: a server of another version may name one this app does not ship. */
export const PRESET_AVATAR_URLS: Readonly<Record<string, string | undefined>> = { gooko: gookoAvatarUrl, starlight: starlightAvatarUrl };

/**
 * The image an avatar shows: none for the initials. Left out, a person's own Gooko (`main`) shows Gooko's picture
 * and an assistant its initials.
 */
export function avatarSrc(spec: AvatarSpec | undefined, owner: "main" | "assistant"): string | undefined {
  if (!spec) return owner === "main" ? gookoAvatarUrl : undefined;
  // A preset this app does not ship shows the default.
  if (spec.kind === "preset") return Object.hasOwn(PRESET_AVATAR_URLS, spec.id) ? PRESET_AVATAR_URLS[spec.id] : avatarSrc(undefined, owner);
  if (spec.kind === "art") return avatarUrl(spec.art);
  if (spec.kind === "image") return fileResolver.fileUrl(spec.fileId);
  return undefined;
}

/** The identity from the person's own Gooko conversation (its title is the name). */
export function gookoIdentityOf(main: { readonly title: string; readonly avatar?: AvatarSpec } | undefined): GookoIdentityValue {
  if (!main) return DEFAULT_GOOKO;
  return { name: main.title || DEFAULT_GOOKO.name, src: avatarSrc(main.avatar, "main") ?? gookoAvatarUrl };
}
