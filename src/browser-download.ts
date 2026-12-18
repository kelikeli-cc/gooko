// What a browser download left in a conversation's folder. cua-driver's `browser_download` saves the file under the
// download's GUID (Chrome's `allowAndName`) and answers with that GUID only, and it waits only for a download started
// by the ref's own frame: one that opens in a new tab or a hidden iframe (a console's "Export CSV") arrives at once
// while the driver waits out its deadline and refuses. So Gooko looks at the folder itself: a GUID-named file that
// arrived during the call is the download, named here after its type.
import { execFile } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Chrome's name for a download saved with `allowAndName`. */
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const EXTENSIONS: Readonly<Record<string, string>> = {
  "application/gzip": "gz",
  "application/json": "json",
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/x-gzip": "gz",
  "application/x-tar": "tar",
  "application/xml": "xml",
  "application/zip": "zip",
  "audio/mpeg": "mp3",
  "image/gif": "gif",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/svg+xml": "svg",
  "image/webp": "webp",
  "text/csv": "csv",
  "text/html": "html",
  "text/plain": "txt",
  "text/xml": "xml",
  "video/mp4": "mp4",
};

export interface DownloadedFile {
  readonly path: string;
  readonly bytes: number;
  readonly type?: string;
}

/** The folder's names now, to tell what a download adds. */
export function folderNames(dir: string): ReadonlySet<string> {
  return new Set(existsSync(dir) ? readdirSync(dir) : []);
}

const size = (path: string): number | undefined => {
  try {
    const stat = statSync(path);
    return stat.isFile() ? stat.size : undefined;
  } catch {
    return undefined;
  }
};

async function mimeType(path: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("file", ["-b", "--mime-type", path], { timeout: 3_000 });
    const type = stdout.trim() || undefined;
    // `file` calls a short CSV plain text: lines with the same number of commas are one.
    return type === "text/plain" && looksLikeCsv(path) ? "text/csv" : type;
  } catch {
    return undefined;
  }
}

function looksLikeCsv(path: string): boolean {
  const head = Buffer.alloc(4096);
  const fd = openSync(path, "r");
  const read = (() => {
    try {
      return readSync(fd, head, 0, head.length, 0);
    } finally {
      closeSync(fd);
    }
  })();
  const lines = head.subarray(0, read).toString("utf8").split(/\r?\n/).filter(Boolean).slice(0, 10);
  const commas = lines.map((line) => line.split(",").length - 1);
  return lines.length >= 2 && commas[0]! > 0 && commas.every((count) => count === commas[0]);
}

/**
 * Downloads that arrived in `dir` since `before`, renamed `download-<time>.<ext>`. `settleMs`: when the driver did not
 * confirm one, how long a file's size must hold still to count as complete (one still growing is left out).
 */
export async function collectDownloads(dir: string, before: ReadonlySet<string>, settleMs = 0, now = new Date()): Promise<DownloadedFile[]> {
  const arrived = [...folderNames(dir)].filter((name) => !before.has(name) && GUID.test(name) && size(join(dir, name)) !== undefined);
  if (arrived.length === 0) return [];
  const sizes = new Map(arrived.map((name) => [name, size(join(dir, name))]));
  if (settleMs > 0) await new Promise((resolve) => setTimeout(resolve, settleMs));
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  const files: DownloadedFile[] = [];
  for (const name of arrived) {
    const from = join(dir, name);
    const bytes = size(from);
    if (bytes === undefined || (settleMs > 0 && bytes !== sizes.get(name))) continue;
    const type = await mimeType(from);
    const ext = type ? EXTENSIONS[type] : undefined;
    let to = from;
    for (let n = 0; n < 100; n += 1) {
      const candidate = join(dir, `download-${stamp}${n > 0 ? `-${n + 1}` : ""}${ext ? `.${ext}` : ""}`);
      if (existsSync(candidate)) continue;
      try {
        renameSync(from, candidate);
        to = candidate;
      } catch {
        // Kept under its GUID: still the file.
      }
      break;
    }
    files.push({ path: to, bytes, ...(type ? { type } : {}) });
  }
  return files;
}
