// Content-addressed 256 KB Brotli block delta builder and reconstructor for Gooko.app updates.
// Because macOS `codesign` embeds a non-deterministic signature on every build, large binaries such as
// Electron Framework (197 MB) and Node (92 MB) differ only in their trailing ~30 KB signature block.
// Splitting files into 256 KB blocks lets updaters reuse 99.9%+ of `/Applications/Gooko.app` via HTTP Range
// and download only changed blocks (~3-6 MB) while preserving byte-for-byte codesign verification.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import zlib from "node:zlib";
import type { UpdateNet } from "./http-download.ts";
import { openDownload } from "./http-download.ts";

/** One 256 KB block of a file: where its compressed bytes sit in the pack, and both checksums. */
export interface DeltaBlock {
  rawSha256: string;
  rawSize: number;
  offset: number;
  compSize: number;
  compSha256: string;
}

export type DeltaEntry =
  | { type: "dir"; path: string; mode: number }
  | { type: "symlink"; path: string; target: string }
  | { type: "file"; path: string; mode: number; size: number; sha256: string; blocks: DeltaBlock[] };

export interface DeltaManifest {
  format: number;
  appName: string;
  blockSize: number;
  codec: string;
  packSha256: string;
  packSize: number;
  entries: DeltaEntry[];
}

/**
 * Electron patches `node:fs` to treat `.asar` files as virtual directories, which breaks reading
 * `Contents/Resources/app.asar` from the installed bundle and writing reconstructed `.asar` files
 * into staging. Prefer Electron's unpatched `original-fs` when running under Electron.
 */
function loadRawFs(): typeof nodeFs {
  if (process.versions?.electron) {
    try {
      return createRequire(import.meta.url)("original-fs");
    } catch {
      // Fall back to node:fs when running under ELECTRON_RUN_AS_NODE or without original-fs.
    }
  }
  return nodeFs;
}

const fs = loadRawFs();

export const DELTA_FORMAT = 1;
export const DELTA_BLOCK_SIZE = 256 * 1024;
const SHA256_RE = /^[a-f0-9]{64}$/;
const MAX_COALESCE_GAP_BYTES = 64 * 1024;
const MAX_SPAN_BYTES = 8 * 1024 * 1024;

