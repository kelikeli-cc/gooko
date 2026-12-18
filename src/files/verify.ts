// Read-only integrity check of the files store: every `file_refs` row names a `files` row, and every referenced blob is
// on disk, read-only and of the recorded size (`--deep`: its SHA-256 is its id).
import { createHash } from "node:crypto";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { GookoHome } from "../home.ts";
import { storedBlobPath } from "./blobs.ts";
import { FILE_ID_RE } from "./types.ts";

export interface VerifyFilesReport {
  readonly ok: boolean;
  readonly totalFiles: number;
  readonly totalRefs: number;
  readonly verifiedBlobs: number;
  readonly errors: readonly string[];
}

function sha256FileChunked(filePath: string): string {
  const hash = createHash("sha256");
  const fd = openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(256 * 1024);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      hash.update(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

export function verifyFilesStore(home: Pick<GookoHome, "root">, db: DatabaseSync, options?: { readonly deep?: boolean }): VerifyFilesReport {
  const errors: string[] = [];
  const sizes = new Map<string, number>();
  for (const row of db.prepare("SELECT id, size FROM files").all() as { id: string; size: number }[]) sizes.set(row.id, row.size);

  const refRows = db.prepare("SELECT id, file_id, conversation_id, entry_id, role FROM file_refs").all() as {
    id: number;
    file_id: string | null;
    conversation_id: string;
    entry_id: string;
    role: string;
  }[];
  const referencedIds = new Set<string>();
  for (const ref of refRows) {
    if (ref.role === "markdown_dir") continue;
    if (!ref.file_id || !FILE_ID_RE.test(ref.file_id)) {
      errors.push(`Missing or invalid file_id in file_refs#${ref.id} (${ref.conversation_id}/${ref.entry_id}, role=${ref.role})`);
      continue;
    }
    if (!sizes.has(ref.file_id)) {
      errors.push(`Dangling file_refs#${ref.id} (${ref.conversation_id}/${ref.entry_id}): missing files row ${ref.file_id}`);
      continue;
    }
    referencedIds.add(ref.file_id);
  }

  let verifiedBlobs = 0;
  for (const id of referencedIds) {
    const expectedSize = sizes.get(id)!;
    const diskPath = storedBlobPath(home, id);
    if (!diskPath) {
      errors.push(`Missing blob on disk for referenced file ${id}`);
      continue;
    }
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(diskPath);
    } catch {
      errors.push(`Cannot stat blob on disk: ${id}`);
      continue;
    }
    if (!st.isFile() || st.size !== expectedSize) {
      errors.push(`Size mismatch for blob ${id}: disk=${st.size} db=${expectedSize}`);
      continue;
    }
    if ((st.mode & 0o222) !== 0) {
      errors.push(`Blob ${id} is writable (mode ${(st.mode & 0o777).toString(8)}); expected read-only 0400`);
      continue;
    }
    if (options?.deep) {
      try {
        const digest = sha256FileChunked(diskPath);
        if (digest !== id) {
          errors.push(`SHA-256 mismatch for blob ${id}: actual=${digest}`);
          continue;
        }
      } catch (err) {
        errors.push(`Cannot read blob ${id} for SHA-256 verification: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
    }
    verifiedBlobs += 1;
  }

  return { ok: errors.length === 0, totalFiles: sizes.size, totalRefs: refRows.length, verifiedBlobs, errors };
}
