// One file the window can show or act on, wherever it was met (a link, an attachment, a picture, a folder's row), and
// how its bytes are fetched.
import { baseMediaType, extensionOf, type FilePreviewKind, filePreviewKind, isOversizedImage } from "../../../../src/shared/file-preview.ts";
import { t } from "../i18n.ts";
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
export const extensionLabel = (name: string): string | undefined => extensionOf(name).toUpperCase() || undefined;

/** The addresses to try for a file, best first. */
export function sourceUrls(source: FileSource): string[] {
  const kept = source.fileId ? fileResolver.fileUrl(source.fileId) : undefined;
  const live = source.path ? fileResolver.fsUrl(source.path, "file") : undefined;
  return [source.url, live, kept].filter((url): url is string => Boolean(url));
}

/** The message of a failed `gooko-file://` answer: the server's `{ error }`, or the proxy's plain text. */
export async function fileErrorMessage(res: Response): Promise<string> {
  const body = await res.text().catch(() => "");
  try {
    return (JSON.parse(body) as { error?: string }).error ?? body;
  } catch {
    return body || `HTTP ${res.status}`;
  }
}

export interface OpenedFile {
  readonly response: Response;
  /** The address that answered. */
  readonly url: string;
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
        const mediaType = baseMediaType(response.headers.get("content-type") ?? source.mediaType) || "application/octet-stream";
        return { response, url, mediaType, copy: i > 0 && Boolean(source.path) && !source.url };
      }
      reason = await fileErrorMessage(response);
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

/** The most of a text that is drawn at once: a log of a few hundred thousand short lines would freeze the window. */
export const MAX_TEXT_LINES = 10_000;
/** Markdown is parsed and laid out whole, which takes far longer than plain lines. */
const MAX_MARKDOWN_CHARS = 100_000;

export function firstLines(text: string, count: number): { readonly text: string; readonly cut: boolean } {
  let at = -1;
  for (let line = 0; line < count; line += 1) {
    at = text.indexOf("\n", at + 1);
    if (at < 0) return { text, cut: false };
  }
  return at + 1 < text.length ? { text: text.slice(0, at), cut: true } : { text, cut: false };
}

/** The start of a long Markdown file, up to the end of a paragraph where there is one. */
export function markdownStart(text: string): { readonly text: string; readonly cut: boolean } {
  if (text.length <= MAX_MARKDOWN_CHARS) return { text, cut: false };
  const end = text.lastIndexOf("\n\n", MAX_MARKDOWN_CHARS);
  return { text: text.slice(0, end > MAX_MARKDOWN_CHARS / 2 ? end : MAX_MARKDOWN_CHARS), cut: true };
}

/**
 * Loads a picture until its size is known, which is before it is drawn; undefined when it cannot be. `readable` when its
 * pixels are to be read back.
 */
export async function measureImage(url: string, { readable = false } = {}): Promise<HTMLImageElement | undefined> {
  const image = new Image();
  if (readable) image.crossOrigin = "anonymous";
  const failed = new Promise<"failed">((resolve) => {
    image.onerror = () => resolve("failed");
  });
  image.src = url;
  while (!image.naturalWidth) {
    // The size comes with the first bytes; no event says so.
    const state = await Promise.race([failed, new Promise((resolve) => setTimeout(resolve, 20))]);
    if (state === "failed" || (image.complete && !image.naturalWidth)) return undefined;
  }
  return image;
}

/** Hands bytes to the browser's download; its address lives on for a while, for one that asks where to save. */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Converts an image URL to PNG Blob via canvas and writes it to the system clipboard. */
export async function copyImageToClipboard(url: string): Promise<void> {
  const img = await measureImage(url, { readable: true });
  if (img && isOversizedImage(img.naturalWidth, img.naturalHeight)) {
    img.src = "";
    throw new Error(t("media.imageTooLarge"));
  }
  await img?.decode();
  if (!img) throw new Error("failed to decode image");
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth || 1;
  canvas.height = img.naturalHeight || 1;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  ctx.drawImage(img, 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode failed"))), "image/png");
  });
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}
