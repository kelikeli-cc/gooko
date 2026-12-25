// The parts of the updater that touch the machine: reports and crash detection, the lock, the database backup and
// git in a real checkout, the server's hold, and how the service is discovered.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { releaseOfTag } from "../src/shared/version.ts";
import { Store } from "../src/store.ts";
import { SCHEMA_VERSION } from "../src/store-migrations.ts";
import { nextClockTime, parseUpdateArgs } from "../src/update/cli.ts";
import { createUpdateControl, detectService } from "../src/update/control.ts";
import { planUpdate } from "../src/update/git-source.ts";
import { ensureUpdateDirs, listReports, markInterrupted, pruneUpdateFiles, readReport, saveReport, updatePaths, updateRunning } from "../src/update/report.ts";
import { putBackupBack } from "../src/update/rollback-db.ts";
import { backupDatabase, gitPort, runner } from "../src/update/system.ts";
import type { UpdateReport } from "../src/update/types.ts";
import { git, repoWithUpstream, scratch } from "./helpers.ts";

const mac = process.platform === "darwin";
const paths = () => {
  const p = updatePaths(join(scratch("update"), "server"));
  ensureUpdateDirs(p);
  return p;
};
const report = (id: string, overrides: Partial<UpdateReport> = {}): UpdateReport => ({
  id,
  status: "running",
  startedAt: 1,
  pid: 1,
  force: false,
  requester: { kind: "cli" },
  commits: [],
  steps: [],
  ...overrides,
});

test("a run that crashed mid-update is found at the next start and marked interrupted", { skip: !mac }, () => {
  const p = paths();
  saveReport(p, report("r1", { status: "succeeded" }));
  saveReport(
    p,
    report("r2", { startedAt: 2, step: "switch", switched: true, from: "a".repeat(40), to: "b".repeat(40), steps: [{ name: "switch", startedAt: 5 }] }),
  );
  const found = markInterrupted(p, 99);
  assert.deepEqual(
    found.map((r) => r.id),
    ["r2"],
  );
  const saved = readReport(p, "r2");
  assert.equal(saved?.status, "interrupted");
  assert.equal(saved?.finishedAt, 99);
  assert.match(saved?.error ?? "", /stopped during switch, after the install moved from aaaaaaaaa towards bbbbbbbbb/);
  assert.deepEqual(saved?.steps[0], { name: "switch", startedAt: 5, endedAt: 99, ok: false, error: "interrupted" });
  assert.deepEqual(markInterrupted(p), []);
  assert.equal(readReport(p, "r1")?.status, "succeeded");
});

test("a running update is not mistaken for a crashed one: the lock is held by a live process", { skip: !mac }, async () => {
  const p = paths();
  saveReport(p, report("r1"));
  const lock = fileURLToPath(new URL("../src/lock.ts", import.meta.url));
  const code = `import(${JSON.stringify(lock)}).then((m) => { m.tryLock(${JSON.stringify(p.lock)}); console.log("held"); setTimeout(() => {}, 60000); });`;
  const holder = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((resolve) => holder.stdout.once("data", resolve));
  try {
    assert.equal(updateRunning(p), true);
    assert.deepEqual(markInterrupted(p), []);
    assert.equal(readReport(p, "r1")?.status, "running");
    // An earlier run killed while waiting (its terminal closed), found while a later run holds the lock: as when the
    // server comes up from that later run's restart, which then still checks it.
    const gone = spawn(process.execPath, ["-e", ""]);
    await new Promise((resolve) => gone.once("exit", resolve));
    saveReport(p, report("r0", { startedAt: 0, pid: gone.pid ?? 0, step: "wait_idle", waiting: ["Model (s1)"] }));
    assert.deepEqual(
      markInterrupted(p).map((r) => r.id),
      ["r0"],
    );
    assert.equal(readReport(p, "r0")?.status, "interrupted");
    assert.equal(readReport(p, "r0")?.waiting, undefined);
    assert.equal(readReport(p, "r1")?.status, "running");
  } finally {
    holder.kill("SIGKILL");
    await new Promise((resolve) => holder.once("exit", resolve));
  }
  // The updater died: the kernel dropped its lock.
  assert.equal(updateRunning(p), false);
  assert.equal(markInterrupted(p).length, 1);
});

