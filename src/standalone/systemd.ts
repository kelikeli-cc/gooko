// The standalone server (docs/server.md) as a systemd user service: `gooko-server service install` puts the package it
// runs from at ~/.gooko/server/release and starts it from there, at boot and after a crash. Nothing here needs root.
//
// What the unit relies on:
//   - SIGTERM is the restart (`GOOKO_SERVICE_RESTART=signal`, src/update/control.ts): the server drains and exits, and
//     `Restart=always` starts whatever is installed by then.
//   - `KillMode=process`: only the server is stopped. A conversation's background jobs and the updater, which the server
//     started, go on over its restart; Pi's processes end with their input.
//   - gooko.env is read by the launcher (scripts/gooko-server.sh), as a shell reads it, not by systemd.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import type { GookoHome } from "../home.ts";
import { tryLock } from "../lock.ts";
import { INSTALL_DIR, readReleaseFile } from "../release.ts";
import { compareReleases } from "../shared/version.ts";
import { sideBySide } from "../update/copies.ts";
import { ensureUpdateDirs, updatePaths } from "../update/report.ts";
import { liveStatus } from "../update/system.ts";

export const UNIT = "gooko-server.service";
/** The drain of a stop (src/main.ts) fits in it. */
const STOP_SECONDS = 180;
const START_TIMEOUT_MS = 90_000;

export interface CommandResult {
  readonly status: number | null;
  readonly output: string;
}
export type Exec = (command: string, args: readonly string[], timeoutMs?: number) => CommandResult;

/** A login over SSH or sudo may come without the runtime directory's variable, which `systemctl --user` finds its manager by. */
function userManagerEnv(): NodeJS.ProcessEnv {
  const runtime = `/run/user/${userInfo().uid}`;
  return process.env.XDG_RUNTIME_DIR || !existsSync(runtime) ? process.env : { ...process.env, XDG_RUNTIME_DIR: runtime };
}

const execSystem: Exec = (command, args, timeoutMs = 30_000) => {
  const result = spawnSync(command, [...args], { encoding: "utf8", timeout: timeoutMs, env: userManagerEnv() });
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ? String(result.error.message) : ""}`.trim() };
};

export interface ServicePaths {
  readonly root: string;
  /** The package the service runs. */
  readonly installed: string;
  readonly log: string;
  readonly unit: string;
  /** The command on the person's PATH. */
  readonly link: string;
}

export function servicePaths(home: Pick<GookoHome, "root">, userHome = homedir(), configHome = process.env.XDG_CONFIG_HOME): ServicePaths {
  return {
    root: home.root,
    installed: join(home.root, "server", "release"),
    log: join(home.root, "server", "logs", "gooko.log"),
    unit: join(configHome || join(userHome, ".config"), "systemd", "user", UNIT),
    link: join(userHome, ".local", "bin", "gooko-server"),
  };
}

/** `%` starts a specifier in every value of a unit. */
const plain = (value: string) => value.replaceAll("%", "%%");
/** One quoted word of `ExecStart` or `Environment`. */
const word = (value: string) => `"${plain(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

export function unitFile(paths: ServicePaths): string {
  return `[Unit]
Description=Gooko server
# A server that keeps failing (a full disk, a port in use) is tried again until it is fixed.
StartLimitIntervalSec=0

[Service]
ExecStart=${word(join(paths.installed, "gooko-server")).replaceAll("$", "$$$$")} run
WorkingDirectory=${plain(join(paths.root, "server"))}
Environment=${word(`GOOKO_HOME=${paths.root}`)} GOOKO_SERVICE_RESTART=signal LANG=C.UTF-8
Restart=always
RestartSec=2
KillMode=process
TimeoutStopSec=${STOP_SECONDS}
OOMPolicy=continue
StandardOutput=append:${plain(paths.log)}
StandardError=append:${plain(paths.log)}

[Install]
WantedBy=default.target
`;
}

/** Whether `link` is ours to make or remove: nothing there, or a link into a Gooko package. */
function ourLink(link: string): boolean {
  try {
    return lstatSync(link).isSymbolicLink() && readlinkSync(link).endsWith("/gooko-server");
  } catch {
    return true;
  }
}

export interface ServiceOptions {
  readonly home: GookoHome;
  readonly paths?: ServicePaths;
  /** The package this command runs from. */
  readonly from?: string;
  readonly exec?: Exec;
  readonly say?: (line: string) => void;
  /** Resolves with the release of the server that answers now, if one does. */
  readonly live?: () => Promise<string | undefined>;
  readonly startTimeoutMs?: number;
}

export interface SystemdService {
  install(): Promise<void>;
  uninstall(): void;
  restart(): void;
  status(): CommandResult;
}

