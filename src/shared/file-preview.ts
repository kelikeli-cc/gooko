// How a file is previewed, by its name and media type. One table (file-preview.json) for the server's thumbnails, the
// desktop app and the iOS app, which reads the same JSON from its bundle (`FilePreviewRules.swift`).
import RULES from "./file-preview.json" with { type: "json" };

export type FilePreviewKind = keyof typeof RULES.extensions | "unknown";

const KIND_BY_EXT = new Map<string, FilePreviewKind>(
  Object.entries(RULES.extensions).flatMap(([kind, exts]) => exts.map((ext) => [ext, kind as FilePreviewKind] as const)),
);
const KIND_BY_NAME = new Map<string, FilePreviewKind>(
  Object.entries(RULES.names).flatMap(([kind, names]) => names.map((name) => [name, kind as FilePreviewKind] as const)),
);
const ICONS: Readonly<Record<string, string | undefined>> = RULES.icons;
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
export function filePreviewKind(pathOrName: string, mediaType?: string): FilePreviewKind {
  const name = pathOrName.split("/").pop()?.trim().toLowerCase() ?? "";
  const dot = name.lastIndexOf(".");
  // A leading dot is a hidden file's (`.env`), not an extension's.
  return KIND_BY_NAME.get(name) ?? (dot > 0 ? KIND_BY_EXT.get(name.slice(dot + 1)) : undefined) ?? kindOfMediaType(mediaType);
}

/** The mark of a kind of file (src/shared/link-icons.ts names them); undefined for an unknown one. */
export function filePreviewIcon(kind: FilePreviewKind): string | undefined {
  return ICONS[kind];
}