test("prune keeps the newest reports and the last two database backups", () => {
  const p = paths();
  for (let i = 1; i <= 4; i += 1) {
    const backup = join(p.backups, `r${i}.sqlite`);
    writeFileSync(backup, "x");
    saveReport(p, report(`r${i}`, { status: "succeeded", startedAt: i, dbBackup: backup }));
  }
  pruneUpdateFiles(p, 3, 2);
  assert.deepEqual(
    listReports(p).map((r) => r.id),
    ["r4", "r3", "r2"],
  );
  assert.deepEqual(
    [1, 2, 3, 4].map((i) => existsSync(join(p.backups, `r${i}.sqlite`))),
    [false, false, true, true],
  );
});

test("database: a consistent backup of a live WAL database", () => {
  const p = paths();
  const database = join(p.dir, "..", "app.sqlite");
  const db = new DatabaseSync(database);
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT); INSERT INTO notes (text) VALUES ('before')");
  const backup = join(p.backups, "r1.sqlite");
  backupDatabase(database, backup);
  db.exec("INSERT INTO notes (text) VALUES ('after')");
  db.close();
  const copy = new DatabaseSync(backup, { readOnly: true });
  assert.deepEqual(
    copy
      .prepare("SELECT text FROM notes")
      .all()
      .map((row) => row.text),
    ["before"],
  );
  copy.close();
});

test("a rollback after a schema change: the previous server starts on the backup and the newer database is kept", () => {
  const p = paths();
  const file = join(p.dir, "..", "app.sqlite");
  const backup = join(p.backups, "r1.sqlite");
  const say = (text: string) => {
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE IF NOT EXISTS said (text TEXT)");
    db.prepare("INSERT INTO said (text) VALUES (?)").run(text);
    return db;
  };
  new Store(file).close();
  say("before").close();
  backupDatabase(file, backup);
  // The release that fails: it migrates, writes, and is killed with its write-ahead log in place.
  const failed = say("after");
  failed.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  for (const suffix of ["", "-wal", "-shm"]) cpSync(`${file}${suffix}`, `${file}.killed${suffix}`);
  failed.close();
  for (const suffix of ["", "-wal", "-shm"]) renameSync(`${file}.killed${suffix}`, `${file}${suffix}`);

  const run = (step: UpdateReport["step"]) => saveReport(p, report("r1", { pid: process.pid, step, dbBackup: backup }));
  // Only while a rollback runs: any other newer database is a person's to decide on.
  run("health");
  assert.equal(putBackupBack(p, file), undefined);
  assert.throws(() => new Store(file), /this server knows up to/);
  run("rollback_health");
  const kept = putBackupBack(p, file);
  const texts = (path: string) => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return db
        .prepare("SELECT text FROM said ORDER BY rowid")
        .all()
        .map((row) => row.text);
    } finally {
      db.close();
    }
  };
  assert.deepEqual(texts(kept!), ["before", "after"]);
  new Store(file).close();
  assert.deepEqual(texts(file), ["before"]);
  // The next start of the same server changes nothing.
  assert.equal(putBackupBack(p, file), undefined);
});

test("a plan tells the commits that change the server from those of the apps and of a release", async () => {
  const root = scratch("update-git-server");
  const repo = repoWithUpstream(root);
  const port = gitPort(repo, async (_command, args, options = {}) => git(options.cwd ?? repo, ...args));
  const other = join(root, "other");
  git(root, "clone", "-q", join(root, "upstream.git"), other);
  const push = async (files: Record<string, string>, subject: string) => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(other, name, ".."), { recursive: true });
      writeFileSync(join(other, name), text);
    }
    git(other, "add", ".");
    git(other, "commit", "-qm", subject);
    git(other, "push", "-q", "origin", "HEAD:main");
    const planned = await planUpdate({ git: port });
    assert.ok(planned.ok);
    const { commits, serverCommits, toVersion } = planned.plan;
    return [commits.length, serverCommits?.map((c) => c.subject), toVersion];
  };
  assert.deepEqual(await push({ "apps/desktop/a.ts": "1", "src/shared/file-icons.json": "{}" }, "fix(desktop): a"), [1, [], undefined]);
  assert.deepEqual(await push({ "package.json": '{"version":"0.2.0"}' }, "chore(release): 0.2.0"), [2, [], "0.2.0"]);
  assert.deepEqual(await push({ "src/a.ts": "1", "apps/desktop/a.ts": "2" }, "feat: a"), [3, ["feat: a"], "0.2.0"]);
  assert.deepEqual(await push({ "pnpm-lock.yaml": "1" }, "chore: a dependency"), [4, ["chore: a dependency", "feat: a"], "0.2.0"]);
});

