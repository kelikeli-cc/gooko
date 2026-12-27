// Self-update, end to end, on a throwaway install (docs/testing.md): a clone of this checkout's HEAD as the install,
// its own bare remote, a temp GOOKO_HOME and port, and this script as the service manager (a foreground supervisor
// that starts the server again whenever it exits, like launchd's KeepAlive). Never touches ~/.gooko or the live
// service, needs no model.
//   node spikes/update.ts            (commit your work first: the install is cloned from HEAD)
//   node spikes/update.ts --launchd  the service manager is launchd: a throwaway job of its own label in gui/<uid>,
//                                    shaped like scripts/launchd.sh (bash exec node, PATH, KeepAlive, ExitTimeOut),
//                                    restarted with `launchctl kickstart -k`; booted out and removed at the end
//   node spikes/update.ts --keep     keeps the temp folder for a look at the reports and logs
// 1. A → B: validated in a worktree, switched in place, restarted, healthy as B.
// 2. B → C1 (does not boot): caught by the boot smoke test, nothing switched, the server never restarts.
// 3. B → C2 (boots in the smoke test, adds a table and dies in the service): rolled back to B, which is healthy on
//    the database as C2 left it; the backup from before the switch is kept for a person.
// 4. Refusals and overlaps: local changes; a newer update while one validates (the older gives way); a run whose
//    terminal goes away (only the following stops).
// 5. B → D asked for from the app: the updater started by the server outlives the restart.
// 6. D → E pulled by hand first: the checkout is E, the server still D; the update validates E and restarts onto it.

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { WireError } from "../src/shared/error-codes.ts";
import type { UpdateReport } from "../src/update/types.ts";

const { pairLocal, Connection } = createRequire(import.meta.url)("../apps/desktop/electron/transport.cjs") as {
  pairLocal(port: number, fp: string, secret: string, name: string): Promise<{ urls: string[]; fp: string; token: string }>;
  Connection: new (pairing: { urls: string[]; fp: string; token: string }) => import("node:events").EventEmitter & { send(m: unknown): void; close(): void };
};
const SOURCE = fileURLToPath(new URL("..", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "gooko-update-spike-"));
const remote = join(root, "remote.git");
const install = join(root, "install");
const author = join(root, "author");
const gookoHome = join(root, "home");
const serverDir = join(gookoHome, "server");
const keep = process.argv.includes("--keep");
const launchd = process.argv.includes("--launchd");

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failures += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const sh = (cwd: string, command: string, ...args: string[]) =>
  execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const git = (cwd: string, ...args: string[]) => sh(cwd, "git", "-c", "user.name=spike", "-c", "user.email=spike@local", "-c", "commit.gpgsign=false", ...args);
const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

if (git(SOURCE, "status", "--porcelain", "--untracked-files=no")) console.log("note: uncommitted changes are not part of the install under test\n");

// --- the throwaway install: a remote, a clone tracking it, its dependencies ---
git(root, "init", "-q", "--bare", "-b", "main", remote);
git(SOURCE, "push", "-q", remote, "HEAD:refs/heads/main");
git(root, "clone", "-q", remote, install);
git(root, "clone", "-q", remote, author);
const A = git(install, "rev-parse", "HEAD");
console.log(`install ${install}\nhome    ${gookoHome}\nA       ${A}\ninstalling dependencies…`);
sh(install, "pnpm", "install", "--frozen-lockfile");
mkdirSync(gookoHome, { recursive: true });

const serverEnv = {
  GOOKO_HOME: gookoHome,
  GOOKO_PORT: String(await freePort()),
  GOOKO_BIND: "127.0.0.1",
};
/** What the owner's shell has when he runs the updater over SSH. */
const env = { ...process.env, ...serverEnv, ...(launchd ? {} : { GOOKO_SERVICE_RESTART: "signal" }) };

