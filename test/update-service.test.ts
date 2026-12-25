// The server's side of an update asked for from the app or by an agent: nothing starts without the owner's
// confirmation of the commit he was shown.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseUpdateArgs } from "../src/update/cli.ts";
import type { UpdaterRunner } from "../src/update/control.ts";
import { ensureUpdateDirs, readReport, saveReport, updatePaths } from "../src/update/report.ts";
import { createUpdateService } from "../src/update/service.ts";
import type { PlanResult, UpdateReport } from "../src/update/types.ts";
import { scratch, testHome } from "./helpers.ts";

const A = "a".repeat(40);
const B = "b".repeat(40);

function setup(overrides: { plan?: PlanResult; unavailable?: string; app?: boolean } = {}) {
  const home = testHome(scratch("update-service"));
  const paths = updatePaths(`${home.root}/server`);
  ensureUpdateDirs(paths);
  const launched: string[][] = [];
  const runners: (UpdaterRunner | undefined)[] = [];
  const notes: { conversation: string; text: string }[] = [];
  const world: { now: number; plan: PlanResult; planned?: string } = {
    now: 1_800_000_000_000,
    plan:
      overrides.plan ??
      ({ ok: true, plan: { from: A, to: B, branch: "main", source: "origin/main", commits: [{ sha: B, subject: "feat: b" }] } } as PlanResult),
  };
  const service = createUpdateService({
    home,
    paths,
    release: overrides.app ? { mode: "app", id: "0.1.0+117", version: "0.1.0", build: 117 } : { mode: "source", id: A, version: "0.1.0", commit: A },
    note: (conversation, _subject, text) => void notes.push({ conversation, text }),
    plan: async (running) => {
      world.planned = running;
      return world.plan;
    },
    launch: (args, runner) => {
      launched.push([...args]);
      runners.push(runner);
    },
    serviceUnavailable: () => overrides.unavailable,
    now: () => world.now,
  });
  return { service, paths, launched, runners, notes, world, home };
}

const report = (id: string, patch: Partial<UpdateReport>): UpdateReport => ({
  id,
  status: "succeeded",
  startedAt: 1,
  finishedAt: 2,
  pid: 1,
  force: false,
  requester: { kind: "agent", conversation: "assistant_a" },
  from: A,
  to: B,
  commits: [],
  steps: [],
  ...patch,
});

test("an agent's request starts nothing; the owner's confirmation starts that commit for that conversation", async () => {
  const { service, launched } = setup();
  const asked = await service.request("assistant_a");
  assert.ok("request" in asked);
  assert.equal(asked.to, B);
  assert.equal(asked.behind, 1);
  assert.deepEqual(launched, []);
  assert.deepEqual(service.pending(asked.request)?.to, B);

  const { run } = service.start({ request: asked.request });
  assert.deepEqual(launched, [["--id", run, "--ref", B, "--requester", "agent:assistant_a"]]);
  // The arguments the updater parses back, with a conversation id that contains a colon.
  const parsed = parseUpdateArgs(launched[0] ?? []);
  assert.ok(typeof parsed !== "string");
  assert.deepEqual(parsed.requester, { kind: "agent", conversation: "assistant_a" });
  // One confirmation, one run.
  assert.throws(() => service.start({ request: asked.request }), /expired/);
  service.dispose();
});

test("a request expires, and a new one replaces the conversation's earlier one", async () => {
  const { service, world } = setup();
  const first = await service.request("main");
  const second = await service.request("main");
  assert.ok("request" in first && "request" in second);
  assert.equal(service.pending(first.request), undefined);
  world.now += 61 * 60_000;
  assert.equal(service.pending(second.request), undefined);
  assert.throws(() => service.start({ request: second.request }), /expired/);
  service.dispose();
});

