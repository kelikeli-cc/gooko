// Content-addressed extensionless read-only (0400) blob store under `~/.gooko/files/` with APFS CoW cloning.
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  createReadStream,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { chmod, copyFile, mkdir, open, readdir, rename, rm, stat, utimes } from "node:fs/promises";
import { extname, join } from "node:path";
import type { GookoHome } from "../home.ts";
import { isConversationId } from "../shared/conversation-ids.ts";
import { FILE_ID_RE, safeFileName } from "./types.ts";

export const filesRoot = (home: Pick<GookoHome, "root">) => join(home.root, "files");
export const blobsRoot = (home: Pick<GookoHome, "root">) => join(filesRoot(home), "blobs");
export const thumbsRoot = (home: Pick<GookoHome, "root">) => join(filesRoot(home), "thumbs");
export const framesRoot = (home: Pick<GookoHome, "root">) => join(filesRoot(home), "frames");
export const filesTmpDir = (home: Pick<GookoHome, "root">) => join(filesRoot(home), "tmp");

export function blobPath(home: Pick<GookoHome, "root">, id: string): string {
  return join(blobsRoot(home), id.slice(0, 2), id);
}

export function thumbPath(home: Pick<GookoHome, "root">, id: string, ext: ".jpg" | ".png"): string {
  return join(thumbsRoot(home), id.slice(0, 2), `${id}${ext}`);
}

export function framesDir(home: Pick<GookoHome, "root">, id: string): string {
  return join(framesRoot(home), id.slice(0, 2), id);
}

export function storedBlobPath(home: Pick<GookoHome, "root">, id: string): string | undefined {
  if (!FILE_ID_RE.test(id)) return undefined;
  const path = blobPath(home, id);
  return existsSync(path) ? path : undefined;
}

export function storedThumbInfo(home: Pick<GookoHome, "root">, id: string): { readonly file: string; readonly mimeType: string } | undefined {
  if (!FILE_ID_RE.test(id)) return undefined;
  const jpg = thumbPath(home, id, ".jpg");
  if (existsSync(jpg)) return { file: jpg, mimeType: "image/jpeg" };
  const png = thumbPath(home, id, ".png");
  if (existsSync(png)) return { file: png, mimeType: "image/png" };
  return undefined;
}

export function makeTmpFilePath(home: Pick<GookoHome, "root">, prefix: string, ext = ""): string {
  const dir = filesTmpDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return join(dir, `${prefix}-${process.pid}-${Date.now()}-${randomBytes(8).toString("hex")}${ext}`);
}

/** Removes leftover staging files in `~/.gooko/files/tmp` (safe to call on server boot). */
export function cleanFilesTmpDir(home: Pick<GookoHome, "root">): void {
  const dir = filesTmpDir(home);
  if (!existsSync(dir)) return;
  try {
    for (const name of readdirSync(dir)) {
      rmSync(join(dir, name), { recursive: true, force: true });
    }
  } catch {
    // ignore startup cleanup errors
  }
}

/** Copies `src` to `dst` preferring APFS CoW clone, transparently falling back to plain copy across volumes. */
export function cloneOrCopyFileSync(src: string, dst: string): void {
  try {
    copyFileSync(src, dst, constants.COPYFILE_FICLONE);
  } catch {
    copyFileSync(src, dst);
  }
}

/** Async APFS CoW clone with cross-volume copy fallback. */
export async function cloneOrCopyFileAsync(src: string, dst: string): Promise<void> {
  try {
    await copyFile(src, dst, constants.COPYFILE_FICLONE);
  } catch {
    await copyFile(src, dst);
  }
}

function touchSafeSync(file: string): boolean {
  const now = new Date();
  try {
    utimesSync(file, now, now);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT";
  }
}

async function touchSafeAsync(file: string): Promise<boolean> {
  const now = new Date();
  try {
    await utimes(file, now, now);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT";
  }
}

export interface WrittenBlob {
  readonly id: string;
  readonly size: number;
  readonly head: Buffer;
  readonly created: boolean;
  readonly path: string;
}

