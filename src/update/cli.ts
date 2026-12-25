// `node src/cli.ts update [--check] [--force] [--by HH:MM] [--ref <commit | tag>]`: the update engine run on the host,
// outside the service's process tree. Typed in a terminal it starts itself detached (DETACHED_ENV) and follows that
// run's log, so a terminal or SSH session that closes stops only the following. The app's button and the agent's
// request start the detached run directly.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { GookoHome } from "../home.ts";
import { cliCommand } from "../release.ts";
import { loadSettings } from "../settings.ts";
import { appHelperFor } from "./app-source.ts";
import { appRunner, DETACHED_ENV, launchUpdater, readServiceInfo } from "./control.ts";
import { planFromRunning, runUpdate, UpdateLockedError, upToDate } from "./engine.ts";
import { activeRun, askToGiveWay, isRunId, newRunId, readReport, shortRelease, takeGiveWay, updatePaths } from "./report.ts";
import { systemPorts } from "./system.ts";
import type { UpdateReport, UpdateRequester } from "./types.ts";

const USAGE = `usage: ${cliCommand()} update [--check] [--force] [--by HH:MM] [--ref <commit | tag> | --app <Gooko Server.app>]`;
/** How long a new run waits for the one in progress to give way or finish. */
const GIVE_WAY_MS = 15 * 60_000;

interface UpdateArgs {
  check: boolean;
  force: boolean;
  /** Wait for idle until this local time at the latest (`03:00`). */
  by?: string;
  ref?: string;
  /** Update the app's copy of the server from this newer one; for a server the app installed, the default. */
  app?: string;
  id?: string;
  requester?: UpdateRequester;
}

/** The next time the clock shows `hh:mm` (today if still ahead, else tomorrow), in the host's time zone. */
export function nextClockTime(hhmm: string, now = new Date()): number | undefined {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (!match) return undefined;
  const at = new Date(now);
  at.setHours(Number(match[1]), Number(match[2]), 0, 0);
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return at.getTime();
}

export function parseUpdateArgs(args: readonly string[]): UpdateArgs | string {
  const parsed: UpdateArgs = { check: false, force: false };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const value = () => args[++i] ?? "";
    if (arg === "--check") parsed.check = true;
    else if (arg === "--force") parsed.force = true;
    else if (arg === "--by") {
      parsed.by = value();
      if (nextClockTime(parsed.by) === undefined) return "--by needs a time of day, like 03:00";
    } else if (arg === "--ref") {
      parsed.ref = value();
      if (!/^\w[\w./+-]*$/.test(parsed.ref)) return "--ref needs a commit or a release tag (or, with --app, a release)";
    } else if (arg === "--app") {
      parsed.app = value();
      if (!parsed.app.startsWith("/") || !parsed.app.endsWith(".app")) return "--app needs the path of a Gooko Server.app";
    } else if (arg === "--id") {
      // Given by the server when it starts the run for the app or a conversation, so it can find the report.
      parsed.id = value();
      if (!isRunId(parsed.id)) return "--id is not a run id";
    } else if (arg === "--requester") {
      const [kind, conversation] = value().split(/:(.*)/s);
      if (kind !== "app" && kind !== "agent") return "--requester is app or agent[:conversation]";
      parsed.requester = { kind, ...(conversation ? { conversation } : {}) };
    } else return USAGE;
  }
  return parsed;
}

const short = shortRelease;

export function describeReport(report: UpdateReport): string {
  const range = `${short(report.from)} → ${short(report.to)}`;
  switch (report.status) {
    case "up_to_date":
      return `already up to date at ${short(report.from)}`;
    case "succeeded":
      return `updated ${range}`;
    case "rolled_back":
      return `update ${range} failed and was rolled back to ${short(report.from)}: ${report.error}`;
    case "rollback_failed":
      return `update ${range} failed and the rollback did not verify, check the server: ${report.error}`;
    case "superseded":
      return `update ${range} gave way to a newer one, nothing was changed: ${report.error ?? ""}`;
    default:
      return `update ${report.status}, nothing was changed: ${report.error ?? ""}`;
  }
}

