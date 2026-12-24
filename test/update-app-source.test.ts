// The app's copy of the server as a release source (src/update/app-source.ts): plan by build, verify, copy beside,
// smoke from the copy, switch by renames and back. Real files; codesign, ditto and the boot are faked.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { appSource } from "../src/update/app-source.ts";
import { runUpdate } from "../src/update/engine.ts";
import type { LiveStatus, UpdatePorts } from "../src/update/types.ts";
import { scratch } from "./helpers.ts";

function helper(path: string, build: number, version = "0.1.0"): string {
  mkdirSync(join(path, "Contents", "Resources", "server"), { recursive: true });
  writeFileSync(join(path, "Contents", "Resources", "server", "release.json"), JSON.stringify({ version, build }));
  writeFileSync(join(path, "Contents", "Resources", "node"), "");
  return path;
}
const buildOf = (path: string) => (JSON.parse(readFileSync(join(path, "Contents", "Resources", "server", "release.json"), "utf8")) as { build: number }).build;

function setup(name: string, options: { installed?: number; app?: number; signer?: string; smoke?: () => Promise<void> } = {}) {
  const root = scratch(name);
  const installed = helper(join(root, "server", "Gooko Server.app"), options.installed ?? 117);
  const app = helper(join(root, "Gooko.app", "Contents", "Helpers", "Gooko Server.app"), options.app ?? 118);
  const calls: string[] = [];
  const smoked: string[] = [];
  const source = appSource({
    installed,
    from: app,
    run: async (command, args) => {
      calls.push([command.split("/").pop(), ...args].join(" "));
      if (command.endsWith("ditto")) cpSync(args[0]!, args[1]!, { recursive: true });
      if (args.includes("--display")) return options.signer === "" ? "Executable=…" : `Executable=…\ndesignated => ${options.signer ?? 'cdhash H"00"'}`;
      return "";
    },
    smoke: async (node, dir, release) => {
      smoked.push(`${node}|${dir}|${release}`);
      await options.smoke?.();
    },
  });
  return { root, installed, app, source, calls, smoked };
}

test("the app's copy updates by build: newer is the target, the same is up to date, older is refused", async () => {
  const { source, root } = setup("app-source-plan");
  assert.deepEqual(await source.plan({}), { ok: true, plan: { from: "0.1.0+117", to: "0.1.0+118", source: join(root, "Gooko.app"), commits: [] } });
  const same = setup("app-source-same", { app: 117 });
  assert.deepEqual(await same.source.plan({}), {
    ok: true,
    plan: { from: "0.1.0+117", to: "0.1.0+117", source: join(same.root, "Gooko.app"), commits: [] },
  });
  // Pinned to what the owner confirmed: the app was replaced since.
  assert.deepEqual(await source.plan({ ref: "0.1.0+119" }), { ok: false, reason: "the app now carries 0.1.0+118, not 0.1.0+119; check for updates again" });
  const older = setup("app-source-older", { app: 116 });
  assert.deepEqual(await older.source.plan({}), { ok: false, reason: "the app's server (0.1.0+116) is older than the running one (0.1.0+117)" });
});

test("the version goes before the build: a hotfix of the version before is refused; an old beta gets its release", async () => {
  const at = (name: string, installed: [string, number], app: [string, number]) => {
    const { root, source } = setup(name);
    helper(join(root, "server", "Gooko Server.app"), installed[1], installed[0]);
    helper(join(root, "Gooko.app", "Contents", "Helpers", "Gooko Server.app"), app[1], app[0]);
    return { root, source };
  };
  const hotfix = at("app-source-hotfix", ["0.2.0", 204], ["0.1.2", 208]);
  assert.deepEqual(await hotfix.source.plan({}), {
    ok: false,
    reason: "the app's server (0.1.2+208) is older than the running one (0.2.0+204)",
  });
  // Running another copy than the one in place: compared with the one that runs the same way.
  assert.deepEqual(await hotfix.source.plan({}, "0.2.1+206"), {
    ok: false,
    reason: "the app's server (0.1.2+208) is older than the running one (0.2.1+206)",
  });
  const release = at("app-source-release", ["0.3.0-beta.1", 207], ["0.3.0", 208]);
  assert.deepEqual(await release.source.plan({}), {
    ok: true,
    plan: { from: "0.3.0-beta.1+207", to: "0.3.0+208", source: join(release.root, "Gooko.app"), commits: [] },
  });
  const unreadable = at("app-source-unreadable", ["0.1.1", 203], ["next", 204]);
  assert.deepEqual(await unreadable.source.plan({}), {
    ok: false,
    reason: "the app's server (next+204) cannot be compared with the running one (0.1.1+203)",
  });
});

