// The desktop's file transport (`gooko-file://`), media-type checks and binary HTTPS uploader. Reading `gooko://` links is
// src/shared/gooko-uri.ts.
import type { FileObject } from "../../../../src/protocol.ts";
import { FILE_ID_RE } from "../../../../src/shared/gooko-uri.ts";
import { t } from "../i18n.ts";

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

/** Uploads a File over Electron's pinned-TLS binary HTTPS (`POST /v1/files`). */
export async function uploadFileViaBridge(
  bridge: FileUploadBridge | undefined,
  conversation: string,
  file: File,
  opts?: { readonly purpose?: "attachment" | "avatar"; readonly onProgress?: (progress: number) => void },
): Promise<FileObject> {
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
  try {
    const filePath = bridge.getPathForFile?.(file);
    const bytes = filePath ? undefined : new Uint8Array(await file.arrayBuffer());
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
    off?.();
  }
}