export async function updateCommand(home: GookoHome, args: readonly string[]): Promise<number> {
  const parsed = parseUpdateArgs(args);
  if (typeof parsed === "string") {
    console.error(parsed);
    return 1;
  }
  const id = parsed.id ?? newRunId();
  const serverDir = join(home.root, "server");
  // A server the app installed updates from an app's copy, never from git.
  const app = parsed.app ?? (readServiceInfo(serverDir)?.mode === "app" ? appHelperFor(serverDir) : undefined);
  // With an app, --ref is only the release that app must carry (the one the owner confirmed).
  if (app && parsed.ref && !parsed.ref.includes("+")) {
    console.error("the app's copy of the server updates from an app (--app); --ref names its release (version+build), not a commit");
    return 1;
  }
  if (!parsed.check && process.env[DETACHED_ENV] !== "1") {
    const rest = args.filter((arg, i) => !["--id", "--app"].includes(arg) && !["--id", "--app"].includes(args[i - 1] ?? ""));
    launchUpdater(["--id", id, ...(app ? ["--app", app] : []), ...rest], app ? appRunner(app) : undefined);
    return follow(home, id);
  }
  const paths = updatePaths(serverDir);
  // A newer run asks this one to give way with SIGTERM; it stops only before the hold (runUpdate checks `stopped`).
  let stop: { by?: string } | undefined;
  process.on("SIGTERM", () => {
    const by = takeGiveWay(paths, id);
    stop ??= by ? { by } : {};
  });
  const ports = systemPorts({ home, runId: id, ...(app ? { appSource: app } : {}), log: (line) => console.error(line) });
  ports.log(`update ${id}: running as pid ${process.pid}`);
  const { remote, branch } = loadSettings(home).update;
  const options = { ...(parsed.ref ? { ref: parsed.ref } : {}), ...(remote ? { remote } : {}), ...(branch ? { branch } : {}) };
  if (parsed.check) {
    const result = await planFromRunning(ports, options).catch((error: unknown) => ({
      ok: false as const,
      reason: error instanceof Error ? error.message : String(error),
    }));
    if (!result.ok) {
      console.error(`cannot update: ${result.reason}`);
      return 1;
    }
    const { plan } = result;
    console.log(`current ${plan.from}\ntarget  ${plan.to} (${plan.source})`);
    if (plan.installed) console.log(`install ${plan.installed} (not what the server runs: the update brings it to the target and restarts onto it)`);
    if (plan.jump) console.log(`moves ${plan.branch} to the target: a newer release that does not contain this fix of an older one (not a fast-forward)`);
    if (upToDate(plan)) console.log("up to date");
    else if (plan.serverCommits?.length === 0) console.log("nothing the server runs changes: only the apps or the docs");
    for (const commit of plan.commits) console.log(`  ${short(commit.sha)} ${commit.subject}`);
    return 0;
  }
  let deadline = parsed.by ? nextClockTime(parsed.by) : undefined;
  const giveUpAt = Date.now() + GIVE_WAY_MS;
  let said = "";
  for (;;) {
    try {
      const report = await runUpdate(ports, {
        id,
        force: parsed.force,
        ...options,
        ...(deadline !== undefined ? { deadline } : {}),
        ...(parsed.requester ? { requester: parsed.requester } : {}),
        stopped: () => stop,
      });
      ports.log(`update ${id}: ${describeReport(report)}`);
      if (report.dbBackup) ports.log(`update ${id}: database backup from before the switch: ${report.dbBackup}`);
      return report.status === "succeeded" || report.status === "up_to_date" ? 0 : 1;
    } catch (error) {
      if (!(error instanceof UpdateLockedError)) throw error;
    }
    // Another run holds the lock. Before its hold it gives way to this newer one, which keeps the earlier deadline;
    // after it, this waits for it to end and then updates from where it left the install.
    const active = activeRun(paths);
    if (active?.deadline !== undefined) deadline = Math.min(deadline ?? active.deadline, active.deadline);
    const now =
      active && askToGiveWay(paths, active, id) ? `asked update ${active.id} to give way` : `waiting for update ${active?.id ?? "in progress"} to end`;
    if (now !== said) {
      said = now;
      ports.log(`update ${id}: ${now}`);
    }
    if (stop) return 1;
    if (Date.now() > giveUpAt) {
      ports.log(`update ${id}: gave up, another update is still running`);
      return 1;
    }
    await sleep(2_000);
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Prints the detached run's log as it grows until its report ends, or its process does. Closing the terminal or
 * Ctrl-C stops only this: the run goes on.
 */
async function follow(home: GookoHome, id: string): Promise<number> {
  const paths = updatePaths(join(home.root, "server"));
  const log = join(paths.logs, `${id}.log`);
  let seen = "";
  const print = () => {
    if (!existsSync(log) || statSync(log).size <= Buffer.byteLength(seen)) return;
    const text = readFileSync(log, "utf8").slice(seen.length);
    seen += text;
    process.stderr.write(text.replace(/^\S+Z /gm, ""));
  };
  process.on("SIGINT", () => {
    console.error(`\nstill running in the background; its log: ${log}`);
    process.exit(130);
  });
  console.error(`update ${id}: started in the background; its log: ${log}`);
  for (let tick = 0; ; tick += 1) {
    print();
    const report = readReport(paths, id);
    if (report && report.status !== "running") {
      print();
      console.log(`${describeReport(report)}\nreport: ${join(paths.runs, `${id}.json`)}`);
      return report.status === "succeeded" || report.status === "up_to_date" ? 0 : 1;
    }
    // Ended without a final report (gave up waiting for another run, or crashed): its log says what happened.
    const pid = Number(/running as pid (\d+)/.exec(seen)?.[1]) || undefined;
    if (pid ? !alive(pid) : tick > 30) {
      print();
      console.error(`update ${id}: the background run ${pid ? "ended" : "did not start"}; its log: ${log}`);
      return 1;
    }
    await sleep(1_000);
  }
}