test("the app starts only the target it was shown", async () => {
  const { service, launched, world } = setup();
  assert.throws(() => service.start({ to: B }), /check for updates again/);
  const state = await service.check();
  assert.equal(state.commit, A);
  assert.equal(state.check?.behind, 1);
  assert.throws(() => service.start({ to: A }), /check for updates again/);
  world.plan = { ok: true, plan: { from: A, to: "c".repeat(40), branch: "main", source: "origin/main", commits: [] } };
  await service.check();
  assert.throws(() => service.start({ to: B }), /check for updates again/);
  const { run } = service.start({ to: "c".repeat(40), force: true });
  assert.deepEqual(launched, [["--id", run, "--ref", "c".repeat(40), "--requester", "app", "--force"]]);
  service.dispose();
});

test("the app's copy updates from the app this Mac runs, from that app's own Node, to the release shown", async () => {
  const helper = "/Applications/Gooko.app/Contents/Helpers/Gooko Server.app";
  const { service, launched, runners, world, home } = setup({ app: true });
  writeFileSync(`${home.root}/server/app.json`, JSON.stringify({ helper }));
  world.plan = { ok: true, plan: { from: "0.1.0+117", to: "0.1.0+118", source: "/Applications/Gooko.app", commits: [] } };
  const state = await service.check();
  assert.equal(state.mode, "app");
  const { run } = service.start({ to: "0.1.0+118" });
  assert.deepEqual(launched, [["--id", run, "--app", helper, "--ref", "0.1.0+118", "--requester", "app"]]);
  assert.deepEqual(runners, [{ node: `${helper}/Contents/Resources/node`, dir: `${helper}/Contents/Resources/server` }]);
  const parsed = parseUpdateArgs(launched[0] ?? []);
  assert.ok(typeof parsed !== "string");
  assert.equal(parsed.app, helper);
  assert.equal(parsed.ref, "0.1.0+118");
  assert.equal(typeof parseUpdateArgs(["--app", "relative/Gooko Server.app"]), "string");
  service.dispose();
});

test("a run still waiting for idle gives way to a newer start; one holding or switching the server is waited for", {
  skip: process.platform !== "darwin",
}, async () => {
  const { service, paths, launched } = setup();
  await service.check();
  const lock = fileURLToPath(new URL("../src/lock.ts", import.meta.url));
  const code = `import(${JSON.stringify(lock)}).then((m) => { m.tryLock(${JSON.stringify(paths.lock)}); console.log("held"); setTimeout(() => {}, 60000); });`;
  const holder = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((resolve) => holder.stdout.once("data", resolve));
  try {
    saveReport(paths, report("waiting", { status: "running", finishedAt: undefined, pid: holder.pid ?? 0, step: "wait_idle", deadline: 1_800_000_900_000 }));
    assert.equal(service.state().run?.deadline, 1_800_000_900_000);
    const { run } = service.start({ to: B, by: "03:00" });
    assert.deepEqual(launched.at(-1), ["--id", run, "--ref", B, "--requester", "app", "--by", "03:00"]);
    assert.throws(() => service.start({ to: B, by: "3am" }), /24-hour time/);
    saveReport(paths, report("waiting", { status: "running", finishedAt: undefined, pid: holder.pid ?? 0, step: "switch" }));
    assert.throws(() => service.start({ to: B }), /restarting Gooko right now/);
    await assert.rejects(service.request("main"), /restarting Gooko right now/);
  } finally {
    holder.kill("SIGKILL");
    await new Promise((resolve) => holder.once("exit", resolve));
  }
  // Its updater gone, the report is not left saying it runs.
  assert.equal(service.state().run?.status, "interrupted");
  service.dispose();
});

test("up to date, refused checkouts and a server without a service manager are said, not started", async () => {
  const upToDate = setup({ plan: { ok: true, plan: { from: A, to: A, branch: "main", source: "origin/main", commits: [] } } });
  assert.deepEqual(await upToDate.service.request("main"), { upToDate: true, commit: A });
  upToDate.service.dispose();

  const dirty = setup({ plan: { ok: false, reason: "the install's checkout has local changes (a.ts)" } });
  await assert.rejects(dirty.service.request("main"), /local changes \(a\.ts\)/);
  assert.match((await dirty.service.check()).unavailable ?? "", /local changes/);
  dirty.service.dispose();

  const manual = setup({ unavailable: "the server does not run under a service manager" });
  await assert.rejects(manual.service.request("main"), /service manager/);
  await manual.service.check();
  assert.throws(() => manual.service.start({ to: B }), /service manager/);
  assert.deepEqual(manual.launched, []);
  manual.service.dispose();
});

