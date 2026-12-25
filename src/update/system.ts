// The real machine behind the update engine's ports: the release source (git and pnpm in the install's checkout, the
// app's copy of the server, or the server's own package), the boot smoke test, the database backup, the live server's loopback control
// endpoint and the service manager.
import { execFile, spawn } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { request } from "node:https";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { type GookoHome, serverEnv } from "../home.ts";
import { tryLock } from "../lock.ts";
import { readReleaseFile } from "../release.ts";
import { appSource } from "./app-source.ts";
import { INSTALL_DIR, readServiceInfo, type ServiceInfo } from "./control.ts";
import { gitSource } from "./git-source.ts";
import { ensureUpdateDirs, newerDatabase, pruneUpdateFiles, saveReport, updatePaths } from "./report.ts";
import { standaloneSource } from "./standalone-source.ts";
import type { GitPort, LiveStatus, UpdatePorts } from "./types.ts";

const SMOKE_TIMEOUT_MS = 90_000;

export interface SystemOptions {
  readonly home: GookoHome;
  readonly runId: string;
  /** The install's checkout (default: the one this code runs from). */
  readonly installDir?: string;
  /** Update the app's copy of the server from this newer one (`…/Gooko.app/Contents/Helpers/Gooko Server.app`). */
  readonly appSource?: string;
  readonly log?: (line: string) => void;
}

/** One directory under two names (the server records real paths; a home may be reached through a link). */
const sameDir = (a: string, b: string) => {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return a === b;
  }
};

/** Where the app installs its copy of the server (apps/desktop/electron/server-install.ts). */
export const installedHelper = (serverDir: string) => join(serverDir, "Gooko Server.app");

type Run = (command: string, args: readonly string[], options?: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }) => Promise<string>;

/** Runs a command, keeps its output in the run's log, and fails with the end of that output. */
export function runner(logFile: string | undefined, baseEnv: NodeJS.ProcessEnv): Run {
  return (command, args, options = {}) =>
    new Promise<string>((resolve, reject) => {
      execFile(
        command,
        [...args],
        { cwd: options.cwd, env: options.env ?? baseEnv, encoding: "utf8", maxBuffer: 64 * 2 ** 20, timeout: options.timeoutMs ?? 20 * 60_000 },
        (error, stdout, stderr) => {
          try {
            if (logFile) appendFileSync(logFile, `$ ${command} ${args.join(" ")}${options.cwd ? `  (in ${options.cwd})` : ""}\n${stdout}${stderr}\n`);
          } catch {
            // A full disk must not hide the command's own result.
          }
          if (!error) return resolve(stdout.trim());
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            // Started by the server, the updater has the service's PATH, not a login shell's.
            const path = (options.env ?? baseEnv).PATH ?? "";
            return reject(new Error(`${command} was not found on PATH (${path}); the service's PATH must include it`));
          }
          const tail = `${stdout}\n${stderr}`.trim().split("\n").slice(-25).join("\n").slice(-3000);
          reject(new Error(`${command} ${args.slice(0, 3).join(" ")} failed${tail ? `:\n${tail}` : `: ${error.message}`}`));
        },
      );
    });
}

