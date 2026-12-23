// Core file types, MIME sniffing, inline XSS disposition policy, and image header inspection for `src/files/`.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { basename, extname } from "node:path";
import type { FileObject } from "../protocol.ts";

export type { FileObject };

export const FILE_ID_RE = /^[0-9a-f]{64}$/;
/**
 * What a person may attach: the size of one file, of whatever type, and how many go with a message. Defined only here;
 * the apps read them from `welcome` (`HostInfo.uploads`).
 */
export const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
export const MAX_MESSAGE_FILES = 12;
/** The largest file on the host that Gooko keeps a copy of because a reply links or shows it, and the largest video. */
export const MAX_KEPT_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_KEPT_VIDEO_BYTES = 200 * 1024 * 1024;
export const MAX_AVATAR_SOURCE_BYTES = 30 * 1024 * 1024;
export const MAX_INLINE_PI_IMAGE_BYTES = 5 * 1024 * 1024;
export const AVATAR_MAX_PX = 512;
export const FILE_SCANNER_VERSION = 1;
export const FILE_SCAN_MAX_ATTEMPTS = 5;
export const FILE_SCAN_RETRY_WINDOW_MS = 7 * 86_400_000;

export type FileRole = "upload" | "markdown_media" | "markdown_file" | "markdown_dir" | "tool_inline" | "tool_path" | "avatar";

export interface StoredFileRecord {
  readonly id: string;
  readonly sniffedType: string | null;
  readonly size: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly durationMs: number | null;
  readonly frames: readonly number[] | null;
  readonly createdAt: number;
}

export interface FileRefRow {
  readonly id: number;
  readonly fileId: string | null;
  readonly conversationId: string;
  readonly entryId: string;
  readonly role: FileRole;
  readonly name: string;
  readonly mediaType: string;
  readonly target: string | null;
  readonly sourcePath: string | null;
  readonly createdAt: number;
  readonly file?: StoredFileRecord;
}

export interface ConversationFileItem {
  readonly refId: number;
  readonly entryId: string;
  readonly role: FileRole;
  readonly createdAt: number;
  readonly file: FileObject;
}

export interface FileScanState {
  readonly state: string;
  readonly attempts: number;
  readonly scanner: number;
  readonly scannedAt: number | null;
}

export const IMAGE_MIMES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
};

export const VIDEO_MIMES: Readonly<Record<string, string>> = {
  ".mp4": "video/mp4",
  ".m4v": "video/x-m4v",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

export const PI_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export const INLINE_SAFE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp", "application/pdf", "text/plain"]);

export const SVG_SANDBOX_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

const EXTRA_MIMES: Readonly<Record<string, string>> = {
  ...IMAGE_MIMES,
  ...VIDEO_MIMES,
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".pdf": "application/pdf",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".html": "text/html",
  ".htm": "text/html",
  ".xhtml": "application/xhtml+xml",
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".cjs": "text/javascript",
  ".ts": "text/typescript",
  ".tsx": "text/typescript",
  ".jsx": "text/javascript",
  ".xml": "application/xml",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".toml": "application/toml",
  ".sh": "text/x-shellscript",
  ".zsh": "text/x-shellscript",
  ".bash": "text/x-shellscript",
  ".py": "text/x-python",
  ".rs": "text/x-rust",
  ".go": "text/x-go",
  ".c": "text/x-c",
  ".h": "text/x-c",
  ".cpp": "text/x-c++",
  ".swift": "text/x-swift",
  ".sql": "application/sql",
  ".log": "text/plain",
  ".diff": "text/x-diff",
  ".patch": "text/x-diff",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".tar": "application/x-tar",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xls": "application/vnd.ms-excel",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".json",
  ".csv",
  ".tsv",
  ".html",
  ".htm",
  ".css",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".xml",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".conf",
  ".env",
  ".sh",
  ".zsh",
  ".bash",
  ".py",
  ".rs",
  ".go",
  ".c",
  ".h",
  ".cpp",
  ".hpp",
  ".swift",
  ".java",
  ".kt",
  ".rb",
  ".php",
  ".sql",
  ".log",
  ".diff",
  ".patch",
  ".gitignore",
]);

export function videoMimeForPath(path: string): string | undefined {
  return VIDEO_MIMES[extname(path).toLowerCase()];
}

export function fileMimeForPath(path: string): string {
  const ext = extname(path).toLowerCase();
  return EXTRA_MIMES[ext] ?? (TEXT_EXTENSIONS.has(ext) ? "text/plain" : "application/octet-stream");
}

/** Strict magic-byte check for HEIC/HEIF containers (never trusts file extensions alone). */
export function isHeicBytes(buf: Buffer): boolean {
  return buf.length >= 12 && buf.toString("latin1", 4, 8) === "ftyp" && /^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/i.test(buf.toString("latin1", 8, 12));
}