export function systemdService(options: ServiceOptions): SystemdService {
  const { home, exec = execSystem, say = console.log, startTimeoutMs = START_TIMEOUT_MS } = options;
  const paths = options.paths ?? servicePaths(home);
  const from = options.from ?? dirname(INSTALL_DIR);
  const serverDir = join(home.root, "server");
  const live = options.live ?? (async () => (await liveStatus(serverDir))?.release);
  const { installed } = paths;
  const copies = sideBySide({ installed, target: "the release", serverDir: (copy) => join(copy, "server") });

  const systemctl = (...args: string[]) => exec("systemctl", ["--user", ...args], (STOP_SECONDS + 20) * 1000);
  const must = (...args: string[]) => {
    const result = systemctl(...args);
    if (result.status !== 0) throw new Error(`systemctl --user ${args.join(" ")} failed: ${result.output}`);
  };
  /** The update lock: no update moves the package or restarts the service meanwhile. */
  const holdUpdates = () => {
    const updates = updatePaths(serverDir);
    ensureUpdateDirs(updates);
    const unlock = tryLock(updates.lock);
    if (!unlock) throw new Error("an update or another install is running; try again once it is done");
    return unlock;
  };
  const needManager = () => {
    if (process.platform !== "linux" && !options.exec) throw new Error("the service command is for Linux with systemd");
    const { status, output } = systemctl("show-environment");
    if (status !== 0) {
      throw new Error(
        `systemd's user services are not available here (${output || "no answer"}).\nIn a container, or under another supervisor, run \`gooko-server run\` in the foreground instead; docs/server.md says how.`,
      );
    }
  };

  /** Starts it again after a boot without a login; systemd asks an administrator on some machines. */
  const linger = () => {
    const user = userInfo().username;
    exec("loginctl", ["enable-linger", user]);
    if (!/Linger=yes/.test(exec("loginctl", ["show-user", user, "--property=Linger"]).output))
      say(`\nIt stops when you log out, and does not start at boot, until you run once:\n  sudo loginctl enable-linger ${user}`);
  };

  const link = () => {
    if (!ourLink(paths.link)) return say(`${paths.link} is something else and was left alone; the command is ${join(installed, "gooko-server")}`);
    mkdirSync(dirname(paths.link), { recursive: true });
    rmSync(paths.link, { force: true });
    symlinkSync(join(installed, "gooko-server"), paths.link);
    if (!(process.env.PATH ?? "").split(":").includes(dirname(paths.link))) say(`${dirname(paths.link)} is not on your PATH yet; the command is ${paths.link}`);
  };

  return {
    async install() {
      const release = readReleaseFile(join(from, "server"));
      if (release?.kind !== "standalone") throw new Error(`${from} is not the server's package; see docs/server.md`);
      needManager();
      const unlock = holdUpdates();
      try {
        mkdirSync(dirname(paths.log), { recursive: true, mode: 0o700 });
        const target = copies.releaseOf(from)!;
        const current = copies.releaseOf(installed);
        const inPlace = from === installed;
        if (!inPlace && current && compareReleases(target, current) === -1)
          throw new Error(`${current.id} is installed, which is newer than ${target.id}: an older server may not read its data`);
        if (!inPlace) {
          rmSync(copies.next, { recursive: true, force: true });
          const copied = exec("cp", ["-a", from, copies.next], 10 * 60_000);
          if (copied.status !== 0) throw new Error(`copying the package to ${copies.next} failed: ${copied.output}`);
        }
        mkdirSync(dirname(paths.unit), { recursive: true });
        // Written before the stop: from here on, whatever fails, `service install` again puts it right.
        writeFileSync(paths.unit, unitFile(paths), { mode: 0o644 });
        must("daemon-reload");
        if (systemctl("is-active", "--quiet", UNIT).status === 0) say("stopping the running server (running turns finish first)");
        systemctl("stop", UNIT);
        if (!inPlace) {
          rmSync(copies.previous, { recursive: true, force: true });
          if (existsSync(installed)) renameSync(installed, copies.previous);
          renameSync(copies.next, installed);
        }
        link();
        must("enable", UNIT);
        must("start", UNIT);
        const deadline = Date.now() + startTimeoutMs;
        while ((await live().catch(() => undefined)) !== target.id) {
          if (Date.now() >= deadline) throw new Error(`the server did not start in time; its log: ${paths.log}`);
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        say(`Gooko server ${target.id} is running`);
        linger();
      } finally {
        unlock();
      }
    },
    uninstall() {
      needManager();
      const unlock = holdUpdates();
      try {
        systemctl("disable", "--now", UNIT);
        rmSync(paths.unit, { force: true });
        must("daemon-reload");
        if (ourLink(paths.link)) rmSync(paths.link, { force: true });
        say(`removed the service. Your data and the program are still in ${home.root}`);
      } finally {
        unlock();
      }
    },
    restart: () => must("restart", UNIT),
    status: () => systemctl("status", "--no-pager", "--lines=0", UNIT),
  };
}