/** Atomically writes `raw` into `~/.gooko/files/blobs/<aa>/<sha256>` as read-only `0400`. */
export function writeBlobBufferSync(home: Pick<GookoHome, "root">, raw: Buffer): WrittenBlob {
  const id = createHash("sha256").update(raw).digest("hex");
  const target = blobPath(home, id);
  const head = raw.subarray(0, Math.min(raw.length, 65_536));
  if (existsSync(target) && touchSafeSync(target)) {
    return { id, size: raw.length, head, created: false, path: target };
  }
  mkdirSync(join(blobsRoot(home), id.slice(0, 2)), { recursive: true, mode: 0o700 });
  const tmp = makeTmpFilePath(home, "buf");
  try {
    writeFileSync(tmp, raw, { mode: 0o600 });
    chmodSync(tmp, 0o400);
    renameSync(tmp, target);
    return { id, size: raw.length, head, created: true, path: target };
  } catch (error) {
    rmSync(tmp, { force: true });
    if (existsSync(target) && touchSafeSync(target)) {
      return { id, size: raw.length, head, created: false, path: target };
    }
    throw error;
  }
}

/**
 * Atomically ingests a staged temp file into `~/.gooko/files/blobs/<aa>/<sha256>` (0400), consuming `tmpFile`.
 * Returns undefined if empty or exceeding `maxBytes`.
 */
export async function commitTempFileToBlobAsync(home: Pick<GookoHome, "root">, tmpFile: string, maxBytes: number): Promise<WrittenBlob | undefined> {
  let consumed = false;
  try {
    let st: Awaited<ReturnType<typeof stat>>;
    try {
      st = await stat(tmpFile);
    } catch {
      return undefined;
    }
    if (!st.isFile() || st.size === 0 || st.size > maxBytes) {
      return undefined;
    }
    const { id, head, size } = await hashAndReadHeadAsync(tmpFile, maxBytes);
    if (size === 0 || size > maxBytes) {
      return undefined;
    }
    const target = blobPath(home, id);
    // Touch existing blob BEFORE removing tmpFile; if concurrent GC removed it (ENOENT), fall through to rename.
    if (existsSync(target) && (await touchSafeAsync(target))) {
      return { id, size, head, created: false, path: target };
    }
    await mkdir(join(blobsRoot(home), id.slice(0, 2)), { recursive: true, mode: 0o700 });
    try {
      await chmod(tmpFile, 0o400);
      await rename(tmpFile, target);
      consumed = true;
      return { id, size, head, created: true, path: target };
    } catch (error) {
      if (existsSync(target) && (await touchSafeAsync(target))) {
        return { id, size, head, created: false, path: target };
      }
      throw error;
    }
  } finally {
    if (!consumed) await rm(tmpFile, { force: true }).catch(() => undefined);
  }
}