function sha256Buffer(buf: Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

function sha256FileSync(filePath: string): string {
  const hash = createHash("sha256");
  const fd = fs.openSync(filePath, "r");
  const buf = Buffer.allocUnsafe(256 * 1024);
  try {
    for (;;) {
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, null);
      if (bytesRead <= 0) break;
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

/**
 * Generates `<packPath>` (deduplicated Brotli-compressed 256 KB blocks) and `<manifestPath>` (`*.delta.json`)
 * for an `appBundleDir` (signed `Gooko.app`).
 */
export function buildDeltaPack(appBundleDir: string, packPath: string, manifestPath: string) {
  const seenBlocks = new Map<string, DeltaBlock>();
  const entries: DeltaEntry[] = [];
  let packOffset = 0;
  let totalRawBytes = 0;
  const packOut = fs.openSync(packPath, "w");
  const chunkBuf = Buffer.allocUnsafe(DELTA_BLOCK_SIZE);

  try {
    const walk = (absDir: string, relDir: string): void => {
      const dirents = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (const dirent of dirents) {
        const relPath = relDir ? `${relDir}/${dirent.name}` : dirent.name;
        const absPath = path.join(absDir, dirent.name);
        if (dirent.isSymbolicLink()) {
          entries.push({ type: "symlink", path: relPath, target: fs.readlinkSync(absPath) });
          continue;
        }
        const st = fs.lstatSync(absPath);
        if (dirent.isDirectory()) {
          entries.push({ type: "dir", path: relPath, mode: st.mode & 0o777 });
          walk(absPath, relPath);
          continue;
        }
        if (!dirent.isFile()) continue;

        totalRawBytes += st.size;
        const fileHash = createHash("sha256");
        const blocks: DeltaBlock[] = [];
        const fd = fs.openSync(absPath, "r");
        try {
          for (;;) {
            const bytesRead = fs.readSync(fd, chunkBuf, 0, DELTA_BLOCK_SIZE, null);
            if (bytesRead <= 0) break;
            const rawSlice = chunkBuf.subarray(0, bytesRead);
            fileHash.update(rawSlice);
            const rawSha256 = sha256Buffer(rawSlice);
            let meta = seenBlocks.get(rawSha256);
            if (!meta) {
              const comp = zlib.brotliCompressSync(rawSlice, {
                params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 },
              });
              const compSha256 = sha256Buffer(comp);
              fs.writeSync(packOut, comp, 0, comp.length, packOffset);
              meta = {
                rawSha256,
                rawSize: bytesRead,
                offset: packOffset,
                compSize: comp.length,
                compSha256,
              };
              seenBlocks.set(rawSha256, meta);
              packOffset += comp.length;
            }
            blocks.push(meta);
          }
        } finally {
          fs.closeSync(fd);
        }
        entries.push({
          type: "file",
          path: relPath,
          mode: st.mode & 0o777,
          size: st.size,
          sha256: fileHash.digest("hex"),
          blocks,
        });
      }
    };
    walk(appBundleDir, "");
  } finally {
    fs.closeSync(packOut);
  }

  const packSha256 = sha256FileSync(packPath);
  const packSize = fs.statSync(packPath).size;
  const manifest: DeltaManifest = {
    format: DELTA_FORMAT,
    appName: "Gooko.app",
    blockSize: DELTA_BLOCK_SIZE,
    codec: "br",
    packSha256,
    packSize,
    entries,
  };
  const json = `${JSON.stringify(manifest)}\n`;
  fs.writeFileSync(manifestPath, json, "utf8");
  const manifestStat = fs.statSync(manifestPath);
  return {
    manifestSha256: sha256Buffer(Buffer.from(json, "utf8")),
    manifestSize: manifestStat.size,
    packSha256,
    packSize,
    blockSize: DELTA_BLOCK_SIZE,
    uniqueBlocks: seenBlocks.size,
    totalRawBytes,
  };
}

function validateSafeRelativePath(relPath: unknown): void {
  if (typeof relPath !== "string" || !relPath || relPath.startsWith("/") || relPath.includes("\0") || relPath.includes("\\")) {
    throw new Error(`Unsafe delta path: ${relPath}`);
  }
  const parts = relPath.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) {
    throw new Error(`Unsafe delta path segment: ${relPath}`);
  }
}

/** Throws unless `raw` is a manifest this updater can apply, with every path, size and offset inside its bounds. */
export function validateDeltaManifest(raw: unknown): asserts raw is DeltaManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid delta manifest");
  }
  // Read as a manifest from here on; every field used below is checked before it is believed.
  const manifest = raw as DeltaManifest;
  if (manifest.format !== DELTA_FORMAT || manifest.appName !== "Gooko.app" || manifest.codec !== "br") {
    throw new Error("Unsupported delta format");
  }
  if (!Number.isSafeInteger(manifest.blockSize) || manifest.blockSize <= 0 || !Number.isSafeInteger(manifest.packSize) || manifest.packSize <= 0) {
    throw new Error("Invalid delta pack sizing");
  }
  if (!Array.isArray(manifest.entries) || manifest.entries.length === 0) {
    throw new Error("Empty delta manifest");
  }

  for (const entry of manifest.entries) {
    if (!entry || typeof entry !== "object") throw new Error("Invalid delta entry");
    validateSafeRelativePath(entry.path);
    if (entry.type === "dir") {
      if (!Number.isInteger(entry.mode)) throw new Error(`Invalid dir mode: ${entry.path}`);
    } else if (entry.type === "symlink") {
      if (typeof entry.target !== "string" || !entry.target || entry.target.startsWith("/") || entry.target.includes("\0")) {
        throw new Error(`Unsafe symlink target: ${entry.path}`);
      }
      const resolved = path.posix.resolve("/Gooko.app", path.posix.dirname(entry.path), entry.target);
      if (resolved !== "/Gooko.app" && !resolved.startsWith("/Gooko.app/")) {
        throw new Error(`Escaping symlink target: ${entry.path} -> ${entry.target}`);
      }
    } else if (entry.type === "file") {
      if (!Number.isInteger(entry.mode) || !Number.isSafeInteger(entry.size) || entry.size < 0 || !SHA256_RE.test(entry.sha256)) {
        throw new Error(`Invalid file metadata: ${entry.path}`);
      }
      if (!Array.isArray(entry.blocks)) throw new Error(`Missing blocks: ${entry.path}`);
      let rawSum = 0;
      for (const blk of entry.blocks) {
        if (
          !blk ||
          !SHA256_RE.test(blk.rawSha256) ||
          !SHA256_RE.test(blk.compSha256) ||
          !Number.isSafeInteger(blk.rawSize) ||
          blk.rawSize <= 0 ||
          blk.rawSize > manifest.blockSize ||
          !Number.isSafeInteger(blk.offset) ||
          blk.offset < 0 ||
          !Number.isSafeInteger(blk.compSize) ||
          blk.compSize <= 0 ||
          blk.offset + blk.compSize > manifest.packSize
        ) {
          throw new Error(`Invalid block metadata in ${entry.path}`);
        }
        rawSum += blk.rawSize;
      }
      if (rawSum !== entry.size) throw new Error(`Block sum mismatch for ${entry.path}`);
    } else {
      throw new Error(`Unknown delta entry type: ${(entry as { type?: unknown }).type}`);
    }
  }
}

