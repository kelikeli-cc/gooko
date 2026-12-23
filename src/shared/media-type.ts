// How a file is shown in a conversation, by its media type: the server decides with it whether a result card has
// something to see, the desktop app what it draws in place.

/** Without parameters (`; charset=…`), lowercased. */
const bare = (mediaType: string): string => mediaType.split(";")[0]?.trim().toLowerCase() ?? "";

/** True for bitmap images safe to display inline as `<img>` (user-uploaded SVG renders as a file chip instead). */
export function isRenderableInlineImageMime(mediaType: string): boolean {
  const mime = bare(mediaType);
  return mime.startsWith("image/") && mime !== "image/svg+xml";
}

export function isVideoMime(mediaType: string): boolean {
  const mime = bare(mediaType);
  return mime.startsWith("video/");
}

export function isSvgMime(mediaType: string): boolean {
  const mime = bare(mediaType);
  return mime === "image/svg+xml";
}
