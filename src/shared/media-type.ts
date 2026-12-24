// How a file is shown in a conversation, by its media type: the server decides with it whether a result card has
// something to see, the desktop app what it draws in place. The kinds are file-preview.json's.
import { kindOfMediaType } from "./file-preview.ts";

/** True for bitmap images safe to display inline as `<img>` (user-uploaded SVG renders as a file chip instead). */
export const isRenderableInlineImageMime = (mediaType: string): boolean => kindOfMediaType(mediaType) === "image";
export const isVideoMime = (mediaType: string): boolean => kindOfMediaType(mediaType) === "video";
export const isSvgMime = (mediaType: string): boolean => kindOfMediaType(mediaType) === "svg";