/** Coalesces sorted compressed blocks into HTTP Range spans to minimize round-trips. */
export function coalesceBlockSpans<B extends { offset: number; compSize: number }>(
  uniqueBlocks: Iterable<B>,
  maxGapBytes = MAX_COALESCE_GAP_BYTES,
  maxSpanBytes = MAX_SPAN_BYTES,
): { start: number; end: number; blocks: B[] }[] {
  const sorted = [...uniqueBlocks].sort((a, b) => a.offset - b.offset);
  const spans: { start: number; end: number; blocks: B[] }[] = [];
  for (const blk of sorted) {
    const blkEnd = blk.offset + blk.compSize - 1;
    const cur = spans[spans.length - 1];
    if (cur && blk.offset - (cur.end + 1) <= maxGapBytes && blkEnd - cur.start + 1 <= maxSpanBytes) {
      cur.end = Math.max(cur.end, blkEnd);
      cur.blocks.push(blk);
    } else {
      spans.push({ start: blk.offset, end: blkEnd, blocks: [blk] });
    }
  }
  return spans;
}

/** Downloads one byte range `[start, end]` (inclusive), requiring HTTP 206 Partial Content. */
async function fetchRangeSpan({
  url,
  start,
  end,
  signal,
  net,
  onBytes,
}: {
  url: string;
  start: number;
  end: number;
  signal: AbortSignal;
  net: UpdateNet;
  onBytes?: (bytes: number) => void;
}): Promise<Buffer> {
  const expectedLen = end - start + 1;
  const { chunks } = await openDownload({
    url,
    net,
    signal,
    headers: { Range: `bytes=${start}-${end}` },
    status: 206,
    statusError: (status) => new Error(`HTTP Range unsupported (status ${status})`),
  });
  const parts: Buffer[] = [];
  let received = 0;
  for await (const chunk of chunks) {
    received += chunk.length;
    if (received > expectedLen) throw new Error("Range response exceeded requested length");
    parts.push(chunk);
    onBytes?.(chunk.length);
  }
  if (received !== expectedLen) throw new Error(`Truncated Range response (${received} != ${expectedLen})`);
  return Buffer.concat(parts, expectedLen);
}

export interface ApplyDeltaOptions {
  /** The parsed `*.delta.json`, not yet believed: it is validated first. */
  manifest: unknown;
  currentAppDir: string;
  stagedAppDir: string;
  packUrl: string;
  signal: AbortSignal;
  net: UpdateNet;
  onPlan?: (missingBytes: number) => void;
  onProgress?: (done: number, total: number) => void;
}

/**
 * Reconstructs `stagedAppDir` by reusing unchanged files/blocks from `currentAppDir` and fetching only
 * missing compressed blocks from `packUrl` over HTTP Range. Verifies every block and file SHA-256.
 */