test("git in a real checkout: plan, refusals, worktree, fast-forward and back", async () => {
  const root = scratch("update-git");
  const repo = repoWithUpstream(root);
  const a = git(repo, "rev-parse", "HEAD");
  const run = async (_command: string, args: readonly string[], options: { cwd?: string } = {}) => git(options.cwd ?? repo, ...args);
  const port = gitPort(repo, run);
  assert.deepEqual(await port.upstream("main"), { remote: "upstream", branch: "main" });
  assert.deepEqual(await planUpdate({ git: port }), { ok: true, plan: { from: a, to: a, branch: "main", source: "upstream/main", commits: [] } });

  // The remote moves ahead by two commits.
  const other = join(root, "other");
  git(root, "clone", "-q", join(root, "upstream.git"), other);
  for (const name of ["one", "two"]) {
    writeFileSync(join(other, `${name}.txt`), name);
    git(other, "add", ".");
    git(other, "commit", "-qm", `feat: ${name}`);
  }
  git(other, "push", "-q", "origin", "HEAD:main");
  const b = git(other, "rev-parse", "HEAD");
  const plan = await planUpdate({ git: port });
  assert.ok(plan.ok);
  assert.deepEqual([plan.plan.from, plan.plan.to], [a, b]);
  assert.deepEqual(
    plan.plan.commits.map((c) => c.subject),
    ["feat: two", "feat: one"],
  );
  assert.equal(git(repo, "rev-parse", "HEAD"), a, "a plan moves nothing");

  // --ref to a commit between the two.
  const middle = git(other, "rev-parse", "HEAD~1");
  const partial = await planUpdate({ git: port }, { ref: middle });
  assert.ok(partial.ok && partial.plan.to === middle && partial.plan.commits.length === 1);
  assert.deepEqual(await planUpdate({ git: port }, { ref: "nope" }), { ok: false, reason: "unknown commit: nope" });
  // --ref to a release's tag that is not here yet: that tag is fetched (and no other), then planned like a commit.
  git(other, "tag", "-a", "-m", "0.2.0", "v0.2.0", middle);
  git(other, "tag", "v0.2.1", b);
  git(other, "push", "-q", "origin", "v0.2.0", "v0.2.1");
  const tagged = await planUpdate({ git: port }, { ref: "v0.2.0" });
  assert.ok(tagged.ok && tagged.plan.to === middle && tagged.plan.source === "v0.2.0");
  assert.equal(git(repo, "tag", "--list"), "v0.2.0");
  // Named in full: the same tag.
  const full = await planUpdate({ git: port }, { ref: "refs/tags/v0.2.1" });
  assert.ok(full.ok && full.plan.to === b);
  git(repo, "tag", "-d", "v0.2.1");
  // One name, never a pattern that would fetch others.
  await assert.rejects(port.fetchTag("upstream", "v*"), /not a tag name/);
  await assert.rejects(port.fetchTag("upstream", "a/../b"), /not a tag name/);
  assert.equal(git(repo, "tag", "--list"), "v0.2.0");

  // Refusals.
  writeFileSync(join(repo, "README.md"), "# changed\n");
  const dirty = await planUpdate({ git: port });
  assert.ok(!dirty.ok && /local changes \(README\.md\)/.test(dirty.reason));
  git(repo, "checkout", "-q", "README.md");
  writeFileSync(join(repo, "untracked.txt"), "left alone");
  assert.ok((await planUpdate({ git: port })).ok, "untracked files do not block");
  git(repo, "checkout", "-q", "--detach");
  const detached = await planUpdate({ git: port });
  assert.ok(!detached.ok && /not on a branch/.test(detached.reason));
  git(repo, "checkout", "-q", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "local only");
  const diverged = await planUpdate({ git: port });
  assert.ok(!diverged.ok && /cannot fast-forward/.test(diverged.reason));
  git(repo, "reset", "-q", "--hard", a);

  // The candidate worktree, then the switch and the way back.
  const candidate = join(root, "home", "candidates", b);
  mkdirSync(join(root, "home", "candidates"), { recursive: true });
  await port.addWorktree(candidate, b);
  assert.equal(readFileSync(join(candidate, "two.txt"), "utf8"), "two");
  assert.equal(git(repo, "rev-parse", "HEAD"), a);
  await port.removeWorktree(candidate);
  assert.equal(existsSync(candidate), false);
  assert.equal(git(repo, "worktree", "list").split("\n").length, 1);
  await port.fastForward(b);
  assert.deepEqual([await port.head(), await port.branch()], [b, "main"]);
  await port.resetTo(a);
  assert.deepEqual([await port.head(), await port.branch()], [a, "main"]);
  assert.equal(existsSync(join(repo, "two.txt")), false);
  assert.ok(existsSync(join(repo, "untracked.txt")));

  // Pulled by hand while the server still runs a: the plan goes on from a, and the switch has nothing to move.
  git(repo, "merge", "-q", "--ff-only", b);
  const pulled = await planUpdate({ git: port }, {}, a);
  assert.ok(pulled.ok);
  assert.deepEqual([pulled.plan.from, pulled.plan.to, pulled.plan.installed, pulled.plan.commits.length], [a, b, b, 2]);
  assert.deepEqual(await planUpdate({ git: port }, {}, b), { ok: true, plan: { from: b, to: b, branch: "main", source: "upstream/main", commits: [] } });
  await port.fastForward(b);
  assert.equal(await port.head(), b);
  await port.resetTo(a);
  assert.equal(await port.head(), a);
  // A server running a commit the target lacks: refused, nothing moved.
  git(repo, "commit", "-q", "--allow-empty", "-m", "elsewhere");
  const elsewhere = git(repo, "rev-parse", "HEAD");
  git(repo, "reset", "-q", "--hard", a);
  const lacking = await planUpdate({ git: port }, {}, elsewhere);
  assert.ok(!lacking.ok && /the server runs \w{9}, which upstream\/main \(\w{9}\) does not contain/.test(lacking.reason));
  assert.equal(await port.head(), a);

  // On a release's fix (v0.1.1, made on a release/ branch from a), main's next release (v0.2.0, at middle) lacks it:
  // planned as a jump, and the switch moves the branch there.
  git(repo, "commit", "-q", "--allow-empty", "-m", "fix: of 0.1");
  const fix = git(repo, "rev-parse", "HEAD");
  git(repo, "tag", "v0.1.1", fix);
  assert.deepEqual(await port.tagsAt(fix), ["v0.1.1"]);
  const jump = await planUpdate({ git: port }, { ref: "v0.2.0" });
  assert.ok(jump.ok && jump.plan.jump && jump.plan.to === middle && jump.plan.from === fix);
  // Back to the release before, or along main without naming a release: refused.
  git(repo, "tag", "v0.1.0", a);
  const older = await planUpdate({ git: port }, { ref: "v0.1.0" });
  assert.ok(!older.ok && /cannot fast-forward/.test(older.reason));
  assert.ok(!(await planUpdate({ git: port })).ok);
  await port.resetTo(middle);
  assert.deepEqual([await port.head(), await port.branch()], [middle, "main"]);
});

