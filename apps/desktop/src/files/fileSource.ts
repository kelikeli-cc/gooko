// One file the window can show or act on, wherever it was met (a link, an attachment, a picture, a folder's row), and
// how its bytes are fetched.
import { type FilePreviewKind, filePreviewKind } from "../../../../src/shared/file-preview.ts";
import { fileResolver } from "./resolver.ts";

export interface FileSource {
  readonly name: string;
  /** Where the file is on the server's machine; that machine may not be this one (`client.isLocal`). */
  readonly path?: string;
  /** The kept copy of a file, by its content's id. */
  readonly fileId?: string;
  /** Exactly the bytes on screen (an open picture): fetched before the live file, which may have changed since. */
  readonly url?: string;
  readonly mediaType?: string;
  readonly size?: number;
}

export const kindOf = (source: FileSource): FilePreviewKind => filePreviewKind(source.name, source.mediaType);

/** `PDF`, `XLSX`: the extension as a label; undefined for a name without one. */
export function extensionLabel(name: string): string | undefined {
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase() : undefined;
}

const EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/avif": ".avif",
  "image/heic": ".heic",
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
  "application/pdf": ".pdf",
};

/** The name to save a file under, or give to an app: one that is only a caption gets its type's extension. */
export function fileNameFor(name: string, mediaType: string | undefined): string {
  return filePreviewKind(name) === "unknown" ? name + (EXTENSIONS[mediaType ?? ""] ?? "") : name;
}

/** The addresses to try for a file, best first. */
export function sourceUrls(source: FileSource): string[] {
  const kept = source.fileId ? fileResolver.fileUrl(source.fileId) : undefined;
  const live = source.path ? fileResolver.fsUrl(source.path, "file") : undefined;
  return [source.url, live, kept].filter((url): url is string => Boolean(url));
}

/** The message of a failed `gooko-file://` answer: the server's `{ error }`, or the proxy's plain text. */
async function failure(res: Response): Promise<string> {
  const body = await res.text().catch(() => "");
  try {
    return (JSON.parse(body) as { error?: string }).error ?? body;
  } catch {
    return body || `HTTP ${res.status}`;
  }
}

export interface OpenedFile {
  readonly response: Response;
  readonly mediaType: string;
  /** The file at `path` is gone or could not be reached: these are the bytes kept with the message. */
  readonly copy: boolean;
}

/** Starts reading a file: the answer's body is still to come, so a caller may look at its type and cancel it. */
export async function openSource(source: FileSource): Promise<OpenedFile> {
  const urls = sourceUrls(source);
  let reason = "unavailable";
  for (const [i, url] of urls.entries()) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        const type = response.headers.get("content-type") ?? source.mediaType ?? "";
        const mediaType = type.split(";")[0]?.trim().toLowerCase() || "application/octet-stream";
        return { response, mediaType, copy: i > 0 && Boolean(source.path) && !source.url };
      }
      reason = await failure(response);
    } catch (err) {
      reason = err instanceof Error ? err.message : String(err);
    }
  }
  throw new Error(reason);
}

/** At most `limit` bytes from the start of an answer; the rest is not downloaded. */
export async function readStart(response: Response, limit: number): Promise<{ bytes: Uint8Array<ArrayBuffer>; cut: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) return { bytes: new Uint8Array(), cut: false };
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total <= limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const cut = total > limit;
  if (cut) void reader.cancel().catch(() => undefined);
  const bytes = new Uint8Array(Math.min(total, limit));
  let at = 0;
  for (const chunk of chunks) {
    const part = chunk.subarray(0, bytes.length - at);
    bytes.set(part, at);
    at += part.byteLength;
  }
  return { bytes, cut };
}

/** The text of a file, or undefined when its bytes are not text. UTF-8, else GB 18030 (what Excel saves a Chinese CSV as). */
export function decodeText(bytes: Uint8Array): string | undefined {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : undefined;
  if (utf16) return new TextDecoder(utf16).decode(bytes);
  if (bytes.includes(0)) return undefined;
  for (const encoding of ["utf-8", "gb18030"]) {
    try {
      // `stream`: a character cut in two at the end of a shortened file is not an error.
      return new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: true });
    } catch {}
  }
  return new TextDecoder().decode(bytes);
}

export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
