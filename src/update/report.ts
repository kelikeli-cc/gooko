// Where an update keeps its state under GOOKO_HOME/server/update: one JSON report per run, the update lock, database
// backups, candidate worktrees and command logs.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../atomic-write.ts";
import { tryLock } from "../lock.ts";
import type { UpdateReport } from "./types.ts";

/** A release for people: a commit cut to 9 characters, an app release (version+build) whole. */
export const shortRelease = (release: string | undefined): string => (release && /^[0-9a-f]{40}$/.test(release) ? release.slice(0, 9) : (release ?? "?"));

export interface UpdatePaths {
  readonly dir: string;
  readonly runs: string;
  readonly backups: string;
  readonly candidates: string;
  readonly logs: string;
  readonly lock: string;
}

export function updatePaths(serverDir: string): UpdatePaths {
  const dir = join(serverDir, "update");
  return {
    dir,
    runs: join(dir, "runs"),
    backups: join(dir, "backups"),
    candidates: join(dir, "candidates"),
    logs: join(dir, "logs"),
    lock: join(dir, "update.lock"),
  };
}

export function ensureUpdateDirs(paths: UpdatePaths): void {
  for (const dir of [paths.runs, paths.backups, paths.candidates, paths.logs]) mkdirSync(dir, { recursive: true, mode: 0o700 });
}

/** Sortable and unique enough for one machine: `20261130T141259-3f9a`. */
export function newRunId(now = new Date()): string {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "");
  return `${stamp}-${Math.random().toString(16).slice(2, 6)}`;
}

const RUN_ID = /^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/;
export const isRunId = (id: string) => RUN_ID.test(id);

export function saveReport(paths: UpdatePaths, report: UpdateReport): void {
  if (!isRunId(report.id)) throw new Error(`invalid update run id: ${report.id}`);
  mkdirSync(paths.runs, { recursive: true, mode: 0o700 });
  const file = join(paths.runs, `${report.id}.json`);
  writeFileAtomic(file, `${JSON.stringify(report, null, 2)}\n`, 0o600);
}

export function readReport(paths: UpdatePaths, id: string): UpdateReport | undefined {
  if (!isRunId(id)) return undefined;
  try {
    return JSON.parse(readFileSync(join(paths.runs, `${id}.json`), "utf8")) as UpdateReport;
  } catch {
    return undefined;
  }
}

/** Newest first. */
export function listReports(paths: UpdatePaths): UpdateReport[] {
  if (!existsSync(paths.runs)) return [];
  return readdirSync(paths.runs)
    .filter((name) => name.endsWith(".json"))
    .map((name) => readReport(paths, name.slice(0, -".json".length)))
    .filter((report): report is UpdateReport => Boolean(report))
    .sort((a, b) => b.startedAt - a.startedAt || (a.id < b.id ? 1 : -1));
}

/** Whether an update holds the lock right now. */
export function updateRunning(paths: UpdatePaths): boolean {
  mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
  const unlock = tryLock(paths.lock);
  unlock?.();
  return !unlock;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** The steps before the hold: nothing has changed yet, so a run there can give way to a newer one. */
export const BEFORE_HOLD: ReadonlySet<string> = new Set(["preflight", "worktree", "install", "check", "verify", "copy", "smoke", "wait_idle"]);

/** The run in progress, by its report: marked running and its process alive. */
export function activeRun(paths: UpdatePaths): UpdateReport | undefined {
  return listReports(paths).find((report) => report.status === "running" && alive(report.pid));
}

const giveWayFile = (paths: UpdatePaths, id: string) => join(paths.dir, `give-way-${id}`);

/** Asks a run that has not held the server yet to give way to `by` (it stops at its next check): whether it was asked. */
export function askToGiveWay(paths: UpdatePaths, run: UpdateReport, by: string): boolean {
  if (!BEFORE_HOLD.has(run.step ?? "preflight") || !isRunId(run.id)) return false;
  writeFileSync(giveWayFile(paths, run.id), by, { mode: 0o600 });
  try {
    process.kill(run.pid, "SIGTERM");
    return true;
  } catch {
    rmSync(giveWayFile(paths, run.id), { force: true });
    return false;
  }
}

/** Which run asked this one to give way, if one did (read once). */
export function takeGiveWay(paths: UpdatePaths, id: string): string | undefined {
  try {
    const by = readFileSync(giveWayFile(paths, id), "utf8").trim();
    rmSync(giveWayFile(paths, id), { force: true });
    return isRunId(by) ? by : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reports still marked running whose updater is gone: it crashed or was killed. Marks them interrupted (with what the
 * checkout was left at) and returns them. With the lock free every running report is such a one; with it taken (the
 * run that restarted this server is still checking it) only those whose process has ended.
 */
export function markInterrupted(paths: UpdatePaths, now = Date.now()): UpdateReport[] {
  const running = listReports(paths).filter((report) => report.status === "running");
  if (running.length === 0) return [];
  const locked = updateRunning(paths);
  const stale = running.filter((report) => !locked || !alive(report.pid));
  for (const report of stale) {
    const open = report.steps.at(-1);
    if (open && open.endedAt === undefined) Object.assign(open, { endedAt: now, ok: false, error: "interrupted" });
    report.status = "interrupted";
    report.finishedAt = now;
    report.error = report.switched
      ? `the updater stopped during ${report.step ?? "the update"}, after the install moved from ${shortRelease(report.from)} towards ${shortRelease(report.to)}; check which release is running and run the update again`
      : `the updater stopped during ${report.step ?? "the update"}; the install was not changed`;
    delete report.waiting;
    saveReport(paths, report);
    rmSync(giveWayFile(paths, report.id), { force: true });
  }
  return stale;
}

/** Where a rollback keeps the database that the failed release had changed (src/update/rollback-db.ts). */
export const newerDatabase = (paths: UpdatePaths, id: string) => join(paths.backups, `${id}.newer.sqlite`);

/** Keeps the newest `keepRuns` reports with their logs, and the databases of the newest `keepBackups` runs that made a backup. */
export function pruneUpdateFiles(paths: UpdatePaths, keepRuns = 20, keepBackups = 2): void {
  const reports = listReports(paths);
  for (const report of reports.slice(keepRuns)) {
    rmSync(join(paths.runs, `${report.id}.json`), { force: true });
    rmSync(join(paths.logs, `${report.id}.log`), { force: true });
  }
  if (!existsSync(paths.backups)) return;
  const keep = new Set(
    reports
      .filter((report) => report.dbBackup)
      .slice(0, keepBackups)
      .flatMap((report) => [report.dbBackup, newerDatabase(paths, report.id)]),
  );
  for (const name of readdirSync(paths.backups)) {
    if (!keep.has(join(paths.backups, name))) rmSync(join(paths.backups, name), { force: true });
  }
}