test("prepared beside the running copy, switched by renames and put back", async () => {
  const { source, installed, calls, smoked } = setup("app-source-switch", { signer: 'identifier "dev.example.server" and certificate leaf = H"ab"' });
  const plan = { from: "0.1.0+117", to: "0.1.0+118", source: "x", commits: [] };
  const details: (string | undefined)[] = [];
  for (const step of source.prepare(plan)) details.push(await step.run());
  assert.equal(details[0], "intact, signed like the running copy");
  assert.ok(calls.some((call) => call.includes('--test-requirement =identifier "dev.example.server" and certificate leaf = H"ab"')));
  assert.equal(buildOf(`${installed}.next`), 118);
  assert.deepEqual(smoked, [`${installed}.next/Contents/Resources/node|${installed}.next/Contents/Resources/server|0.1.0+118`]);
  await source.unchanged(plan);
  await source.switchTo(plan);
  assert.equal(buildOf(installed), 118);
  assert.equal(buildOf(`${installed}.previous`), 117);
  assert.ok(!existsSync(`${installed}.next`));
  await source.switchBack(plan);
  assert.equal(buildOf(installed), 117);
  assert.ok(!existsSync(`${installed}.previous`) && !existsSync(`${installed}.failed`));
});

test("a copy that cannot be checked against the running one, or fails its boot, is not installed or kept", async () => {
  const plan = { from: "0.1.0+117", to: "0.1.0+118", source: "x", commits: [] };
  const unsigned = setup("app-source-no-requirement", { signer: "" });
  await assert.rejects(unsigned.source.prepare(plan)[0]!.run(), /no designated requirement/);
  const broken = setup("app-source-smoke-fails", {
    smoke: async () => {
      throw new Error("exited");
    },
  });
  const [, copy, smoke] = broken.source.prepare(plan);
  await copy!.run();
  assert.ok(existsSync(`${broken.installed}.next`));
  await assert.rejects(smoke!.run(), /exited/);
  assert.ok(!existsSync(`${broken.installed}.next`));
  // Prepared, then replaced by another release while it waited for idle.
  const { source, installed } = setup("app-source-next-changed");
  await source.prepare(plan)[1]!.run();
  writeFileSync(join(`${installed}.next`, "Contents", "Resources", "server", "release.json"), JSON.stringify({ version: "0.1.0", build: 119 }));
  await assert.rejects(source.unchanged(plan), /is now 0\.1\.0\+119/);
});

test("going back after a switch that failed and put the running copy back changes nothing", async () => {
  const { source, installed } = setup("app-source-switch-failed");
  const plan = { from: "0.1.0+117", to: "0.1.0+118", source: "x", commits: [] };
  // Nothing prepared: the second rename fails and the running copy is put back.
  await assert.rejects(source.switchTo(plan));
  assert.equal(buildOf(installed), 117);
  await source.switchBack(plan);
  assert.equal(buildOf(installed), 117);
});

test("an update of the app's copy that does not come up as the new release rolls back to the old copy", async () => {
  const { source, installed } = setup("app-source-run");
  let server: { pid: number; release: string } | undefined = { pid: 1, release: "0.1.0+117" };
  let now = 0;
  const ports: UpdatePorts = {
    clock: {
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
    },
    source,
    db: { backup: async () => "/backup.sqlite", putAside: async () => undefined, prune: async () => undefined },
    live: {
      status: async (): Promise<LiveStatus | undefined> => server && { pid: server.pid, release: server.release, startedAt: 0, waiting: [] },
      hold: async () => ({ held: true, waiting: [] }),
      release: async () => undefined,
    },
    service: {
      unavailable: async () => undefined,
      // The new copy starts but crashes; the old one comes back.
      restart: async () => {
        server = buildOf(installed) === 118 ? undefined : { pid: 3, release: "0.1.0+117" };
      },
    },
    reports: { save: () => undefined },
    lock: () => () => undefined,
    log: () => undefined,
  };
  const report = await runUpdate(ports, { id: "r1", pollMs: 1_000, healthTimeoutMs: 5_000 });
  assert.equal(report.status, "rolled_back");
  assert.match(report.error ?? "", /did not come up as release 0\.1\.0\+118/);
  assert.deepEqual(
    report.steps.map((s) => s.name),
    ["preflight", "verify", "copy", "smoke", "wait_idle", "backup", "switch", "restart", "health", "rollback", "rollback_health"],
  );
  assert.equal(buildOf(installed), 117);
});