test("commits that change nothing the server runs are no update: neither the owner nor an agent is offered a restart", async () => {
  const commits = [{ sha: B, subject: "fix(desktop): b" }];
  const { service, launched } = setup({
    plan: { ok: true, plan: { from: A, to: B, branch: "main", source: "origin/main", commits, serverCommits: [], toVersion: "0.1.1" } },
  });
  const { check, version } = await service.check();
  assert.deepEqual([version, check?.behind, check?.to, check?.toVersion], ["0.1.0", 0, B, "0.1.1"]);
  assert.deepEqual(await service.request("assistant_a"), { upToDate: true, commit: A });
  assert.throws(() => service.start({ to: B }), /check for updates again/);
  assert.deepEqual(launched, []);
  service.dispose();
});

test("the outcome goes once to the conversation that asked", () => {
  const { service, paths, notes } = setup();
  saveReport(paths, report("20270115T080000-aaaa", { status: "rolled_back", error: "the server did not come up" }));
  saveReport(paths, report("20270115T090000-bbbb", { requester: { kind: "app" } }));
  saveReport(paths, report("20270115T100000-cccc", { status: "running", finishedAt: undefined }));
  service.deliverNotices();
  service.deliverNotices();
  assert.equal(notes.length, 1);
  assert.equal(notes[0]?.conversation, "assistant_a");
  assert.match(notes[0]?.text ?? "", /rolled back to aaaaaaaaa: the server did not come up/);
  assert.equal(readReport(paths, "20270115T080000-aaaa")?.noticed, true);
  assert.equal(readReport(paths, "20270115T100000-cccc")?.noticed, undefined);
  assert.equal(service.state().run?.id, "20270115T100000-cccc");
  service.dispose();
});

test("a check goes on from the release this server runs, not the install's", async () => {
  const { service, world } = setup();
  await service.check();
  assert.equal(world.planned, A);
  service.dispose();
  const app = setup({ app: true });
  await app.service.check();
  assert.equal(app.world.planned, "0.1.0+117");
  app.service.dispose();
});

test("a checkout elsewhere than the running release is not up to date, even when the server runs the target", async () => {
  const { service, world } = setup({ plan: { ok: true, plan: { from: B, to: B, installed: A, branch: "main", source: "origin/main", commits: [] } } });
  const state = await service.check();
  assert.equal(state.check?.behind, 1);
  const asked = await service.request("assistant_a");
  assert.ok("request" in asked);
  assert.equal(world.planned, A);
  // Settings' button starts it too.
  assert.match(service.start({ to: B }).run, /^\d{8}T\d{6}-/);
  service.dispose();
});

test("why a run elsewhere than the install cannot update, in Chinese", async () => {
  const app = setup({
    plan: { ok: false, reason: "the server runs 0.1.0+117, not the copy in place (0.1.0+119); restart the server (it starts 0.1.0+119), then update" },
  });
  assert.equal(
    (await app.service.check("zh-CN")).unavailable,
    "当前运行的服务（0.1.0+117）不是已安装的版本（0.1.0+119），请先重启服务（将启动 0.1.0+119）再更新",
  );
  app.service.dispose();
  const git = setup({ plan: { ok: false, reason: "the server runs ccccccccc, which origin/main (bbbbbbbbb) does not contain; the checkout is at aaaaaaaaa" } });
  assert.equal((await git.service.check("zh-CN")).unavailable, "当前运行的提交 ccccccccc 不在 origin/main（bbbbbbbbb）中，代码目录位于 aaaaaaaaa");
  git.service.dispose();
});
