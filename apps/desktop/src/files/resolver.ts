// Unified Desktop file URI parser, transport resolver (`gooko://` -> `gooko-file://`),
// clipboard humanizer, and binary HTTPS uploader.
import type { FileObject } from "../../../../src/protocol.ts";
import { fenceReader } from "../../../../src/shared/markdown-fences.ts";
import { t } from "../i18n.ts";

export const FILE_ID_RE = /^[0-9a-f]{64}$/;
const LINE_FRAGMENT_RE = /^L?(\d+)(?:-L?(\d+))?$/i;
const GOOKO_FILE_URI_GLOBAL_RE = /gooko:\/\/files\/([0-9a-f]{64})(#L?\d+(?:-L?\d+)?)?/gi;
const GOOKO_FS_URI_GLOBAL_RE = /gooko:\/\/fs\/?\?([^\s)>\]"']+)/gi;

export interface FileUploadBridge {
  hasFileProtocol?(): boolean;
  getPathForFile?(file: File): string | undefined;
  uploadBinary?(payload: {
    readonly uploadKey: string;
    readonly conversation: string;
    readonly name: string;
    readonly mimeType?: string;
    readonly purpose?: "attachment" | "avatar";
    readonly bytes?: Uint8Array;
    readonly filePath?: string;
  }): Promise<FileObject>;
  onUploadProgress?(listener: (payload: { readonly uploadKey: string; readonly progress: number }) => void): () => void;
  cancelUpload?(uploadKey: string): void;
}

export interface UploadOptions {
  readonly purpose?: "attachment" | "avatar";
  /** 0..1 */
  readonly onProgress?: (progress: number) => void;
  /** Stops the upload; what was sent of it is dropped by the server. */
  readonly signal?: AbortSignal;
}

export interface FileTransport {
  fileUrl(id: string, opts?: { readonly variant?: "thumb"; readonly disposition?: "inline" | "attachment" }): string | undefined;
  fsUrl(path: string, kind?: "file" | "dir"): string;
  conversationFilesUrl(conversationId: string, opts?: { readonly role?: string; readonly limit?: number; readonly cursor?: string }): string;
}

export const electronFileTransport: FileTransport = {
  fileUrl(id, opts) {
    if (!FILE_ID_RE.test(id)) return undefined;
    const qs = new URLSearchParams();
    if (opts?.variant === "thumb") qs.set("variant", "thumb");
    if (opts?.disposition === "inline" || opts?.disposition === "attachment") qs.set("disposition", opts.disposition);
    const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
    return `gooko-file://files/${id}${suffix}`;
  },
  fsUrl(path, kind) {
    const qs = new URLSearchParams({ path });
    if (kind === "file" || kind === "dir") qs.set("kind", kind);
    return `gooko-file://fs/?${qs.toString()}`;
  },
  conversationFilesUrl(conversationId, opts) {
    const qs = new URLSearchParams();
    if (opts?.role) qs.set("role", opts.role);
    if (typeof opts?.limit === "number") qs.set("limit", String(opts.limit));
    if (opts?.cursor) qs.set("cursor", opts.cursor);
    const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
    return `gooko-file://conversations/${encodeURIComponent(conversationId)}/files${suffix}`;
  },
};

export type ParsedGookoUri =
  | { readonly kind: "file"; readonly id: string; readonly fragment?: string; readonly line?: number; readonly lineEnd?: number }
  | { readonly kind: "fs"; readonly path: string; readonly fsKind?: "file" | "dir"; readonly line?: number; readonly lineEnd?: number }
  | { readonly kind: "pending"; readonly targetKind: "img" | "link"; readonly name: string }
  | { readonly kind: "unknown"; readonly raw: string };

function parseLineFragment(hash: string): { readonly fragment?: string; readonly line?: number; readonly lineEnd?: number } {
  const clean = hash.replace(/^#/, "");
  if (!clean) return {};
  const match = LINE_FRAGMENT_RE.exec(clean);
  if (!match) return {};
  const line = Number(match[1]);
  const lineEnd = match[2] ? Number(match[2]) : undefined;
  return {
    fragment: `#${clean}`,
    ...(Number.isInteger(line) && line > 0 ? { line } : {}),
    ...(lineEnd !== undefined && Number.isInteger(lineEnd) && lineEnd >= line ? { lineEnd } : {}),
  };
}

/** Parses any `gooko:` URI (case-insensitive) into a typed descriptor; returns `undefined` for non-`gooko:` URLs. */
export function parseGookoUri(raw: string): ParsedGookoUri | undefined {
  if (!/^gooko:/i.test(raw)) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { kind: "unknown", raw };
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "files") {
    const id = parsed.pathname.replace(/^\/+/, "").toLowerCase();
    if (!FILE_ID_RE.test(id)) return { kind: "unknown", raw };
    return { kind: "file", id, ...parseLineFragment(parsed.hash) };
  }
  if (host === "fs") {
    const targetPath = parsed.searchParams.get("path");
    if (!targetPath) return { kind: "unknown", raw };
    const rawKind = parsed.searchParams.get("kind");
    const fsKind = rawKind === "dir" || rawKind === "file" ? rawKind : undefined;
    return { kind: "fs", path: targetPath, ...(fsKind ? { fsKind } : {}), ...parseLineFragment(parsed.hash) };
  }
  if (host === "pending") {
    const rawKind = parsed.searchParams.get("kind");
    const targetKind = rawKind === "img" ? "img" : "link";
    const name = parsed.searchParams.get("name") ?? "";
    return { kind: "pending", targetKind, name };
  }
  return { kind: "unknown", raw };
}

export class FileResolver {
  #transport: FileTransport;

  constructor(transport: FileTransport = electronFileTransport) {
    this.#transport = transport;
  }

  setTransport(transport: FileTransport): void {
    this.#transport = transport;
  }

  fileUrl(id: string, opts?: { readonly variant?: "thumb"; readonly disposition?: "inline" | "attachment" }): string | undefined {
    return this.#transport.fileUrl(id, opts);
  }

  thumbUrl(id: string): string | undefined {
    return this.#transport.fileUrl(id, { variant: "thumb" });
  }

  fsUrl(path: string, kind?: "file" | "dir"): string {
    return this.#transport.fsUrl(path, kind);
  }

  conversationFilesUrl(conversationId: string, opts?: { readonly role?: string; readonly limit?: number; readonly cursor?: string }): string {
    return this.#transport.conversationFilesUrl(conversationId, opts);
  }
}

export const fileResolver = new FileResolver();

/** True for bitmap images safe to display inline as `<img>` (user-uploaded SVG renders as a file chip instead). */
export function isRenderableInlineImageMime(mediaType: string): boolean {
  const mime = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  return mime.startsWith("image/") && mime !== "image/svg+xml";
}

export function isVideoMime(mediaType: string): boolean {
  const mime = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  return mime.startsWith("video/");
}

export function isSvgMime(mediaType: string): boolean {
  const mime = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  return mime === "image/svg+xml";
}

function formatHumanizedTarget(target: string, source: string, offset: number): string {
  // Inside Markdown `](...)` destinations, wrap paths with whitespace or parentheses in `<...>` so link syntax stays valid.
  const inMdDest = offset >= 2 && source.slice(offset - 2, offset) === "](";
  if (inMdDest && /[\s()]/.test(target)) return `<${target}>`;
  return target;
}

function humanizeSegment(segment: string, files?: Readonly<Record<string, FileObject>>): string {
  const afterFiles = segment.replace(GOOKO_FILE_URI_GLOBAL_RE, (full, id: string, fragment: string | undefined, offset: number, src: string) => {
    const file = files?.[id.toLowerCase()];
    if (!file) return full;
    const label = file.sourcePath || file.name;
    return formatHumanizedTarget(`${label}${fragment ?? ""}`, src, offset);
  });
  return afterFiles.replace(GOOKO_FS_URI_GLOBAL_RE, (full, queryAndHash: string, offset: number, src: string) => {
    const hashIdx = queryAndHash.indexOf("#");
    const query = hashIdx >= 0 ? queryAndHash.slice(0, hashIdx) : queryAndHash;
    const hash = hashIdx >= 0 ? queryAndHash.slice(hashIdx) : "";
    try {
      const params = new URLSearchParams(query);
      const targetPath = params.get("path");
      if (!targetPath) return full;
      return formatHumanizedTarget(`${targetPath}${hash}`, src, offset);
    } catch {
      return full;
    }
  });
}

function humanizeLineOutsideInlineCode(line: string, files?: Readonly<Record<string, FileObject>>): string {
  if (!/gooko:\/\//i.test(line)) return line;
  if (!line.includes("`")) return humanizeSegment(line, files);
  let out = "";
  let i = 0;
  let plainStart = 0;
  while (i < line.length) {
    if (line[i] !== "`") {
      i += 1;
      continue;
    }
    let ticks = 1;
    while (i + ticks < line.length && line[i + ticks] === "`") ticks += 1;
    const close = line.indexOf("`".repeat(ticks), i + ticks);
    if (close < 0) {
      i += ticks;
      continue;
    }
    out += humanizeSegment(line.slice(plainStart, i), files);
    out += line.slice(i, close + ticks);
    i = close + ticks;
    plainStart = i;
  }
  if (plainStart < line.length) out += humanizeSegment(line.slice(plainStart), files);
  return out;
}

/** Rewrites internal `gooko://files/<id>` and `gooko://fs?path=...` URIs back to human-readable paths/names for copy/export. */
export function humanizeGookoUris(markdown: string, files?: Readonly<Record<string, FileObject>>): string {
  if (!markdown || !/gooko:\/\//i.test(markdown)) return markdown;
  const inFence = fenceReader();
  return markdown
    .split("\n")
    .map((line) => (inFence(line) ? line : humanizeLineOutsideInlineCode(line, files)))
    .join("\n");
}

/** Uploads a File over Electron's pinned-TLS binary HTTPS (`POST /v1/files`). */
export async function uploadFileViaBridge(bridge: FileUploadBridge | undefined, conversation: string, file: File, opts?: UploadOptions): Promise<FileObject> {
  if (!bridge?.uploadBinary) {
    throw new Error(t("error.notConnected"));
  }
  const fallbackExt = file.type
    .split("/")[1]
    ?.replace(/^svg\+xml$/i, "svg")
    .replace(/[^a-z0-9]/gi, "");
  const uploadName = file.name || (fallbackExt ? `attachment.${fallbackExt.toLowerCase()}` : "attachment");
  const uploadKey = `up-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const off = opts?.onProgress
    ? bridge.onUploadProgress?.((evt) => {
        if (evt.uploadKey === uploadKey) opts.onProgress?.(evt.progress);
      })
    : undefined;
  const cancel = () => bridge.cancelUpload?.(uploadKey);
  opts?.signal?.addEventListener("abort", cancel, { once: true });
  try {
    const filePath = bridge.getPathForFile?.(file);
    const bytes = filePath ? undefined : new Uint8Array(await file.arrayBuffer());
    opts?.signal?.throwIfAborted();
    const uploaded = await bridge.uploadBinary({
      uploadKey,
      conversation,
      name: uploadName,
      mimeType: file.type || undefined,
      ...(opts?.purpose ? { purpose: opts.purpose } : {}),
      ...(filePath ? { filePath } : { bytes }),
    });
    opts?.onProgress?.(1);
    return uploaded;
  } finally {
    opts?.signal?.removeEventListener("abort", cancel);
    off?.();
  }
}