/** Magic-byte sniffer for images, HEIC, videos, PDF, and audio. Never trusts client Content-Type headers. */
export function sniffMimeFromBytes(buf: Buffer): string | undefined {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return "image/png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 6 && (buf.subarray(0, 6).toString("ascii") === "GIF87a" || buf.subarray(0, 6).toString("ascii") === "GIF89a")) {
    return "image/gif";
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  if (buf.length >= 26 && buf.subarray(0, 2).toString("ascii") === "BM") return "image/bmp";
  if (buf.length >= 5 && buf.subarray(0, 5).toString("ascii") === "%PDF-") return "application/pdf";
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return "video/webm";
  if (buf.length >= 12 && buf.subarray(4, 8).toString("ascii") === "ftyp") {
    const brand = buf.subarray(8, 12).toString("latin1").toLowerCase();
    if (/^avi[fs]$/.test(brand)) return "image/avif";
    if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(brand)) return "image/heic";
    if (brand === "qt  ") return "video/quicktime";
    if (brand === "m4v ") return "video/x-m4v";
    if (brand === "m4a ") return "audio/mp4";
    if (/^(isom|iso2|iso5|iso6|mp41|mp42|avc1|dash|mp71|msnv|ndas|ndsc|ndsh|ndsm|ndsp|ndss|ndxc|ndxh|ndxm|ndxp|ndxs)$/.test(brand)) {
      return "video/mp4";
    }
  }
  return undefined;
}

/** Only formats whose bytes prove they are raster images (excludes SVG and HEIC). */
export function sniffRasterImageMime(buf: Buffer): string | undefined {
  const mime = sniffMimeFromBytes(buf);
  return mime?.startsWith("image/") && mime !== "image/heic" && mime !== "image/heif" ? mime : undefined;
}

/** Resolves final display MIME type from server-sniffed magic bytes and filename extension allowlist. */
export function resolveDisplayMediaType(sniffedType: string | null | undefined, name: string): string {
  if (sniffedType) {
    // Allow .mov/.m4v container refinement when generic mp4 ftyp was sniffed.
    if (sniffedType === "video/mp4") {
      const byExt = videoMimeForPath(name);
      if (byExt) return byExt;
    }
    return sniffedType;
  }
  return fileMimeForPath(name);
}

/**
 * Enforces the inline XSS policy shared by `/v1/files/:id` and `/v1/fs`:
 * - Only safe raster images, video, audio, PDF, and plain text may render inline without sandbox.
 * - SVG may render inline ONLY with a strict sandbox CSP header.
 * - HTML, XML, JS, and all other active/unknown types are ALWAYS forced to `attachment`.
 */
export function resolveDisposition(
  mediaType: string,
  name: string,
  requested: string | null | undefined,
): { readonly contentDisposition: string; readonly csp?: string } {
  const clean = safeFileName(name);
  const encoded = encodeURIComponent(clean);
  const wantInline = requested === "inline";
  if (mediaType === "image/svg+xml") {
    return {
      contentDisposition: `${wantInline ? "inline" : "attachment"}; filename*=UTF-8''${encoded}`,
      csp: SVG_SANDBOX_CSP,
    };
  }
  const allowInline = wantInline && (INLINE_SAFE_MIMES.has(mediaType) || mediaType.startsWith("video/") || mediaType.startsWith("audio/"));
  return {
    contentDisposition: `${allowInline ? "inline" : "attachment"}; filename*=UTF-8''${encoded}`,
  };
}

/** Truncates a well-formed string by whole Unicode code points so its UTF-8 byte length stays within `maxBytes`. */
function truncateUtf8(str: string, maxBytes: number): string {
  if (Buffer.byteLength(str, "utf8") <= maxBytes) return str;
  let out = "";
  let bytes = 0;
  for (const ch of str) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (bytes + chBytes > maxBytes) break;
    out += ch;
    bytes += chBytes;
  }
  return out;
}

const MAX_SAFE_FILENAME_UTF8_BYTES = 180;

export function safeFileName(name: string): string {
  const wellFormed = typeof name.toWellFormed === "function" ? name.toWellFormed() : name.replace(/[\uD800-\uDFFF]/g, "_");
  let cleaned = "";
  for (const ch of basename(wellFormed)) {
    const code = ch.codePointAt(0) ?? 0;
    const isBidi = (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);
    cleaned += code < 32 || code === 0x7f || isBidi || ch === "/" || ch === "\\" ? "_" : ch;
  }
  const trimmed = cleaned.trim();
  const rawExt = extname(trimmed);
  const ext = Buffer.byteLength(rawExt, "utf8") <= 16 ? rawExt : "";
  const stem = ext ? trimmed.slice(0, -ext.length) : trimmed;
  const maxStemBytes = Math.max(1, MAX_SAFE_FILENAME_UTF8_BYTES - Buffer.byteLength(ext, "utf8"));
  const clipped = `${truncateUtf8(stem, maxStemBytes)}${ext}`.trim();
  return clipped && clipped !== "." && clipped !== ".." ? clipped : "attachment";
}