/** Clones an existing local file on disk into `~/.gooko/files/blobs/<aa>/<sha256>` (sync, for bounded live scans). */
export function ingestLocalFileToBlobSync(home: Pick<GookoHome, "root">, sourcePath: string, maxBytes: number): WrittenBlob | undefined {
  let pre: ReturnType<typeof statSync>;
  try {
    pre = statSync(sourcePath);
  } catch {
    return undefined;
  }
  if (!pre.isFile() || pre.size === 0 || pre.size > maxBytes) return undefined;
  const tmp = makeTmpFilePath(home, "copy");
  try {
    try {
      cloneOrCopyFileSync(sourcePath, tmp);
    } catch {
      return undefined;
    }
    const fd = openSync(tmp, "r");
    let id: string;
    let size = 0;
    const headChunks: Buffer[] = [];
    let headLen = 0;
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.size === 0 || st.size > maxBytes) return undefined;
      const hash = createHash("sha256");
      const buf = Buffer.alloc(2 ** 20);
      for (;;) {
        const read = readSync(fd, buf, 0, buf.length, null);
        if (read <= 0) break;
        const slice = buf.subarray(0, read);
        hash.update(slice);
        size += read;
        if (size > maxBytes) return undefined;
        if (headLen < 65_536) {
          const take = Math.min(read, 65_536 - headLen);
          headChunks.push(Buffer.from(slice.subarray(0, take)));
          headLen += take;
        }
      }
      if (size === 0) return undefined;
      id = hash.digest("hex");
    } finally {
      closeSync(fd);
    }
    const head = Buffer.concat(headChunks);
    const target = blobPath(home, id);
    if (existsSync(target) && touchSafeSync(target)) {
      return { id, size, head, created: false, path: target };
    }
    mkdirSync(join(blobsRoot(home), id.slice(0, 2)), { recursive: true, mode: 0o700 });
    chmodSync(tmp, 0o400);
    renameSync(tmp, target);
    return { id, size, head, created: true, path: target };
  } catch {
    return undefined;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Async APFS clone of a local file into `~/.gooko/files/blobs/<aa>/<sha256>`. */
export async function ingestLocalFileToBlobAsync(home: Pick<GookoHome, "root">, sourcePath: string, maxBytes: number): Promise<WrittenBlob | undefined> {
  let pre: Awaited<ReturnType<typeof stat>>;
  try {
    pre = await stat(sourcePath);
  } catch {
    return undefined;
  }
  if (!pre.isFile() || pre.size === 0 || pre.size > maxBytes) return undefined;
  const tmp = makeTmpFilePath(home, "acopy");
  try {
    await cloneOrCopyFileAsync(sourcePath, tmp);
    return await commitTempFileToBlobAsync(home, tmp, maxBytes);
  } catch {
    await rm(tmp, { force: true }).catch(() => undefined);
    return undefined;
  }
}

function hashAndReadHeadAsync(filePath: string, maxBytes: number): Promise<{ readonly id: string; readonly size: number; readonly head: Buffer }> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const headChunks: Buffer[] = [];
    let headLen = 0;
    let size = 0;
    const stream = createReadStream(filePath, { highWaterMark: 2 ** 20 });
    stream.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      size += buf.length;
      if (size > maxBytes) {
        stream.destroy();
        resolve({ id: "", size, head: Buffer.alloc(0) });
        return;
      }
      hash.update(buf);
      if (headLen < 65_536) {
        const take = Math.min(buf.length, 65_536 - headLen);
        headChunks.push(Buffer.from(buf.subarray(0, take)));
        headLen += take;
      }
    });
    stream.on("error", reject);
    stream.on("end", () => resolve({ id: hash.digest("hex"), size, head: Buffer.concat(headChunks) }));
  });
}

/**
 * Materializes a writable (`0600`) APFS CoW clone of a CAS blob inside the conversation's own attachments folder
 * (`~/.gooko/sessions/<convId>/attachments/<name>`) so Pi can read or edit it without ever touching the `0400` CAS blob.
 */
export function materializeAttachmentForPi(
  home: Pick<GookoHome, "root" | "sessionsDir">,
  conversationId: string,
  fileId: string,
  displayName: string,
): string | undefined {
  if (!isConversationId(conversationId)) return undefined;
  const src = storedBlobPath(home, fileId);
  if (!src) return undefined;
  const dir = join(home.sessionsDir, conversationId, "attachments");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const clean = safeFileName(displayName);
  const ext = extname(clean);
  const stem = ext ? clean.slice(0, -ext.length) : clean;
  const targetName = `${stem}-${fileId.slice(0, 8)}${ext}`;
  const dst = join(dir, targetName);
  if (!existsSync(dst)) {
    const tmp = join(dir, `.tmp-${fileId.slice(0, 8)}-${randomBytes(4).toString("hex")}`);
    try {
      cloneOrCopyFileSync(src, tmp);
      // Explicit 0600: APFS clone inherits the CAS blob's 0400 mode, which would break agent `sed -i` / edits.
      chmodSync(tmp, 0o600);
      renameSync(tmp, dst);
    } catch {
      rmSync(tmp, { force: true });
      if (!existsSync(dst)) return undefined;
    }
  }
  return dst;
}

/** Reads the first `maxBytes` of a file via an already-opened handle (used by `O_NOFOLLOW` readers). */
export async function readHeadFromPathAsync(filePath: string, maxBytes = 65_536): Promise<Buffer> {
  const handle = await open(filePath, "r");
  try {
    const buf = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Lists all stored blob ids under `~/.gooko/files/blobs/<aa>/<sha256>`. */
export async function listStoredBlobIds(home: Pick<GookoHome, "root">): Promise<string[]> {
  const root = blobsRoot(home);
  if (!existsSync(root)) return [];
  const buckets = await readdir(root).catch(() => []);
  const ids: string[] = [];
  for (const bucket of buckets) {
    if (!/^[0-9a-f]{2}$/.test(bucket)) continue;
    const names = await readdir(join(root, bucket)).catch(() => []);
    for (const name of names) {
      if (FILE_ID_RE.test(name) && name.startsWith(bucket)) ids.push(name);
    }
  }
  return ids;
}
