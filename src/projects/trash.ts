// Safe deferred deletion for archived worktrees via a same-volume trash folder and inode-verified ledger.
import { spawn } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic-write.ts";

/** Archived worktrees wait here (next to the worktrees, same volume) for a week before they are deleted. */
export const TRASH_DIR = ".gooko-trash";
export const TRASH_DAYS = 7;

type TrashEntry = { path: string; dev: number; ino: number; at: number };

const readLedger = (ledger: string): TrashEntry[] => {
  try {
    const list = JSON.parse(readFileSync(ledger, "utf8")) as unknown;
    return Array.isArray(list)
      ? list.filter(
          (e): e is TrashEntry => typeof e?.path === "string" && typeof e?.dev === "number" && typeof e?.ino === "number" && typeof e?.at === "number",
        )
      : [];
  } catch {
    return [];
  }
};

const writeLedger = (ledger: string, entries: TrashEntry[]) => {
  mkdirSync(dirname(ledger), { recursive: true, mode: 0o700 });
  writeFileAtomic(ledger, JSON.stringify(entries), 0o600);
};

/**
 * Moves an archived worktree into the trash folder next to it, or in `parent` (same volume: instant), and records the moved folder's
 * identity (device and inode) in Gooko's private ledger (`ledger`, in Gooko's home). Only a folder recorded there,
 * still with the same identity, is ever deleted by the sweep. Returns the new path.
 */
export function moveToTrash(dir: string, ledger: string, options: { readonly parent?: string; readonly name?: string } = {}): string {
  const trashDir = join(options.parent ?? dirname(dir), TRASH_DIR);
  mkdirSync(trashDir, { recursive: true });
  if (!lstatSync(trashDir).isDirectory()) throw new Error(`${trashDir} is not a folder`);
  const target = join(trashDir, `${options.name ?? basename(dir)}-${Date.now()}`);
  renameSync(dir, target);
  const stat = lstatSync(target);
  try {
    writeLedger(ledger, [...readLedger(ledger), { path: target, dev: stat.dev, ino: stat.ino, at: Date.now() }]);
  } catch (error) {
    // Moved but not recorded: it is never deleted automatically (it stays in the trash folder).
    console.error(`recording ${target} in the trash ledger failed:`, error);
  }
  return target;
}

/** Deletes the trashed worktrees in the ledger that are older than TRASH_DAYS and are still the folders that were moved. */
export function sweepTrash(ledger: string): void {
  const cutoff = Date.now() - TRASH_DAYS * 86_400_000;
  const entries = readLedger(ledger);
  const keep: TrashEntry[] = [];
  for (const entry of entries) {
    let stat: ReturnType<typeof lstatSync> | undefined;
    try {
      stat = lstatSync(entry.path);
    } catch {
      continue; // gone already
    }
    const same = stat.isDirectory() && stat.dev === entry.dev && stat.ino === entry.ino && entry.path.includes(`/${TRASH_DIR}/`);
    if (!same) continue; // replaced by something else: forget it, delete nothing
    if (entry.at >= cutoff) {
      keep.push(entry);
      continue;
    }
    spawn("/bin/rm", ["-rf", entry.path], { detached: true, stdio: "ignore" }).unref();
  }
  if (keep.length !== entries.length) writeLedger(ledger, keep);
}