export async function applyDeltaUpdate({ manifest, currentAppDir, stagedAppDir, packUrl, signal, net, onPlan, onProgress }: ApplyDeltaOptions) {
  validateDeltaManifest(manifest);
  fs.mkdirSync(stagedAppDir, { recursive: true });

  const blockSize = manifest.blockSize;
  const symlinks: { destPath: string; target: string }[] = [];
  const filesToVerify: { destPath: string; entry: Extract<DeltaEntry, { type: "file" }> }[] = [];
  const missingBlocks = new Map<string, { block: DeltaBlock; targets: { destPath: string; fileOffset: number }[] }>();

  for (const entry of manifest.entries) {
    if (signal.aborted) throw new Error("aborted");
    const destPath = path.join(stagedAppDir, entry.path);
    if (entry.type === "dir") {
      fs.mkdirSync(destPath, { recursive: true });
      continue;
    }
    if (entry.type === "symlink") {
      symlinks.push({ destPath, target: entry.target });
      continue;
    }

    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const localPath = path.join(currentAppDir, entry.path);
    let localStat: nodeFs.Stats | undefined;
    try {
      localStat = fs.lstatSync(localPath);
    } catch {
      localStat = undefined;
    }

    // Fast path: identical full file -> copy directly without hashing individual chunks.
    if (localStat?.isFile() && localStat.size === entry.size) {
      if (entry.size === 0 || sha256FileSync(localPath) === entry.sha256) {
        fs.copyFileSync(localPath, destPath);
        fs.chmodSync(destPath, entry.mode);
        continue;
      }
    }

    // Partial match path: scan local file chunks to reuse matching 256 KB blocks (e.g. Mach-O before codesign tail).
    const localChunks = new Map<string, { offset: number; length: number }>();
    if (localStat?.isFile() && localStat.size > 0) {
      const lfd = fs.openSync(localPath, "r");
      const scanBuf = Buffer.allocUnsafe(blockSize);
      try {
        let off = 0;
        for (;;) {
          const n = fs.readSync(lfd, scanBuf, 0, blockSize, off);
          if (n <= 0) break;
          const sha = sha256Buffer(scanBuf.subarray(0, n));
          if (!localChunks.has(sha)) localChunks.set(sha, { offset: off, length: n });
          off += n;
        }
      } finally {
        fs.closeSync(lfd);
      }
    }

    const outFd = fs.openSync(destPath, "w");
    const localFd = localChunks.size > 0 ? fs.openSync(localPath, "r") : undefined;
    try {
      if (entry.size > 0) fs.ftruncateSync(outFd, entry.size);
      let fileOffset = 0;
      for (const blk of entry.blocks) {
        const hit = localFd !== undefined ? localChunks.get(blk.rawSha256) : undefined;
        if (localFd !== undefined && hit && hit.length === blk.rawSize) {
          const copyBuf = Buffer.allocUnsafe(hit.length);
          fs.readSync(localFd, copyBuf, 0, hit.length, hit.offset);
          fs.writeSync(outFd, copyBuf, 0, hit.length, fileOffset);
        } else {
          let pending = missingBlocks.get(blk.rawSha256);
          if (!pending) {
            pending = { block: blk, targets: [] };
            missingBlocks.set(blk.rawSha256, pending);
          }
          pending.targets.push({ destPath, fileOffset });
        }
        fileOffset += blk.rawSize;
      }
    } finally {
      if (localFd !== undefined) fs.closeSync(localFd);
      fs.closeSync(outFd);
    }
    filesToVerify.push({ destPath, entry });
  }

  const spans = coalesceBlockSpans([...missingBlocks.values()].map((item) => item.block));
  const missingDownloadBytes = spans.reduce((acc, s) => acc + (s.end - s.start + 1), 0);
  onPlan?.(missingDownloadBytes);

  let downloadedBytes = 0;
  let lastEmit = 0;
  const openTargetFds = new Map<string, number>();
  try {
    for (const span of spans) {
      if (signal.aborted) throw new Error("aborted");
      const spanBuf = await fetchRangeSpan({
        url: packUrl,
        start: span.start,
        end: span.end,
        signal,
        net,
        onBytes: (n) => {
          downloadedBytes += n;
          const now = Date.now();
          if (now - lastEmit >= 100) {
            lastEmit = now;
            onProgress?.(downloadedBytes, missingDownloadBytes);
          }
        },
      });
      for (const blk of span.blocks) {
        const relStart = blk.offset - span.start;
        const compSlice = spanBuf.subarray(relStart, relStart + blk.compSize);
        if (sha256Buffer(compSlice) !== blk.compSha256) {
          throw new Error(`Compressed block SHA-256 mismatch at offset ${blk.offset}`);
        }
        const rawBuf = zlib.brotliDecompressSync(compSlice);
        if (rawBuf.length !== blk.rawSize || sha256Buffer(rawBuf) !== blk.rawSha256) {
          throw new Error(`Decompressed block SHA-256 mismatch for ${blk.rawSha256}`);
        }
        const entry = missingBlocks.get(blk.rawSha256);
        if (!entry) continue;
        for (const target of entry.targets) {
          let fd = openTargetFds.get(target.destPath);
          if (fd === undefined) {
            fd = fs.openSync(target.destPath, "r+");
            openTargetFds.set(target.destPath, fd);
          }
          fs.writeSync(fd, rawBuf, 0, rawBuf.length, target.fileOffset);
        }
      }
    }
  } finally {
    for (const fd of openTargetFds.values()) fs.closeSync(fd);
  }
  onProgress?.(missingDownloadBytes, missingDownloadBytes);

  for (const { destPath, entry } of filesToVerify) {
    const actualSize = fs.statSync(destPath).size;
    if (actualSize !== entry.size || sha256FileSync(destPath) !== entry.sha256) {
      throw new Error(`Reconstructed file integrity check failed: ${entry.path}`);
    }
    fs.chmodSync(destPath, entry.mode);
  }
  for (const { destPath, target } of symlinks) {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.symlinkSync(target, destPath);
  }
  return { missingBlocks: missingBlocks.size, missingDownloadBytes, spanCount: spans.length };
}