// --- the service manager: launchd, or this process ---
let stopping = false;
let child: ChildProcess | undefined;
const serverLogFile = join(root, "server.log");
const label = `gooko-update-spike-${process.pid}`;
const domain = `gui/${process.getuid?.()}`;
const plist = join(root, `${label}.plist`);
const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const startService = () => {
  if (!launchd) return void supervise();
  // Only what the tools need, like `tool_dirs` in scripts/launchd.sh: not this shell's whole PATH.
  const dirs = ["pnpm", "git"].map((tool) => dirname(sh(root, "/bin/sh", "-c", `command -v ${tool}`)));
  const path = [...new Set([dirname(process.execPath), ...dirs, "/usr/bin", "/bin", "/usr/sbin", "/sbin"])].join(":");
  const vars = { ...serverEnv, PATH: path, HOME: process.env.HOME ?? "" };
  writeFileSync(
    plist,
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>
    <string>/bin/bash</string><string>-c</string>
    <string>${xml(`cd "${install}" && exec "${process.execPath}" src/main.ts`)}</string>
  </array>
  <key>EnvironmentVariables</key><dict>
${Object.entries(vars)
  .map(([key, value]) => `    <key>${key}</key><string>${xml(value)}</string>`)
  .join("\n")}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ExitTimeOut</key><integer>180</integer>
  <key>StandardOutPath</key><string>${xml(serverLogFile)}</string>
  <key>StandardErrorPath</key><string>${xml(serverLogFile)}</string>
</dict></plist>
`,
  );
  sh(root, "launchctl", "bootstrap", domain, plist);
  console.log(`launchd job ${domain}/${label}`);
};
const stopService = async () => {
  stopping = true;
  if (launchd) {
    try {
      sh(root, "launchctl", "bootout", `${domain}/${label}`);
    } catch (error) {
      console.log(`bootout: ${error instanceof Error ? error.message.split("\n")[0] : error}`);
    }
    return;
  }
  child?.kill("SIGTERM");
  await sleep(2_000);
  child?.kill("SIGKILL");
};
const supervise = () => {
  if (stopping) return;
  const out = openSync(serverLogFile, "a");
  child = spawn(process.execPath, ["src/main.ts"], { cwd: install, env, stdio: ["ignore", out, out] });
  closeSync(out);
  // Like launchd: started again after a short throttle, whatever the reason it exited.
  child.once("exit", () => setTimeout(supervise, 1_000));
};
/** The server that is up: it wrote who it is and is reachable on its control endpoint. */
const running = () => {
  try {
    const info = JSON.parse(readFileSync(join(serverDir, "service.json"), "utf8")) as { pid: number; installDir: string; manager: string; target?: string };
    process.kill(info.pid, 0);
    return existsSync(join(serverDir, "local.json")) ? info : undefined;
  } catch {
    return undefined;
  }
};
const waitRunning = async () => {
  for (let i = 0; i < 240 && !running(); i += 1) await sleep(250);
  return running();
};

/** `node src/cli.ts update …` in the install, as the owner would run it over SSH. */
const update = (...args: string[]) =>
  new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = spawn(process.execPath, ["src/cli.ts", "update", ...args], { cwd: install, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (chunk: Buffer) => {
        out += chunk.toString("utf8");
        process.stdout.write(chunk);
      });
    }
    child.once("exit", (code) => resolve({ code, out }));
  });
const lastReport = () => {
  const dir = join(serverDir, "update", "runs");
  const reports = readdirSync(dir).map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")) as UpdateReport);
  return reports.sort((a, b) => a.startedAt - b.startedAt).at(-1) as UpdateReport;
};
const stepNames = () =>
  lastReport()
    .steps.map((step) => `${step.name}${step.ok ? "" : "!"}`)
    .join(" ");
const tables = (file = join(serverDir, "app.sqlite")) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => String(row.name))
      .sort();
  } finally {
    db.close();
  }
};
/** A commit on the remote's main, made in another clone (the "PR that was merged"). */
const release = (subject: string, change: () => void) => {
  git(author, "fetch", "-q", "origin");
  git(author, "reset", "-q", "--hard", "origin/main");
  change();
  git(author, "add", "-A");
  git(author, "commit", "-qm", subject);
  git(author, "push", "-q", "origin", "HEAD:main");
  return git(author, "rev-parse", "HEAD");
};
const patchMain = (after: string, code: string) => {
  const file = join(author, "src/main.ts");
  const source = readFileSync(file, "utf8");
  if (!source.includes(after)) throw new Error(`src/main.ts no longer has: ${after}`);
  writeFileSync(file, source.replace(after, `${after}\n${code}`));
};

try {
  startService();
  const first = await waitRunning();
  check("the server runs from the throwaway install", first !== undefined && first.installDir === realpathSync(install), `pid ${first?.pid}`);
  if (launchd) check("the server found its own launchd job", first?.manager === "launchd" && first.target === `${domain}/${label}`, first?.target);

  // 1. A → B
  const B = release("feat: release B", () => writeFileSync(join(author, "docs", "update-spike.md"), "release B\n"));
  const checked = await update("--check");
  check(
    "--check lists current, target and the commits between",
    checked.code === 0 && checked.out.includes(A) && checked.out.includes(B) && checked.out.includes("release B"),
  );
  check("--check changed nothing", git(install, "rev-parse", "HEAD") === A && running()?.pid === first?.pid);
  const toB = await update();
  let report = lastReport();
  check("A → B succeeded", toB.code === 0 && report.status === "succeeded" && report.from === A && report.to === B, stepNames());
  check(
    "the checkout fast-forwarded in place, still on its branch",
    git(install, "rev-parse", "HEAD") === B && git(install, "symbolic-ref", "--short", "HEAD") === "main",
  );
  const second = await waitRunning();
  const took = (name: string) => report.steps.filter((step) => step.name === name).reduce((ms, step) => ms + ((step.endedAt ?? 0) - step.startedAt), 0);
  check(
    "the server restarted through the service manager",
    second !== undefined && second.pid !== first?.pid,
    `pid ${second?.pid}, restart ${took("restart")} ms, healthy after ${took("health")} ms more`,
  );
  check(
    "the candidate worktree is gone",
    readdirSync(join(serverDir, "update", "candidates")).length === 0 && git(install, "worktree", "list").split("\n").length === 1,
  );
  check("a database backup was taken", Boolean(report.dbBackup && existsSync(report.dbBackup)));
  const again = await update();
  check("a second run finds nothing to do", again.code === 0 && lastReport().status === "up_to_date");

  // 2. B → C1: does not boot at all
  release("feat: release C1 (does not boot)", () =>
    patchMain("const home = gookoHome();", 'if (home.root) throw new Error("spike: release C1 does not boot");'),
  );
  const toC1 = await update();
  report = lastReport();
  check(
    "C1 was stopped by the boot smoke test",
    toC1.code === 1 && report.status === "failed" && /release C1 does not boot/.test(report.error ?? ""),
    stepNames(),
  );
  check("nothing was switched and the server never restarted", git(install, "rev-parse", "HEAD") === B && running()?.pid === second?.pid);

  // 3. B → C2: passes validation, then migrates the database and dies in the service
  const C2 = release("feat: release C2 (dies in the service)", () => {
    git(author, "revert", "--no-edit", "HEAD");
    patchMain(
      'const smoke = process.env.GOOKO_SMOKE === "1";',
      'if (!smoke) {\n  const { DatabaseSync } = await import("node:sqlite");\n  new DatabaseSync(join(serverDir, "app.sqlite")).exec("CREATE TABLE spike_migration (id INTEGER)");\n  throw new Error("spike: release C2 dies in the service");\n}',
    );
  });
  const toC2 = await update();
  report = lastReport();
  check("B → C2 was rolled back", toC2.code === 1 && report.status === "rolled_back" && report.to === C2, stepNames());
  check(
    "the database is left as C2 made it, with the backup from before the switch kept",
    tables().includes("spike_migration") &&
      report.dbBackup !== undefined &&
      existsSync(report.dbBackup) &&
      !tables(report.dbBackup).includes("spike_migration"),
  );
  check("the checkout is back at B on its branch", git(install, "rev-parse", "HEAD") === B && git(install, "symbolic-ref", "--short", "HEAD") === "main");
  const third = await waitRunning();
  check("the server runs B again", third !== undefined && third.pid !== second?.pid, `pid ${third?.pid}`);

  // 4. Refusals
  writeFileSync(join(install, "AGENTS.md"), "local change\n");
  const dirty = await update();
  check("local changes: refused with the reason", dirty.code === 1 && /local changes \(AGENTS\.md\)/.test(lastReport().error ?? ""));
  git(install, "checkout", "-q", "AGENTS.md");
  // A newer update while one is still validating: the older gives way (nothing changed), the newer runs.
  const [one, two] = await Promise.all([update("--ref", C2), sleep(1_500).then(() => update("--ref", C2))]);
  check(
    "a newer update takes the place of one still validating",
    one.code === 1 && /gave way to a newer one/.test(one.out) && two.code === 1 && /rolled back/.test(two.out),
    `first ${one.code}, second ${two.code}`,
  );
  check("after all of it the server runs B", git(install, "rev-parse", "HEAD") === B && (await waitRunning()) !== undefined);
  // The terminal goes away (an SSH session that drops): only the following stops, the run ends on its own.
  const follower = spawn(process.execPath, ["src/cli.ts", "update", "--ref", C2], { cwd: install, env, stdio: "ignore" });
  await sleep(3_000);
  const followed = lastReport();
  follower.kill("SIGHUP");
  const closedBy = Date.now() + 240_000;
  while (Date.now() < closedBy && lastReport().status === "running") await sleep(1_000);
  check(
    "the run outlives the terminal that started it",
    followed.status === "running" && lastReport().id === followed.id && lastReport().status === "rolled_back",
    `${lastReport().status} ${stepNames()}`,
  );
  check("and the server runs B again", git(install, "rev-parse", "HEAD") === B && (await waitRunning()) !== undefined);

  // 5. B → D asked for from the app: the server itself starts the updater, which has to outlive the server's restart
  // (under launchd: the job's process group is killed) and find git and pnpm on the service's PATH.
  const D = release("feat: release D", () => {
    git(author, "revert", "--no-edit", "HEAD");
    writeFileSync(join(author, "docs", "update-spike.md"), "release D\n");
  });
  const before = await waitRunning();
  const local = JSON.parse(readFileSync(join(serverDir, "local.json"), "utf8")) as { port: number; fp: string; secret: string };
  const app = new Connection(await pairLocal(local.port, local.fp, local.secret, "update spike"));
  const ask = (method: "server.update.check" | "server.update.start", params: { to?: string } = {}) =>
    new Promise<{ result?: { check?: { to: string }; started?: string }; error?: WireError }>((resolve) => {
      const key = randomUUID();
      const onMessage = (message: { t: string; key?: string }) => {
        if (message.t !== "response" || message.key !== key) return;
        app.off("message", onMessage);
        resolve(message as never);
      };
      app.on("message", onMessage);
      app.send({ t: "request", key, method, params });
    });
  await new Promise((resolve) => app.on("status", (status: string) => status === "connected" && resolve(undefined)));
  const seen = await ask("server.update.check");
  const started = await ask("server.update.start", { to: seen.result?.check?.to });
  check("the app was shown D and its confirmation started a run", seen.result?.check?.to === D && Boolean(started.result?.started), started.error?.message);
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline && !(lastReport().id === started.result?.started && lastReport().status !== "running")) await sleep(1_000);
  app.close();
  report = lastReport();
  const last = await waitRunning();
  check(
    "the updater started by the server outlived the restart and finished B → D",
    report.status === "succeeded" && report.requester.kind === "app" && report.to === D && git(install, "rev-parse", "HEAD") === D,
    `${report.status} ${report.error ?? ""} ${stepNames()}`,
  );
  check("the server runs D", last !== undefined && last.pid !== before?.pid, `pid ${last?.pid}`);

  // 6. D → E with the checkout moved by hand first (a `git pull`): it holds E, the server still runs D.
  const E = release("feat: release E", () => writeFileSync(join(author, "docs", "update-spike.md"), "release E\n"));
  git(install, "pull", "-q", "--ff-only");
  const pulledPid = running()?.pid;
  const pulledCheck = await update("--check");
  check(
    "--check goes on from the running D and shows the install at E",
    pulledCheck.code === 0 && pulledCheck.out.includes(`current ${D}`) && pulledCheck.out.includes(`install ${E}`),
  );
  const toE = await update();
  report = lastReport();
  check(
    "the update restarted onto the pulled E instead of finding nothing to do",
    toE.code === 0 && report.status === "succeeded" && report.from === D && report.to === E && report.installed === E,
    `${report.status} ${stepNames()}`,
  );
  const afterE = await waitRunning();
  check("the server runs E", afterE !== undefined && afterE.pid !== pulledPid && git(install, "rev-parse", "HEAD") === E, `pid ${afterE?.pid}`);
  check("then there is nothing to do", (await update()).code === 0 && lastReport().status === "up_to_date");
} finally {
  await stopService();
  if (failures > 0) console.log(`\n--- server output (last lines) ---\n${readFileSync(serverLogFile, "utf8").split("\n").slice(-40).join("\n")}`);
  if (keep || failures > 0) console.log(`\nkept ${root}`);
  else rmSync(root, { recursive: true, force: true });
}
console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