test("the server's hold: only when idle or forced, passed on to the next run, dropped when the updater is gone", { skip: !mac }, async () => {
  const p = paths();
  let inFlight = ["Fix the build (s1)"];
  const holds: boolean[] = [];
  const control = createUpdateControl({
    paths: p,
    release: { mode: "source", id: "abc", version: "0.1.0", commit: "abc" },
    inFlight: () => inFlight,
    setHold: (on) => void holds.push(on),
    watchMs: 20,
  });
  assert.deepEqual(control.handle("hold", { runId: "r1" }), { held: false, waiting: ["Fix the build (s1)"] });
  assert.deepEqual(holds, []);
  inFlight = [];
  assert.deepEqual(control.handle("hold", { runId: "r1" }), { held: true, waiting: [] });
  // A second run can only exist once the first is gone (the update lock): it takes the hold over.
  inFlight = ["a turn the dead run was forced over"];
  assert.deepEqual(control.handle("hold", { runId: "r2" }), { held: false, waiting: ["a turn the dead run was forced over"] });
  assert.equal(control.status().heldBy, "r1");
  inFlight = [];
  assert.deepEqual(control.handle("hold", { runId: "r2" }), { held: true, waiting: [] });
  assert.equal(control.status().heldBy, "r2");
  assert.deepEqual(holds, [true]);
  assert.equal(control.status().commit, "abc");
  // No updater holds the lock: the server takes work again by itself.
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(control.status().heldBy, undefined);
  assert.deepEqual(holds, [true, false]);
  inFlight = ["a turn"];
  assert.deepEqual(control.handle("hold", { runId: "r3", force: true }), { held: true, waiting: ["a turn"] });
  control.handle("release", { runId: "other" });
  assert.equal(control.status().heldBy, "r3");
  control.handle("release", { runId: "r3" });
  assert.equal(control.status().heldBy, undefined);
  assert.throws(() => control.handle("restart", {}), /unknown update operation/);
  control.dispose();
});

