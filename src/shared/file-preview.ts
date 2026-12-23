// How a file is previewed, by its name and media type. One table (file-preview.json) for the server's thumbnails, the
// desktop app and the iOS app, which reads the same JSON from its bundle (`FilePreviewRules.swift`).
import RULES from "./file-preview.json" with { type: "json" };

export type FilePreviewKind = keyof typeof RULES.extensions | "unknown";

const KIND_BY_EXT = new Map<string, FilePreviewKind>(
  Object.entries(RULES.extensions).flatMap(([kind, exts]) => exts.map((ext) => [ext, kind as FilePreviewKind] as const)),
);
const TEXT_NAMES = new Set(RULES.textNames);
const TEXT_MEDIA_TYPES = new Set(["application/json", "application/xml", "application/yaml", "application/toml", "application/sql"]);

/** The side of the square a tall picture is cut to in a conversation, in points. */
export const TALL_IMAGE_BOX = RULES.tallImage.box;

/** A long screenshot or poster: shown cut to its top in a conversation, and by width with scrolling when opened. */
export function isTallImage(width: number, height: number): boolean {
  return width > 0 && height / width > RULES.tallImage.ratio;
}

function kindOfMediaType(mediaType: string | undefined): FilePreviewKind {
  const mime = mediaType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime === "image/svg+xml") return "svg";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "application/pdf") return "pdf";
  if (mime === "text/html") return "web";
  if (mime.startsWith("text/") || TEXT_MEDIA_TYPES.has(mime)) return "text";
  return "unknown";
}

/** The extension names the kind (a `.ts` is code, whatever its bytes look like); without a known one, the media type does. */
export function filePreviewKind(name: string, mediaType?: string): FilePreviewKind {
  const base = name.split("/").pop()?.toLowerCase() ?? "";
  const dot = base.lastIndexOf(".");
  const byExt = dot >= 0 ? KIND_BY_EXT.get(base.slice(dot + 1)) : undefined;
  if (byExt) return byExt;
  return TEXT_NAMES.has(base) ? "text" : kindOfMediaType(mediaType);
}
