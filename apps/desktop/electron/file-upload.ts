// Native binary file upload over pinned TLS (`POST /v1/files`), and the IPC the window uploads through.
import fs from "node:fs";
import https from "node:https";
import type { FileObject } from "../../../src/protocol.ts";
import { handleIpc, type IpcRegistrar, onIpc, sendIpcEvent, type Trusted } from "./ipc-main.ts";
import { say, textLanguage } from "./main-text.ts";
import { agentForFingerprint, attachPinCheck, type HttpTarget, unbracketHost } from "./pinned-https.ts";

export interface UploadRequest {
  conversation: string;
  name: string;
  mimeType?: string;
  purpose?: "attachment" | "avatar";
  bytes?: Uint8Array;
  filePath?: string;
  onProgress?: (progress: number) => void;
  signal?: AbortSignal;
}

export interface FileIpcDeps {
  ipcMain: IpcRegistrar;
  trusted: Trusted;
  getTarget: () => HttpTarget | undefined;
  onOnline?: () => void;
}

/** What `gooko:uploadBinary` reads of its payload, each field checked before use. */
interface UncheckedUpload {
  readonly uploadKey?: unknown;
  readonly conversation?: unknown;
  readonly name?: unknown;
  readonly mimeType?: unknown;
  readonly purpose?: unknown;
  readonly bytes?: unknown;
  readonly filePath?: unknown;
}

/** The window that asked, as far as progress needs it. */
interface ProgressTarget {
  isDestroyed(): boolean;
  send(channel: string, ...args: unknown[]): void;
}

function isProgressTarget(sender: object): sender is ProgressTarget {
  return "isDestroyed" in sender && typeof sender.isDestroyed === "function" && "send" in sender && typeof sender.send === "function";
}

/** Uploads raw binary bytes (or a local file path) over pinned-TLS `POST /v1/files` with byte-level progress. */
export function uploadBinaryPinned(
  target: HttpTarget | undefined,
  { conversation, name, mimeType, purpose, bytes, filePath, onProgress, signal }: UploadRequest,
): Promise<FileObject> {
  return new Promise((resolve, reject) => {
    if (!target) return void reject(new Error("not connected"));
    let parsed: URL;
    try {
      parsed = new URL("/v1/files", target.baseUrl);
    } catch (error) {
      return void reject(error);
    }
    let totalBytes = 0;
    let useFilePath: string | undefined;
    let bodyBuffer: Buffer | undefined;
    try {
      if (filePath && fs.existsSync(filePath)) {
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) return void reject(new Error(say("noFolders")));
        totalBytes = stat.size;
        useFilePath = filePath;
      } else if (bytes) {
        bodyBuffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        totalBytes = bodyBuffer.length;
      } else {
        return void reject(new Error("no upload payload"));
      }
    } catch (error) {
      return void reject(error);
    }

    let verified = false;
    let settled = false;
    let bodyStream: fs.ReadStream | undefined;
    const finish = (fn: () => void, isError = false) => {
      if (settled) return;
      settled = true;
      bodyStream?.destroy();
      if (isError && !req.destroyed) req.destroy();
      fn();
    };
    const headers: Record<string, string> = {
      authorization: `Bearer ${target.token}`,
      "content-type": mimeType || "application/octet-stream",
      "content-length": String(totalBytes),
      "x-gooko-conversation": conversation,
      "x-gooko-filename": encodeURIComponent(name || "attachment"),
      "accept-language": textLanguage(),
    };
    if (purpose === "avatar" || purpose === "attachment") {
      headers["x-gooko-purpose"] = purpose;
    }
    const req = https.request(
      {
        protocol: parsed.protocol,
        hostname: unbracketHost(parsed.hostname),
        port: parsed.port || 443,
        path: parsed.pathname,
        method: "POST",
        agent: agentForFingerprint(target.fp, "upload"),
        rejectUnauthorized: false,
        headers,
        signal,
      },
      (res) => {
        if (!verified) {
          res.destroy();
          return void finish(() => reject(new Error("certificate fingerprint mismatch")), true);
        }
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("error", (err) => finish(() => reject(err), true));
        res.on("close", () => {
          if (!res.complete) finish(() => reject(new Error("upload interrupted")), true);
        });
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          try {
            const body: { file?: FileObject; error?: string } = JSON.parse(raw);
            const file = body.file;
            if ((res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300 && file) {
              onProgress?.(1);
              return void finish(() => resolve(file));
            }
            finish(() => reject(new Error(body.error || `HTTP ${res.statusCode}`)), true);
          } catch {
            finish(() => reject(new Error(`HTTP ${res.statusCode}`)), true);
          }
        });
      },
    );
    req.setTimeout(300_000, () => req.destroy(new Error("upload timeout")));
    req.once("close", () => bodyStream?.destroy());
    req.on("error", (error) => {
      finish(() => reject(error), true);
    });
    req.on("socket", (socket) => {
      attachPinCheck(
        socket,
        target.fp,
        () => {
          if (settled || req.destroyed) return;
          verified = true;
          if (bodyBuffer) {
            const body = bodyBuffer;
            const SLICE = 256 * 1024;
            let sent = 0;
            const pump = () => {
              if (settled || req.destroyed) return;
              while (sent < body.length) {
                const end = Math.min(body.length, sent + SLICE);
                const ok = req.write(body.subarray(sent, end));
                sent = end;
                if (totalBytes > 0) onProgress?.(Math.min(0.95, sent / totalBytes));
                if (!ok) {
                  req.once("drain", pump);
                  return;
                }
              }
              req.end();
            };
            pump();
          } else if (useFilePath) {
            try {
              bodyStream = fs.createReadStream(useFilePath);
            } catch (err) {
              req.destroy(err instanceof Error ? err : new Error(String(err)));
              return;
            }
            let sent = 0;
            bodyStream.on("error", (err) => req.destroy(err));
            bodyStream.on("data", (chunk: string | Buffer) => {
              sent += chunk.length;
              if (totalBytes > 0) onProgress?.(Math.min(0.95, sent / totalBytes));
            });
            bodyStream.pipe(req);
          }
        },
        () => {
          bodyStream?.destroy();
          req.destroy(Object.assign(new Error("certificate fingerprint mismatch"), { code: "FINGERPRINT" }));
        },
      );
    });
  });
}

