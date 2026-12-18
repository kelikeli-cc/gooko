// The live server's side of an update: what it tells the updater on the loopback control endpoint (`POST
// /local/update`, authenticated with the 0600 local credential), and the hold that keeps new work off between "idle"
// and the restart. The updater is another process: it may not reach into the server any other way.
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../atomic-write.ts";
import { INSTALL_DIR, type Release } from "../release.ts";
import { type UpdatePaths, updateRunning } from "./report.ts";
import type { LiveStatus } from "./types.ts";

export { INSTALL_DIR };

/** Set in a detached updater, so it runs the update itself rather than starting another and following it. */
export const DETACHED_ENV = "GOOKO_UPDATE_DETACHED";

/** Which Node runs the updater, from which server tree: this one's, or (for the app's copy) the newer app's. */
export interface UpdaterRunner {
  readonly node: string;
  readonly dir: string;
}

/** The newer app's copy of the server runs its own update: the copy being replaced never replaces itself. */
export const appRunner = (helper: string): UpdaterRunner => ({
  node: join(helper, "Contents", "Resources", "node"),
  dir: join(helper, "Contents", "Resources", "server"),
});

/**
 * Starts `node src/cli.ts update <args>` as a child of nobody: the shell backgrounds it in a session of its own and
 * exits, so neither the server's restart nor a closed terminal (an SSH session that drops) takes it down.
 */
export function launchUpdater(args: readonly string[], runner: UpdaterRunner = { node: process.execPath, dir: INSTALL_DIR }): void {
  spawn("/bin/sh", ["-c", '"$@" </dev/null >/dev/null 2>&1 &', "sh", runner.node, "src/cli.ts", "update", ...args], {
    cwd: runner.dir,
    detached: true,
    stdio: "ignore",
    env: { ...process.env, [DETACHED_ENV]: "1" },
  }).unref();
}

interface ServiceBase {
  readonly pid: number;
  readonly installDir: string;
  /** How it was installed (src/release.ts); missing in files written before this was recorded: a checkout. */
  readonly mode?: Release["mode"];
}

/** How the running server can be restarted, written at every start so an updater (another process) can read it. */
export type ServiceInfo =
  | ({ readonly manager: "launchd"; readonly target: string } & ServiceBase)
  /** A supervisor that restarts the server when it exits (GOOKO_SERVICE_RESTART=signal): SIGTERM is the restart. */
  | ({ readonly manager: "signal" } & ServiceBase)
  | ({ readonly manager: "none" } & ServiceBase);

/**
 * launchd names the job in XPC_SERVICE_NAME, but children inherit it, so the label only counts when launchd's pid for
 * that job is this process or its parent (the app's launcher helper spawns node as a child).
 */
export function detectService(env: NodeJS.ProcessEnv = process.env, run: (args: string[]) => string = launchctl, mode?: Release["mode"]): ServiceInfo {
  const base = { pid: process.pid, installDir: INSTALL_DIR, ...(mode ? { mode } : {}) };
  if (env.GOOKO_SERVICE_RESTART === "signal") return { manager: "signal", ...base };
  const label = env.XPC_SERVICE_NAME;
  if (process.platform === "darwin" && label && label !== "0" && typeof process.getuid === "function") {
    for (const domain of [`gui/${process.getuid()}`, `user/${process.getuid()}`]) {
      try {
        const pid = Number(/^\s*pid = (\d+)/m.exec(run(["print", `${domain}/${label}`]))?.[1]);
        if (pid === process.pid || pid === process.ppid) return { manager: "launchd", target: `${domain}/${label}`, ...base };
      } catch {}
    }
  }
  return { manager: "none", ...base };
}

function launchctl(args: string[]): string {
  return execFileSync("launchctl", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 });
}

export const serviceFile = (serverDir: string) => join(serverDir, "service.json");

export function writeServiceInfo(serverDir: string, info: ServiceInfo): void {
  const file = serviceFile(serverDir);
  writeFileAtomic(file, `${JSON.stringify(info, null, 2)}\n`, 0o600);
}

export function readServiceInfo(serverDir: string): ServiceInfo | undefined {
  try {
    return JSON.parse(readFileSync(serviceFile(serverDir), "utf8")) as ServiceInfo;
  } catch {
    return undefined;
  }
}

export interface UpdateControlOptions {
  readonly paths: UpdatePaths;
  readonly release: Release;
  /** What is in flight right now: turns, setups, routine runs. */
  readonly inFlight: () => string[];
  /** Refuses (true) or takes (false) new turns, sessions and routine runs. Nothing running is stopped. */
  readonly setHold: (on: boolean) => void;
  readonly onHoldChange?: (heldBy: string | undefined) => void;
  /** How often a held server checks that its updater is still alive. */
  readonly watchMs?: number;
}

export interface UpdateControl {
  handle(op: string, body: Record<string, unknown>): unknown;
  status(): LiveStatus;
  dispose(): void;
}

export function createUpdateControl(options: UpdateControlOptions): UpdateControl {
  const startedAt = Date.now();
  let heldBy: string | undefined;
  let watch: NodeJS.Timeout | undefined;
  const status = (): LiveStatus => ({
    pid: process.pid,
    ...(options.release.commit ? { commit: options.release.commit } : {}),
    release: options.release.id,
    startedAt,
    waiting: options.inFlight(),
    ...(heldBy ? { heldBy } : {}),
  });
  const release = () => {
    if (!heldBy) return;
    heldBy = undefined;
    if (watch) clearInterval(watch);
    watch = undefined;
    options.setHold(false);
    options.onHoldChange?.(undefined);
  };
  return {
    status,
    handle(op, body) {
      const runId = typeof body.runId === "string" ? body.runId : "";
      if (op === "status") return status();
      if (op === "hold" && runId) {
        const waiting = options.inFlight();
        if (heldBy && heldBy !== runId) {
          // Runs are one at a time (the update lock), so another run asking means the holder died. The hold becomes
          // its under the same rule as a new one; until then new work stays off, so what runs can finish.
          if (waiting.length === 0 || body.force === true) {
            heldBy = runId;
            options.onHoldChange?.(heldBy);
          }
        } else if (!heldBy && (waiting.length === 0 || body.force === true)) {
          heldBy = runId;
          options.setHold(true);
          options.onHoldChange?.(heldBy);
          // An updater that died after taking the hold must not leave the server refusing work for ever.
          watch = setInterval(() => !updateRunning(options.paths) && release(), options.watchMs ?? 5_000);
          watch.unref();
        }
        return { held: heldBy === runId, waiting };
      }
      if (op === "release" && runId) {
        if (heldBy === runId) release();
        return { held: false, waiting: options.inFlight() };
      }
      throw new Error(`unknown update operation: ${op}`);
    },
    dispose() {
      if (watch) clearInterval(watch);
    },
  };
}
