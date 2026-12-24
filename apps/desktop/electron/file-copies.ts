// Copies of the server's files on this Mac: what "Open with" and Quick Look are given when the server is on another
// machine, and downloads. The bytes go from the connection to the disk, never through the window, so a file of any size
// takes no memory; the window hears how far it is and can stop it.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import type { App, BrowserWindow, Dialog } from "electron";
import { baseMediaType, fileNameFor } from "../../../src/shared/file-preview.ts";
import type { FileFetch } from "./file-proxy.ts";
import type { FileProgress } from "./ipc-contract.ts";
import { say } from "./main-text.ts";

const copiesDir = () => path.join(os.tmpdir(), "gooko-preview");
/** One copy, and all that are kept, at most: the temporary folder is on the person's disk. */
const MAX_COPIES_BYTES = 2 * 1024 ** 3;
const MAX_COPIES = 50;
const COPY_AGE_MS = 24 * 60 * 60 * 1000;
const PROGRESS_EVERY_MS = 100;

/** A file on the server as the window names it, every field checked. */
interface RemoteFile {
  readonly name: string;
  readonly urls: readonly string[];
  readonly job: string;
}

function remoteFile(raw: unknown): RemoteFile | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const { name, urls, job }: { name?: unknown; urls?: unknown; job?: unknown } = raw;
  if (typeof name !== "string" || typeof job !== "string" || !Array.isArray(urls)) return undefined;
  const usable = urls.filter((url): url is string => typeof url === "string" && url.startsWith("gooko-file://"));
  return usable.length > 0 ? { name, urls: usable, job } : undefined;
}

export interface FileCopiesDeps {
  readonly fetchFile: FileFetch;
  /** Asks where to save a download, `name` being the one it has; undefined when the person cancels. */
  readonly chooseTarget: (name: string) => Promise<string | undefined>;
  /** A download is written, and about to get its name. */
  readonly markDownloaded: (file: string) => Promise<void>;
  /** A download is complete. */
  readonly onDownloaded: (file: string) => void;
}

export type FileCopies = ReturnType<typeof createFileCopies>;

