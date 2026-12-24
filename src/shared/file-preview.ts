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
const EXT_BY_MEDIA_TYPE = new Map(Object.entries(RULES.mediaTypes));

/** The side of the square a tall picture is cut to in a conversation, in points. */
export const TALL_IMAGE_BOX = RULES.tallImage.box;

/** A long screenshot or poster: shown cut to its top in a conversation, and by width with scrolling when opened. */
export function isTallImage(width: number, height: number): boolean {
  return width > 0 && height / width > RULES.tallImage.ratio;
}

/** Drawn whole it would take hundreds of megabytes (four bytes a pixel): its thumbnail is shown instead, or a card. */
export function isOversizedImage(width: number | null | undefined, height: number | null | undefined): boolean {
  return (width ?? 0) * (height ?? 0) > RULES.maxImagePixels;
}

/** A media type without its parameters: `text/plain` of `Text/Plain; charset=utf-8`. */
export function baseMediaType(mediaType: string | undefined): string {
  return mediaType?.split(";")[0]?.trim().toLowerCase() ?? "";
}

/** The extension of a file's last path part, lower case and without its dot; a leading dot is a hidden file's (`.env`). */
export function extensionOf(pathOrName: string): string {
  const name = pathOrName.slice(pathOrName.lastIndexOf("/") + 1).trim();
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** The extension a file of this type gets when its name has none. */
export function extensionForMediaType(mediaType: string | undefined): string | undefined {
  return EXT_BY_MEDIA_TYPE.get(baseMediaType(mediaType));
}

export function kindOfMediaType(mediaType: string | undefined): FilePreviewKind {
  const ext = extensionForMediaType(mediaType);
  if (ext) return KIND_BY_EXT.get(ext) ?? "unknown";
  const type = baseMediaType(mediaType).split("/")[0];
  return type === "image" || type === "video" || type === "audio" || type === "text" ? type : "unknown";
}

/** The extension names the kind (a `.ts` is code, whatever its bytes look like); without a known one, the media type does. */
export function filePreviewKind(pathOrName: string, mediaType?: string): FilePreviewKind {
  const name = pathOrName
    .slice(pathOrName.lastIndexOf("/") + 1)
    .trim()
    .toLowerCase();
  return KIND_BY_NAME.get(name) ?? KIND_BY_EXT.get(extensionOf(name)) ?? kindOfMediaType(mediaType);
}

/** The kinds a caption can stand for. A name like `LICENSE` or `app.vsix` is a file's own, whatever its bytes look like. */
const CAPTIONED: ReadonlySet<FilePreviewKind> = new Set(["image", "svg", "video", "audio", "pdf", "document", "sheet", "slides"]);

/** The name to save a file under, or give to an app: one that is only a caption gets its type's extension. */
export function fileNameFor(name: string, mediaType: string | undefined): string {
  if (filePreviewKind(name) !== "unknown" || !CAPTIONED.has(kindOfMediaType(mediaType))) return name;
  const ext = extensionForMediaType(mediaType);
  return ext ? `${name}.${ext}` : name;
}

/** `季度报告` of `季度报告.pdf`, for a link that has the file's mark beside it. Code, an archive or a page keeps its whole name. */
export function nameBesideMark(name: string): string {
  const kind = filePreviewKind(name);
  const ext = extensionOf(name);
  return ext && (CAPTIONED.has(kind) || kind === "table") ? name.slice(0, -ext.length - 1) : name;
}

/** The mark of a kind of file (src/shared/link-icons.ts names them); undefined for an unknown one. */
export function filePreviewIcon(kind: FilePreviewKind): string | undefined {
  return ICONS[kind];
}