function exifOrientation(buf: Buffer, start: number, end: number): number | undefined {
  if (buf.subarray(start, start + 6).toString("binary") !== "Exif\0\0") return undefined;
  const tiff = start + 6;
  if (tiff + 8 > end) return undefined;
  const order = buf.subarray(tiff, tiff + 2).toString("ascii");
  if (order !== "II" && order !== "MM") return undefined;
  const u16 = (at: number) => (order === "II" ? buf.readUInt16LE(at) : buf.readUInt16BE(at));
  const u32 = (at: number) => (order === "II" ? buf.readUInt32LE(at) : buf.readUInt32BE(at));
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > end) return undefined;
  const count = u16(ifd);
  for (let k = 0; k < count; k++) {
    const at = ifd + 2 + k * 12;
    if (at + 12 > end) return undefined;
    if (u16(at) === 0x0112) return u16(at + 8);
  }
  return undefined;
}

/** Pixel size as displayed (EXIF rotation applied) from the header of a PNG, GIF, JPEG, WebP or BMP; undefined if unknown. */
export function imageSize(buf: Buffer): { readonly width: number; readonly height: number } | undefined {
  const ok = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : undefined);
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47 && buf.subarray(12, 16).toString("ascii") === "IHDR") {
    return ok(buf.readUInt32BE(16), buf.readUInt32BE(20));
  }
  if (buf.length >= 10 && buf.subarray(0, 3).toString("ascii") === "GIF") return ok(buf.readUInt16LE(6), buf.readUInt16LE(8));
  if (buf.length >= 30 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") {
    const chunk = buf.subarray(12, 16).toString("ascii");
    if (chunk === "VP8 ") return ok(buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff);
    if (chunk === "VP8L") {
      const bits = buf.readUInt32LE(21);
      return ok((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
    }
    if (chunk === "VP8X") return ok(buf.readUIntLE(24, 3) + 1, buf.readUIntLE(27, 3) + 1);
    return undefined;
  }
  if (buf.length >= 26 && buf.subarray(0, 2).toString("ascii") === "BM") {
    if (buf.readUInt32LE(14) === 12) return ok(buf.readUInt16LE(18), buf.readUInt16LE(20));
    return ok(buf.readInt32LE(18), Math.abs(buf.readInt32LE(22)));
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    let orientation: number | undefined;
    while (i + 3 < buf.length) {
      if (buf[i] !== 0xff) return undefined;
      const marker = buf[i + 1]!;
      if (marker === 0xff) {
        i += 1;
        continue;
      }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        i += 2;
        continue;
      }
      const length = buf.readUInt16BE(i + 2);
      if (length < 2) return undefined;
      if (marker === 0xe1 && orientation === undefined) orientation = exifOrientation(buf, i + 4, Math.min(buf.length, i + 2 + length));
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        if (i + 9 > buf.length) return undefined;
        const height = buf.readUInt16BE(i + 5);
        const width = buf.readUInt16BE(i + 7);
        return orientation !== undefined && orientation >= 5 && orientation <= 8 ? ok(height, width) : ok(width, height);
      }
      i += 2 + length;
    }
  }
  return undefined;
}

/** Walks PNG chunk headers up to `IDAT` to detect alpha channels (IHDR colorType 4/6) or palette transparency (`tRNS`). */
export function pngHasAlpha(file: string): boolean {
  try {
    const fd = openSync(file, "r");
    try {
      const size = fstatSync(fd).size;
      if (size < 33) return false;
      const head = Buffer.alloc(33);
      if (readSync(fd, head, 0, 33, 0) < 33) return false;
      if (head[0] !== 0x89 || head[1] !== 0x50 || head[2] !== 0x4e || head[3] !== 0x47) return false;
      const colorType = head[25];
      if (colorType === 4 || colorType === 6) return true;
      let pos = 8;
      const chunkHdr = Buffer.alloc(8);
      for (let i = 0; i < 64 && pos + 8 <= size; i += 1) {
        if (readSync(fd, chunkHdr, 0, 8, pos) < 8) break;
        const length = chunkHdr.readUInt32BE(0);
        const type = chunkHdr.toString("ascii", 4, 8);
        if (type === "tRNS") return true;
        if (type === "IDAT" || type === "IEND") return false;
        pos += 12 + length;
      }
      return false;
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
}

export function fileScanAction(record: FileScanState | undefined, now = Date.now()): "skip" | "first" | "rescan" {
  if (!record) return "first";
  if (record.scanner < FILE_SCANNER_VERSION) return "rescan";
  if (record.state === "done") return "skip";
  if (record.attempts >= FILE_SCAN_MAX_ATTEMPTS) return "skip";
  if (record.scannedAt !== null && now - record.scannedAt >= FILE_SCAN_RETRY_WINDOW_MS) return "skip";
  return "rescan";
}

export function toFileObject(ref: FileRefRow): FileObject | undefined {
  if (!ref.fileId || !ref.file) return undefined;
  return {
    id: ref.fileId,
    name: ref.name,
    mediaType: ref.mediaType,
    size: ref.file.size,
    ...(ref.file.width && ref.file.height ? { width: ref.file.width, height: ref.file.height } : {}),
    ...(ref.file.durationMs ? { durationMs: ref.file.durationMs } : {}),
    ...(ref.file.frames?.length ? { frames: ref.file.frames } : {}),
    ...(ref.sourcePath && ref.role !== "upload" && ref.role !== "avatar" ? { sourcePath: ref.sourcePath } : {}),
  };
}