/** Registers renderer IPC handlers for native binary upload (`gooko:uploadBinary`) and online recovery (`gooko:online`). */
export function registerFileIpc({ ipcMain, trusted, getTarget, onOnline }: FileIpcDeps) {
  /** Uploads under way, by their key, for the window to stop one. */
  const underWay = new Map<string, AbortController>();
  const asked = handleIpc(ipcMain, {
    "gooko:uploadBinary": async (event, rawPayload) => {
      if (!trusted(event) || !rawPayload || typeof rawPayload !== "object") throw new Error("unauthorized");
      const payload: UncheckedUpload = rawPayload;
      const sender = event.sender;
      const uploadKey = typeof payload.uploadKey === "string" ? payload.uploadKey : "";
      const target = getTarget();
      const stop = new AbortController();
      if (uploadKey) underWay.set(uploadKey, stop);
      let sentPercent = -1;
      let sentAt = 0;
      return await uploadBinaryPinned(target, {
        conversation: String(payload.conversation ?? ""),
        name: String(payload.name ?? "attachment"),
        mimeType: typeof payload.mimeType === "string" ? payload.mimeType : undefined,
        purpose: payload.purpose === "avatar" || payload.purpose === "attachment" ? payload.purpose : undefined,
        bytes: payload.bytes instanceof Uint8Array ? payload.bytes : undefined,
        filePath: typeof payload.filePath === "string" && payload.filePath ? payload.filePath : undefined,
        signal: stop.signal,
        // A large file is thousands of chunks: the window hears of a new percent, five times a second at most.
        onProgress: (progress) => {
          const percent = Math.floor(progress * 100);
          const now = Date.now();
          if (percent === sentPercent || now - sentAt < 200) return;
          sentPercent = percent;
          sentAt = now;
          if (uploadKey && isProgressTarget(sender) && !sender.isDestroyed()) {
            sendIpcEvent(sender, "gooko:uploadProgress", { uploadKey, progress });
          }
        },
      }).finally(() => underWay.delete(uploadKey));
    },
  });
  const told = onIpc(ipcMain, {
    "gooko:online": (event) => {
      if (trusted(event)) onOnline?.();
    },
    "gooko:cancelUpload": (event, uploadKey) => {
      if (trusted(event) && typeof uploadKey === "string") underWay.get(uploadKey)?.abort();
    },
  });
  return [...asked, ...told];
}
