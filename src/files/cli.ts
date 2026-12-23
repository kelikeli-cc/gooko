// `node src/cli.ts files <verify | gc | status>`: integrity check, garbage collection and storage stats of the files store.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import type { GookoHome } from "../home.ts";
import { cliCommand } from "../release.ts";
import { DEFAULT_GC_GRACE_MS, inspectFilesStore, runFilesGc } from "./gc.ts";
import { verifyFilesStore } from "./verify.ts";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function usage(): number {
  console.error(`usage: ${cliCommand()} files verify [--deep] [--json] | gc [--apply] [--grace-days <n>] [--json] | status [--json]`);
  return 64;
}

export async function filesCommand(home: Pick<GookoHome, "root">, args: readonly string[]): Promise<number> {
  const [sub, ...rest] = args;
  if (!sub) return usage();

  let values: { json?: boolean; apply?: boolean; deep?: boolean; "grace-days"?: string };
  try {
    values = parseArgs({
      args: rest,
      options: {
        json: { type: "boolean", default: false },
        apply: { type: "boolean", default: false },
        deep: { type: "boolean", default: false },
        "grace-days": { type: "string" },
      },
    }).values;
  } catch (error) {
    console.error(`files: ${message(error)}`);
    return usage();
  }

  try {
    if (sub === "verify") {
      const dbPath = join(home.root, "server", "app.sqlite");
      if (!existsSync(dbPath)) throw new Error(`Database not found at ${dbPath}`);
      const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 });
      try {
        const report = verifyFilesStore(home, db, { deep: Boolean(values.deep) });
        if (values.json) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          console.log(
            `files verify: ${report.ok ? "ok" : "FAILED"} — ${report.totalFiles} files, ${report.totalRefs} refs, ${report.verifiedBlobs} verified blobs.`,
          );
          for (const err of report.errors) console.error(`  ✗ ${err}`);
        }
        return report.ok ? 0 : 1;
      } finally {
        db.close();
      }
    }

    if (sub === "gc") {
      const dbPath = join(home.root, "server", "app.sqlite");
      if (!existsSync(dbPath)) throw new Error(`Database not found at ${dbPath}`);
      const graceDays = values["grace-days"] !== undefined ? Number(values["grace-days"]) : undefined;
      if (graceDays !== undefined && (!Number.isFinite(graceDays) || graceDays < 0)) {
        throw new Error("--grace-days must be a non-negative number");
      }
      const graceMs = graceDays !== undefined ? Math.round(graceDays * 86_400_000) : DEFAULT_GC_GRACE_MS;
      const db = new DatabaseSync(dbPath, { timeout: 5000 });
      try {
        const report = await runFilesGc(home, db, { apply: Boolean(values.apply), graceMs });
        if (values.json) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          const mb = (report.reclaimedBytes / (1024 * 1024)).toFixed(2);
          console.log(
            `files gc (${report.apply ? "applied" : "dry-run"}): ${report.expiredStagedRefs} expired staged ref(s), ${report.orphanDbRows} orphan DB row(s), ${report.orphanBlobs} orphan blob(s), ${mb} MB${report.apply ? " reclaimed" : " reclaimable"}.`,
          );
        }
      } finally {
        db.close();
      }
      return 0;
    }

    if (sub === "status") {
      const dbPath = join(home.root, "server", "app.sqlite");
      if (!existsSync(dbPath)) throw new Error(`Database not found at ${dbPath}`);
      const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 });
      try {
        const stats = await inspectFilesStore(home, db);
        if (values.json) {
          console.log(JSON.stringify(stats, null, 2));
        } else {
          const totalMb = ((stats.diskBlobBytes + stats.thumbsBytes + stats.framesBytes) / (1024 * 1024)).toFixed(2);
          console.log(
            `files status: ${stats.dbFiles} db files, ${stats.dbRefs} refs (${stats.stagedRefs} staged), ${stats.diskBlobs} disk blobs (${stats.orphanBlobs} orphan), ${totalMb} MB total.`,
          );
        }
      } finally {
        db.close();
      }
      return 0;
    }

    return usage();
  } catch (error) {
    console.error(`files ${sub}: ${message(error)}`);
    return 1;
  }
}