export function gitPort(dir: string, run: Run): GitPort {
  const git = (...args: string[]) => run("git", args, { cwd: dir });
  const quiet = (...args: string[]) =>
    git(...args).then(
      (out) => out,
      () => undefined,
    );
  return {
    head: () => git("rev-parse", "HEAD"),
    branch: async () => (await quiet("symbolic-ref", "--quiet", "--short", "HEAD")) || undefined,
    dirty: async () => (await git("diff", "--name-only", "HEAD")).split("\n").filter(Boolean),
    upstream: async (branch) => {
      const remote = await quiet("config", "--get", `branch.${branch}.remote`);
      const merge = await quiet("config", "--get", `branch.${branch}.merge`);
      return remote && remote !== "." && merge ? { remote, branch: merge.replace(/^refs\/heads\//, "") } : undefined;
    },
    fetch: async (remote, branch) => void (await git("fetch", "--no-tags", "--", remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`)),
    // Not forced: a release's tag does not move, and one that differs here is not overwritten. One name, no pattern.
    fetchTag: async (remote, tag) => {
      if (!/^\w[\w.+-]*(?:\/\w[\w.+-]*)*$/.test(tag) || tag.includes("..")) throw new Error(`not a tag name: ${tag}`);
      await git("fetch", "--no-tags", "--", remote, `refs/tags/${tag}:refs/tags/${tag}`);
    },
    resolve: (ref) => quiet("rev-parse", "--verify", "--quiet", `${ref}^{commit}`),
    isAncestor: async (ancestor, descendant) => (await quiet("merge-base", "--is-ancestor", ancestor, descendant)) !== undefined,
    tagsAt: async (sha) => (await git("tag", "--points-at", sha)).split("\n").filter(Boolean),
    log: async (from, to, paths) =>
      (await git("log", "--format=%H%x09%s", `${from}..${to}`, ...(paths ? ["--", ...paths] : [])))
        .split("\n")
        .filter(Boolean)
        .map((line) => ({ sha: line.slice(0, line.indexOf("\t")), subject: line.slice(line.indexOf("\t") + 1) })),
    versionAt: async (sha) => {
      try {
        const { version } = JSON.parse((await quiet("show", `${sha}:package.json`)) ?? "") as { version?: unknown };
        return typeof version === "string" ? version : undefined;
      } catch {
        return undefined;
      }
    },
    addWorktree: async (target, sha) => {
      if (existsSync(target)) await quiet("worktree", "remove", "--force", target);
      rmSync(target, { recursive: true, force: true });
      await git("worktree", "add", "--detach", target, sha);
    },
    removeWorktree: async (target) => {
      await quiet("worktree", "remove", "--force", target);
      rmSync(target, { recursive: true, force: true });
      await quiet("worktree", "prune");
    },
    fastForward: async (sha) => void (await git("merge", "--ff-only", sha)),
    resetTo: async (sha) => void (await git("reset", "--keep", sha)),
  };
}

interface LocalCredential {
  readonly port: number;
  readonly fp: string;
  readonly secret: string;
}

function readLocalCredential(serverDir: string): LocalCredential | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(serverDir, "local.json"), "utf8")) as Partial<LocalCredential>;
    return typeof raw.port === "number" && typeof raw.fp === "string" && typeof raw.secret === "string" ? (raw as LocalCredential) : undefined;
  } catch {
    return undefined;
  }
}

/** One operation on a server's loopback control endpoint, with its certificate pinned like any client's. */
function control<T>(credential: LocalCredential, op: string, body: Record<string, unknown> = {}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const payload = JSON.stringify({ ...body, op, secret: credential.secret });
    const req = request(
      {
        host: "127.0.0.1",
        port: credential.port,
        path: "/local/update",
        method: "POST",
        rejectUnauthorized: false,
        // A fresh connection every time, so its certificate is checked before the secret is written to it.
        agent: false,
        timeout: 10_000,
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(payload) },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (text += chunk));
        res.on("end", () => {
          try {
            const parsed = JSON.parse(text) as T & { error?: string };
            if (res.statusCode === 200) resolve(parsed);
            else reject(new Error(`the server refused ${op}: ${parsed.error ?? res.statusCode}`));
          } catch {
            reject(new Error(`the server answered ${op} with ${res.statusCode}`));
          }
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error(`the server did not answer ${op}`)));
    req.on("error", reject);
    req.on("socket", (socket) => {
      socket.once("secureConnect", () => {
        const peer = (socket as import("node:tls").TLSSocket).getPeerCertificate().fingerprint256;
        if (peer === credential.fp) return req.end(payload);
        req.destroy(new Error("the server's certificate does not match its local credential"));
      });
    });
  });
}

/** The pid in the server lock, when that process is alive. */
function serverPid(serverDir: string): number | undefined {
  try {
    const pid = Number(readFileSync(join(serverDir, "server.lock"), "utf8").trim());
    if (!Number.isInteger(pid) || pid <= 0) return undefined;
    process.kill(pid, 0);
    return pid;
  } catch {
    return undefined;
  }
}

/** The live server on this home: undefined when none runs, an error when one runs but does not answer. */
export async function liveStatus(serverDir: string): Promise<LiveStatus | undefined> {
  const credential = readLocalCredential(serverDir);
  if (!credential) {
    if (serverPid(serverDir)) throw new Error("the server is starting or stopping");
    return undefined;
  }
  try {
    return await control<LiveStatus>(credential, "status");
  } catch (error) {
    if (!serverPid(serverDir)) return undefined;
    throw error;
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => (address && typeof address === "object" ? resolve(address.port) : reject(new Error("no free port"))));
    });
  });
}

/** Whether `pid` is this process or one of its ancestors. */
async function insideProcessTree(pid: number, run: Run): Promise<boolean> {
  let current = process.pid;
  for (let depth = 0; depth < 64 && current > 1; depth += 1) {
    if (current === pid) return true;
    current = Number(await run("ps", ["-o", "ppid=", "-p", String(current)]).catch(() => "0"));
  }
  return false;
}

export function systemPorts(options: SystemOptions): UpdatePorts {
  const { home, runId } = options;
  const installDir = options.installDir ?? INSTALL_DIR;
  const serverDir = join(home.root, "server");
  const database = join(serverDir, "app.sqlite");
  const paths = updatePaths(serverDir);
  ensureUpdateDirs(paths);
  const logFile = join(paths.logs, `${runId}.log`);
  const log = (line: string) => {
    appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
    options.log?.(line);
  };
  // GitHub traffic goes through Gooko's proxy when the server's own requests take it, like every other git call it makes.
  const env = serverEnv(home);
  const run = runner(logFile, env);
  const service = (): ServiceInfo | undefined => readServiceInfo(serverDir);

  /** Copies of the settings and the database in a throwaway home: the candidate may migrate them, the live ones stay. */
  const copyState = (target: string) => {
    mkdirSync(join(target, "server"), { recursive: true, mode: 0o700 });
    if (existsSync(join(home.root, "settings.json"))) cpSync(join(home.root, "settings.json"), join(target, "settings.json"));
    if (existsSync(database)) backupDatabase(database, join(target, "server", "app.sqlite"));
  };

  /** Boots `node src/main.ts` in `dir` on a copy of the state and waits until it reports ready as `release`. */
  const smoke = async (node: string, dir: string, release: string) => {
    const temp = mkdtempSync(join(paths.dir, "smoke-"));
    const port = await freePort();
    copyState(temp);
    const child = spawn(node, ["src/main.ts"], {
      cwd: dir,
      env: { ...env, GOOKO_HOME: temp, GOOKO_PORT: String(port), GOOKO_BIND: "127.0.0.1", GOOKO_SMOKE: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const collect = (chunk: Buffer) => {
      output = `${output}${chunk.toString("utf8")}`.slice(-8000);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
    let exitCode: number | null | undefined;
    void exited.then((code) => (exitCode = code));
    try {
      const deadline = Date.now() + SMOKE_TIMEOUT_MS;
      for (;;) {
        if (exitCode !== undefined) throw new Error(`the candidate server exited (${exitCode}) before it was ready:\n${output.trim().slice(-2000)}`);
        const status = await liveStatus(join(temp, "server")).catch(() => undefined);
        if (status && status.pid === child.pid) {
          const reported = status.release ?? status.commit;
          if (reported !== release) throw new Error(`the candidate server reports ${reported ?? "no release"}, expected ${release}`);
          return;
        }
        if (Date.now() >= deadline) throw new Error(`the candidate server was not ready in ${SMOKE_TIMEOUT_MS / 1000}s:\n${output.trim().slice(-2000)}`);
        await sleep(250);
      }
    } finally {
      if (exitCode === undefined) {
        child.kill("SIGTERM");
        await Promise.race([exited, sleep(20_000).then(() => child.kill("SIGKILL"))]);
      }
      appendFileSync(logFile, `--- boot smoke test output ---\n${output}\n`);
      rmSync(temp, { recursive: true, force: true });
    }
  };
  const app = options.appSource;
  /** The package this server runs from, `…/release`, when it is one. */
  const standalone = !app && readReleaseFile(installDir)?.kind === "standalone" ? dirname(realpathSync(installDir)) : undefined;
  const source = () => {
    if (app) return appSource({ installed: installedHelper(serverDir), from: app, run, smoke });
    if (standalone)
      return standaloneSource({ installed: standalone, feed: process.env.GOOKO_SERVER_FEED, platform: `${process.platform}-${process.arch}`, run, smoke });
    return gitSource({
      git: gitPort(installDir, run),
      pnpm: {
        install: async (dir = installDir) => void (await run("pnpm", ["install", "--frozen-lockfile"], { cwd: dir })),
        check: async (dir) => void (await run("pnpm", ["check"], { cwd: dir })),
      },
      smoke: (dir, sha) => smoke(process.execPath, dir, sha),
      candidateDir: (sha) => join(paths.candidates, sha),
    });
  };

  return {
    clock: { now: () => Date.now(), sleep },
    source: source(),
    db: {
      async backup(id) {
        const target = join(paths.backups, `${id}.sqlite`);
        if (existsSync(database)) backupDatabase(database, target);
        return target;
      },
      async putAside(id) {
        const file = newerDatabase(paths, id);
        return existsSync(file) ? file : undefined;
      },
      prune: async () => pruneUpdateFiles(paths),
    },
    live: {
      status: () => liveStatus(serverDir),
      async hold(id, force) {
        const credential = readLocalCredential(serverDir);
        if (!credential) throw new Error("the server is not reachable");
        return control(credential, "hold", { runId: id, force });
      },
      async release(id) {
        const credential = readLocalCredential(serverDir);
        if (credential) await control(credential, "release", { runId: id });
      },
    },
    service: {
      async unavailable() {
        const info = service();
        if (!info) return "the server has not run from this Gooko home yet, so there is no service to restart";
        if (app) {
          const live = join(installedHelper(serverDir), "Contents", "Resources", "server");
          if (info.mode !== "app" || !sameDir(info.installDir, live)) return `the service runs ${info.installDir}, not the app's copy (${live})`;
        } else if (!sameDir(info.installDir, installDir)) {
          return `the service runs ${info.installDir}, not ${standalone ? "this copy" : "this checkout"} (${installDir}); run the update from there`;
        }
        if (info.manager === "none") {
          return "the server does not run under a service manager (launchd, systemd, or a supervisor declared with GOOKO_SERVICE_RESTART=signal), so it cannot be restarted";
        }
        const pid = serverPid(serverDir);
        if (pid && (await insideProcessTree(pid, run))) return "an update cannot run inside the server's own process tree: it would be killed by the restart";
        if (app) return undefined;
        // Before anything is prepared: the tools every later step needs.
        return run(standalone ? "tar" : "pnpm", ["--version"], { cwd: installDir }).then(
          () => undefined,
          (error: Error) => error.message,
        );
      },
      async restart() {
        const info = service();
        if (info?.manager === "launchd") return void (await run("launchctl", ["kickstart", "-k", info.target], { timeoutMs: 200_000 }));
        if (info?.manager === "signal") {
          // The supervisor starts it again when it exits; a server that is not running is the supervisor's to start.
          const pid = serverPid(serverDir);
          if (pid) process.kill(pid, "SIGTERM");
          return;
        }
        throw new Error("no service manager to restart through");
      },
    },
    reports: { save: (report) => saveReport(paths, report) },
    lock: () => tryLock(paths.lock),
    log,
  };
}

/** A consistent copy of a live WAL database. */
export function backupDatabase(source: string, target: string): void {
  rmSync(target, { force: true });
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.prepare("VACUUM INTO ?").run(target);
  } finally {
    db.close();
  }
}