test("the service is read from the running job, not hardcoded", { skip: !mac }, () => {
  const uid = process.getuid?.() ?? 0;
  const print = (pid: number) => (args: string[]) => {
    if (args[1] !== `gui/${uid}/com.example.gooko`) throw new Error("no such service");
    return `gui/${uid}/com.example.gooko = {\n\tstate = running\n\tpid = ${pid}\n}`;
  };
  const launchd = detectService({ XPC_SERVICE_NAME: "com.example.gooko" }, print(process.pid));
  assert.deepEqual([launchd.manager, launchd.manager === "launchd" && launchd.target], ["launchd", `gui/${uid}/com.example.gooko`]);
  // A label inherited from some other job (a terminal started by launchd) is not this server's service.
  assert.equal(detectService({ XPC_SERVICE_NAME: "com.example.gooko" }, print(1)).manager, "none");
  assert.equal(detectService({ XPC_SERVICE_NAME: "0" }, print(process.pid)).manager, "none");
  assert.equal(detectService({}, print(process.pid)).manager, "none");
  assert.equal(detectService({ GOOKO_SERVICE_RESTART: "signal" }, print(1)).manager, "signal");
});

test("a tool missing from the service's PATH is named, with the PATH that was searched", async () => {
  const run = runner(undefined, { PATH: "/nonexistent/bin" });
  await assert.rejects(run("pnpm", ["--version"]), /pnpm was not found on PATH \(\/nonexistent\/bin\); the service's PATH must include it/);
});

test("update arguments", () => {
  assert.deepEqual(parseUpdateArgs([]), { check: false, force: false });
  assert.deepEqual(parseUpdateArgs(["--check", "--ref", "abc123"]), { check: true, force: false, ref: "abc123" });
  assert.deepEqual(parseUpdateArgs(["--force", "--requester", "agent:main", "--id", "20261130T141259-3f9a"]), {
    check: false,
    force: true,
    requester: { kind: "agent", conversation: "main" },
    id: "20261130T141259-3f9a",
  });
  assert.equal(typeof parseUpdateArgs(["--ref"]), "string");
  assert.equal(typeof parseUpdateArgs(["--ref", "-x; rm"]), "string");
  assert.equal(typeof parseUpdateArgs(["--now"]), "string");
  assert.deepEqual(parseUpdateArgs(["--by", "03:00"]), { check: false, force: false, by: "03:00" });
  assert.equal(typeof parseUpdateArgs(["--by", "25:00"]), "string");
  assert.equal(typeof parseUpdateArgs(["--by", "3am"]), "string");
});

test("--by is the next time the host's clock shows it: today while ahead, else tomorrow", () => {
  const evening = new Date(2026, 11, 2, 22, 15);
  assert.equal(nextClockTime("03:00", evening), new Date(2026, 11, 3, 3, 0).getTime());
  assert.equal(nextClockTime("23:30", evening), new Date(2026, 11, 2, 23, 30).getTime());
  assert.equal(nextClockTime("22:15", evening), new Date(2026, 11, 3, 22, 15).getTime());
  assert.equal(nextClockTime("7:05", new Date(2026, 11, 31, 8, 0)), new Date(2027, 0, 1, 7, 5).getTime());
  assert.equal(nextClockTime("24:00", evening), undefined);
});

test("a release's tag names its release; the releases before the workflow are tagged with their build", () => {
  assert.deepEqual(releaseOfTag("v0.2.0"), { version: "0.2.0", build: 0 });
  assert.deepEqual(releaseOfTag("refs/tags/v0.3.0-beta.1"), { version: "0.3.0-beta.1", build: 0 });
  assert.deepEqual(releaseOfTag("v0.1.1-203"), { version: "0.1.1", build: 203 });
  for (const tag of ["0.2.0", "v0.2", "v0.2.0-rc.1", "v01.2.0", "main", "v0.2.0-beta"]) assert.equal(releaseOfTag(tag), undefined, tag);
});