test("a copy switched but not restarted is boot-tested where it is and restarted onto; going back restores the one that ran", async () => {
  // An update stopped after its renames: 118 in place, 117 (still running) kept as the previous copy.
  const { source, installed, root, calls, smoked } = setup("app-source-in-place", { installed: 118, app: 118 });
  helper(`${installed}.previous`, 117);
  const plan = { from: "0.1.0+117", to: "0.1.0+118", installed: "0.1.0+118", source: join(root, "Gooko.app"), commits: [] };
  assert.deepEqual(await source.plan({}, "0.1.0+117"), { ok: true, plan });
  assert.deepEqual(await source.plan({}, "0.1.0+118"), {
    ok: true,
    plan: { from: "0.1.0+118", to: "0.1.0+118", source: join(root, "Gooko.app"), commits: [] },
  });
  const run = (crashes: boolean) => {
    let server: { pid: number; release: string } | undefined = { pid: 1, release: "0.1.0+117" };
    let now = 0;
    const ports: UpdatePorts = {
      clock: {
        now: () => now,
        sleep: async (ms) => {
          now += ms;
        },
      },
      source,
      db: { backup: async () => "/backup.sqlite", putAside: async () => undefined, prune: async () => undefined },
      live: {
        status: async (): Promise<LiveStatus | undefined> => server && { pid: server.pid, release: server.release, startedAt: 0, waiting: [] },
        hold: async () => ({ held: true, waiting: [] }),
        release: async () => undefined,
      },
      service: {
        unavailable: async () => undefined,
        restart: async () => {
          const build = buildOf(installed);
          server = crashes && build === 118 ? undefined : { pid: now + 2, release: `0.1.0+${build}` };
        },
      },
      reports: { save: () => undefined },
      lock: () => () => undefined,
      log: () => undefined,
    };
    return runUpdate(ports, { id: "r1", pollMs: 1_000, healthTimeoutMs: 5_000 });
  };
  const report = await run(false);
  assert.equal(report.status, "succeeded");
  assert.deepEqual(
    report.steps.map((s) => s.name),
    ["preflight", "smoke", "wait_idle", "backup", "switch", "restart", "health"],
  );
  assert.deepEqual(smoked, [`${installed}/Contents/Resources/node|${installed}/Contents/Resources/server|0.1.0+118`]);
  assert.deepEqual(calls, [], "nothing copied or verified again");
  assert.equal(buildOf(installed), 118);
  assert.equal(buildOf(`${installed}.previous`), 117);
  // 118 does not come up: the copy that ran goes back in place.
  const failed = await run(true);
  assert.equal(failed.status, "rolled_back");
  assert.equal(buildOf(installed), 117);
});

test("another copy runs than the one in place, and switching could lose it: refused, nothing touched", async () => {
  // In place and the target, but the copy that runs is not kept beside it: no way back after the restart.
  const gone = setup("app-source-in-place-no-previous", { installed: 118, app: 118 });
  assert.deepEqual(await gone.source.plan({}, "0.1.0+117"), {
    ok: false,
    reason: "the server runs 0.1.0+117, not the copy in place (0.1.0+118); restart the server (it starts 0.1.0+118), then update",
  });
  // A newer app came before the restart: the switch would replace `previous`, which runs.
  const newer = setup("app-source-in-place-newer-app", { installed: 118, app: 119 });
  helper(`${newer.installed}.previous`, 117);
  assert.match((await newer.source.plan({}, "0.1.0+117")).ok ? "" : "refused", /refused/);
  assert.equal(buildOf(`${newer.installed}.previous`), 117);
  // Older than what runs.
  const older = setup("app-source-in-place-older", { installed: 117, app: 117 });
  helper(`${older.installed}.previous`, 118);
  assert.deepEqual(await older.source.plan({}, "0.1.0+118"), { ok: false, reason: "the app's server (0.1.0+117) is older than the running one (0.1.0+118)" });
  // An app older than the copy in place, which does not run: the reason names the one that runs.
  const behind = setup("app-source-in-place-app-behind", { installed: 118, app: 117 });
  helper(`${behind.installed}.previous`, 116);
  assert.deepEqual(await behind.source.plan({}, "0.1.0+116"), {
    ok: false,
    reason: "the server runs 0.1.0+116, not the copy in place (0.1.0+118); restart the server (it starts 0.1.0+118), then update",
  });
  // A server from before release ids reports a commit: it goes by the copy in place, as before.
  const legacy = setup("app-source-legacy-running");
  assert.equal((await legacy.source.plan({}, "a".repeat(40))).ok && "planned", "planned");
  // The previous copy replaced while waiting for idle: no switch.
  const moved = setup("app-source-in-place-previous-moved", { installed: 118, app: 118 });
  helper(`${moved.installed}.previous`, 117);
  const planned = await moved.source.plan({}, "0.1.0+117");
  assert.ok(planned.ok);
  helper(`${moved.installed}.previous`, 116);
  await assert.rejects(moved.source.unchanged(planned.plan), /previous copy .* is now 0\.1\.0\+116, not 0\.1\.0\+117/);
});