export function createFileCopies({ fetchFile, chooseTarget, markDownloaded, onDownloaded }: FileCopiesDeps) {
  const jobs = new Map<string, AbortController>();

  /** Runs `work` as a job the window can stop; undefined when it did. */
  async function asJob<T>(job: string, work: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
    const controller = new AbortController();
    jobs.set(job, controller);
    try {
      return await work(controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return undefined;
      throw error;
    } finally {
      if (jobs.get(job) === controller) jobs.delete(job);
    }
  }

  /** The first address that answers: a live file that is gone falls back to the copy kept with its message. */
  async function open(urls: readonly string[], signal: AbortSignal, method = "GET"): Promise<Response> {
    let reason = "";
    for (const url of urls) {
      const response = await fetchFile(new Request(url, { method, signal }));
      signal.throwIfAborted();
      if (response.ok) return response;
      const body = await response.text().catch(() => "");
      reason = errorOf(body) || `HTTP ${response.status}`;
    }
    throw new Error(reason);
  }

  return {
    /**
     * Copies the file to a private temporary one and returns its path; undefined when it was stopped, is too large to
     * keep, or `allowed` refuses the name it would get (what an app does with a file goes by its extension).
     */
    async copy(
      raw: unknown,
      allowed: (name: string) => boolean,
      onProgress: (progress: FileProgress) => void,
    ): Promise<{ file: string; name: string } | undefined> {
      const wanted = remoteFile(raw);
      if (!wanted) return undefined;
      return await asJob(wanted.job, async (signal) => {
        const response = await open(wanted.urls, signal);
        const name = path.basename(fileNameFor(wanted.name, baseMediaType(response.headers.get("content-type") ?? undefined)));
        const safeName = safeCopyName(name);
        const size = sizeOf(response);
        if (!allowed(safeName) || size === 0 || (size ?? 0) > MAX_COPIES_BYTES) {
          await response.body?.cancel().catch(() => undefined);
          return undefined;
        }
        const dir = copiesDir();
        await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
        await pruneCopies(dir, size ?? 0);
        const file = path.join(dir, `${Date.now().toString(36)}-${safeName}`);
        await writeBody(response, file, {
          signal,
          maxBytes: MAX_COPIES_BYTES,
          onProgress: (received) => onProgress({ job: wanted.job, received, total: size }),
        });
        return { file, name };
      });
    },

    /** Asks where to save the file and saves it there; the name it got, or undefined when the person cancelled. */
    async download(raw: unknown, onProgress: (progress: FileProgress) => void): Promise<string | undefined> {
      const wanted = remoteFile(raw);
      if (!wanted) throw new Error(say("notConnected"));
      return await asJob(wanted.job, async (signal) => {
        // Asked for its type first: a transfer that waited for the save panel would time out.
        const head = await open(wanted.urls, signal, "HEAD");
        const file = await chooseTarget(plainName(fileNameFor(wanted.name, baseMediaType(head.headers.get("content-type") ?? undefined))));
        if (!file) return undefined;
        const response = await open(wanted.urls, signal);
        const total = sizeOf(response);
        await writeBody(response, file, { signal, onWritten: markDownloaded, onProgress: (received) => onProgress({ job: wanted.job, received, total }) });
        onDownloaded(file);
        return path.basename(file);
      });
    },

    /** This computer is no longer paired: what it was reading stops, and no copy of that server's files stays. */
    clear(): void {
      for (const controller of jobs.values()) controller.abort();
      // Again when a write that was already under way puts its file there meanwhile (ENOTEMPTY).
      fs.rmSync(copiesDir(), { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    },

    stop(job: unknown): void {
      if (typeof job === "string") jobs.get(job)?.abort();
    },
  };
}

/** The copies of the running app: downloads go where its save panel says, first the Downloads folder. */
export function createDesktopFileCopies(
  app: Pick<App, "getPath" | "dock">,
  dialog: Pick<Dialog, "showSaveDialog">,
  getWindow: () => BrowserWindow | null,
  fetchFile: FileFetch,
): FileCopies {
  return createFileCopies({
    fetchFile,
    chooseTarget: (name) => pickSaveFile(dialog, getWindow(), path.join(app.getPath("downloads"), name)),
    markDownloaded,
    onDownloaded: (file) => app.dock?.downloadFinished(file),
  });
}

/** The system's save panel, over the window when there is one; undefined when cancelled. */
export async function pickSaveFile(dialog: Pick<Dialog, "showSaveDialog">, win: BrowserWindow | null, defaultPath: string): Promise<string | undefined> {
  const options = { defaultPath, showsTagField: false };
  const answer = win && !win.isDestroyed() ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
  return answer.canceled ? undefined : answer.filePath || undefined;
}

/** Marks a file as come from elsewhere, as a browser does, so macOS checks a program before it runs it. */
export function markDownloaded(file: string): Promise<void> {
  if (process.platform !== "darwin") return Promise.resolve();
  const mark = `0081;${Math.floor(Date.now() / 1000).toString(16)};Gooko;`;
  return new Promise((resolve, reject) => {
    execFile("/usr/bin/xattr", ["-w", "com.apple.quarantine", mark, file], { timeout: 10_000 }, (error) => (error ? reject(error) : resolve()));
  });
}

/** The server's `{ error }`, or the proxy's plain text. */
function errorOf(body: string): string {
  try {
    const parsed: { error?: unknown } | null = JSON.parse(body);
    return typeof parsed?.error === "string" ? parsed.error : body;
  } catch {
    return body;
  }
}

function sizeOf(response: Response): number | undefined {
  const header = response.headers.get("content-length");
  return header === null ? undefined : Number(header);
}

/** A name that is one path part, whatever the caption it came from holds. */
const plainName = (name: string) =>
  name
    .replace(/[/\\:\p{Cc}]/gu, "_")
    .replace(/^\.+/, "")
    .trim() || "file";

function safeCopyName(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9._\u4e00-\u9fff-]/g, "_") || "file";
  const ext = path.extname(cleaned).toLowerCase();
  const stem = cleaned.slice(0, cleaned.length - ext.length).slice(0, Math.max(1, 120 - ext.length)) || "preview";
  return `${stem}${ext}`;
}

/** Writes an answer's body to `file` under a passing name first, so a stopped or broken transfer leaves no half file. */
async function writeBody(
  response: Response,
  file: string,
  opts: {
    readonly signal: AbortSignal;
    readonly maxBytes?: number;
    readonly onProgress: (received: number) => void;
    readonly onWritten?: (part: string) => Promise<void>;
  },
): Promise<void> {
  const { signal, maxBytes = Number.POSITIVE_INFINITY, onProgress, onWritten } = opts;
  const total = sizeOf(response);
  const part = `${file}.${process.pid}-${Date.now().toString(36)}.part`;
  try {
    if (!response.body) throw new Error(`HTTP ${response.status}`);
    const free = await freeBytes(path.dirname(file));
    if (total !== undefined && free !== undefined && total > free) throw new Error(say("diskFull"));
    let received = 0;
    let told = 0;
    const count = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        received += chunk.length;
        if (received > maxBytes) return done(new Error("too large"));
        const now = Date.now();
        if (now - told >= PROGRESS_EVERY_MS) {
          told = now;
          onProgress(received);
        }
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body as ReadableStream), count, fs.createWriteStream(part, { mode: 0o600, flags: "wx" }), { signal });
    if (total !== undefined && received !== total) throw new Error(say("transferCut"));
    await onWritten?.(part);
    await fs.promises.rename(part, file);
  } catch (error) {
    await response.body?.cancel().catch(() => undefined);
    await fs.promises.rm(part, { force: true });
    // A transfer of unknown size (an export) can only tell from these that it did not get to its end.
    const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
    if (code === "ECONNRESET") throw new Error(say("transferCut"));
    if (code === "ENOSPC") throw new Error(say("diskFull"));
    throw error;
  }
}

async function freeBytes(dir: string): Promise<number | undefined> {
  try {
    const stat = await fs.promises.statfs(dir);
    return stat.bavail * stat.bsize;
  } catch {
    return undefined;
  }
}

/** Makes room for `incoming` bytes: copies older than a day go, then the oldest past the limits. */
async function pruneCopies(dir: string, incoming: number): Promise<void> {
  const entries: { full: string; mtimeMs: number; size: number }[] = [];
  for (const name of await fs.promises.readdir(dir)) {
    const full = path.join(dir, name);
    const stat = await fs.promises.stat(full).catch(() => undefined);
    if (stat) entries.push({ full, mtimeMs: stat.mtimeMs, size: stat.size });
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const cutoff = Date.now() - COPY_AGE_MS;
  let total = incoming;
  for (const [i, entry] of entries.entries()) {
    total += entry.size;
    if (i >= MAX_COPIES - 1 || entry.mtimeMs < cutoff || total > MAX_COPIES_BYTES) await fs.promises.rm(entry.full, { force: true }).catch(() => undefined);
  }
}
