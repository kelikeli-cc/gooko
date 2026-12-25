// The update engine as a state machine, with fakes for git, pnpm, the service manager, the live server and the clock.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runUpdate, UpdateLockedError } from "../src/update/engine.ts";
import { type GitSourceParts, gitSource } from "../src/update/git-source.ts";
import type { LiveStatus, UpdatePorts, UpdateReport } from "../src/update/types.ts";

const A = "a".repeat(40);
const B = "b".repeat(40);
const X = "c".repeat(40);

interface World {
  head: string;
  remoteTip: string;
  branch: string | undefined;
  upstream: { remote: string; branch: string } | undefined;
  dirty: string[];
  /** Commits that are not descendants of A. */
  diverged: Set<string>;
  /** Tags: name → commit. */
  tags: Record<string, string>;
  /** The live server: undefined when none runs. */
  server: { pid: number; commit: string } | undefined;
  inFlight: string[];
  heldBy: string | undefined;
  /** Commits whose server never becomes ready. */
  broken: Set<string>;
  installed: string | undefined;
  /** The previous server put the backup back as it started. */
  newerKept?: boolean;
  serviceProblem: string | undefined;
  locked: boolean;
  now: number;
  fail: Partial<Record<"install" | "check" | "smoke" | "liveInstall" | "restart" | "backup", string>>;
  calls: string[];
  saved: UpdateReport[];
  worktrees: Set<string>;
  onSleep?: (world: World) => void;
}

function world(overrides: Partial<World> = {}): World {
  return {
    head: A,
    remoteTip: B,
    branch: "main",
    upstream: { remote: "origin", branch: "main" },
    dirty: [],
    diverged: new Set(),
    tags: {},
    server: { pid: 100, commit: A },
    inFlight: [],
    heldBy: undefined,
    broken: new Set(),
    installed: A,
    serviceProblem: undefined,
    locked: false,
    now: 1_000,
    fail: {},
    calls: [],
    saved: [],
    worktrees: new Set(),
    ...overrides,
  };
}

/** The fakes; `patch` changes the git source's parts (a pnpm step that does something on the side). */
function ports(w: World, patch: (parts: GitSourceParts) => GitSourceParts = (parts) => parts): UpdatePorts {
  const call = (name: string) => void w.calls.push(name);
  const failing = (key: keyof World["fail"]) => {
    if (w.fail[key]) throw new Error(w.fail[key]);
  };
  let nextPid = 200;
  /** The service manager starts whatever the checkout holds. */
  const boot = () => {
    w.heldBy = undefined;
    if (w.broken.has(w.head) || w.installed !== w.head) {
      w.server = undefined;
      return;
    }
    w.server = { pid: nextPid++, commit: w.head };
  };
  return {
    clock: {
      now: () => w.now,
      sleep: async (ms) => {
        w.now += ms;
        w.onSleep?.(w);
      },
    },
    source: gitSource(
      patch({
        git: {
          head: async () => w.head,
          branch: async () => w.branch,
          dirty: async () => w.dirty,
          upstream: async () => w.upstream,
          fetch: async (remote, branch) => call(`fetch ${remote} ${branch}`),
          fetchTag: async (remote, tag) => call(`fetch tag ${remote} ${tag}`),
          resolve: async (ref) =>
            ref === "origin/main" || ref === "fork/next" ? w.remoteTip : /^[0-9a-f]{40}$/.test(ref) ? ref : w.tags[ref.replace(/^refs\/tags\//, "")],
          isAncestor: async (ancestor, descendant) => ancestor === A && !w.diverged.has(descendant),
          tagsAt: async (sha) => Object.keys(w.tags).filter((tag) => w.tags[tag] === sha),
          log: async (_from, to) => [{ sha: to, subject: "feat: something" }],
          versionAt: async () => undefined,
          addWorktree: async (dir, sha) => {
            call(`worktree add ${sha.slice(0, 3)}`);
            w.worktrees.add(dir);
          },
          removeWorktree: async (dir) => {
            call("worktree remove");
            w.worktrees.delete(dir);
          },
          fastForward: async (sha) => {
            call(`ff ${sha.slice(0, 3)}`);
            w.head = sha;
          },
          resetTo: async (sha) => {
            call(`reset ${sha.slice(0, 3)}`);
            w.head = sha;
          },
        },
        pnpm: {
          install: async (dir) => {
            call(dir ? "candidate install" : "live install");
            failing(dir ? "install" : "liveInstall");
            if (!dir) w.installed = w.head;
          },
          check: async () => {
            call("check");
            failing("check");
          },
        },
        smoke: async () => {
          call("smoke");
          failing("smoke");
        },
        candidateDir: (sha) => `/candidates/${sha}`,
      }),
    ),
    db: {
      backup: async (id) => {
        call("backup");
        failing("backup");
        return `/backups/${id}.sqlite`;
      },
      putAside: async (id) => (w.newerKept ? `/backups/${id}.newer.sqlite` : undefined),
      prune: async () => call("prune"),
    },
    live: {
      status: async (): Promise<LiveStatus | undefined> =>
        w.server && { pid: w.server.pid, commit: w.server.commit, startedAt: 0, waiting: w.inFlight, ...(w.heldBy ? { heldBy: w.heldBy } : {}) },
      hold: async (id, force) => {
        if (w.inFlight.length === 0 || force) {
          w.heldBy = id;
          call(force && w.inFlight.length > 0 ? "hold forced" : "hold");
        }
        return { held: w.heldBy === id, waiting: [...w.inFlight] };
      },
      release: async () => {
        call("release");
        w.heldBy = undefined;
      },
    },
    service: {
      unavailable: async () => w.serviceProblem,
      restart: async () => {
        call("restart");
        failing("restart");
        boot();
      },
    },
    reports: { save: (report) => void w.saved.push(structuredClone(report)) },
    lock: () => {
      if (w.locked) return undefined;
      w.locked = true;
      return () => {
        w.locked = false;
      };
    },
    log: () => undefined,
  };
}

const run = (w: World, options: Partial<Parameters<typeof runUpdate>[1]> = {}) =>
  runUpdate(ports(w), { id: "run-1", pollMs: 1_000, healthTimeoutMs: 10_000, ...options });
const steps = (report: UpdateReport) => report.steps.map((step) => `${step.name}${step.ok ? "" : "!"}`);

test("happy path: validates beside the live install, switches when idle, restarts, verifies the commit", async () => {
  const w = world();
  const report = await run(w);
  assert.equal(report.status, "succeeded");
  assert.deepEqual(steps(report), ["preflight", "worktree", "install", "check", "smoke", "wait_idle", "backup", "switch", "restart", "health"]);
  assert.deepEqual(w.calls, [
    "fetch origin main",
    "worktree add bbb",
    "candidate install",
    "check",
    "smoke",
    "worktree remove",
    "hold",
    "backup",
    "ff bbb",
    "live install",
    "restart",
    "prune",
  ]);
  assert.deepEqual([report.from, report.to, report.branch, report.source], [A, B, "main", "origin/main"]);
  assert.deepEqual(w.server, { pid: 200, commit: B });
  assert.equal(w.locked, false);
  assert.equal(w.saved.at(-1)?.status, "succeeded");
  assert.equal(w.saved[0]?.status, "running");
  assert.ok(report.steps.every((step) => step.endedAt !== undefined));
});

test("already at the target: nothing runs", async () => {
  const w = world({ remoteTip: A });
  const report = await run(w);
  assert.equal(report.status, "up_to_date");
  assert.deepEqual(w.calls, ["fetch origin main"]);
});

test("the checkout moved by hand ahead of the server: validated, installed and restarted onto; a rollback goes back to what ran", async () => {
  // `git pull` in the live checkout: the server still runs A, and B's packages were never installed.
  const w = world({ head: B, installed: A });
  const report = await run(w);
  assert.equal(report.status, "succeeded");
  assert.deepEqual([report.from, report.to, report.installed], [A, B, B]);
  assert.match(report.steps[0]?.detail ?? "", /the install is at commit bbbbbbbbb, the server runs commit aaaaaaaaa/);
  assert.deepEqual(w.calls, [
    "fetch origin main",
    "worktree add bbb",
    "candidate install",
    "check",
    "smoke",
    "worktree remove",
    "hold",
    "backup",
    "ff bbb",
    "live install",
    "restart",
    "prune",
  ]);
  assert.deepEqual(w.server, { pid: 200, commit: B });
  // B does not come up: back to A, which ran, not to where the checkout had been moved.
  const broken = world({ head: B, installed: A, broken: new Set([B]) });
  const failed = await run(broken);
  assert.equal(failed.status, "rolled_back");
  assert.equal(broken.head, A);
  assert.equal(broken.installed, A);
  assert.equal(broken.server?.commit, A);
});

test("up to date: the server runs the target and the checkout holds it", async () => {
  const w = world({ head: B, installed: B, server: { pid: 100, commit: B } });
  const report = await run(w);
  assert.equal(report.status, "up_to_date");
  assert.deepEqual(w.calls, ["fetch origin main"]);
});

test("the checkout behind the server it runs (put back without a restart) is brought to the target, not left for the next restart", async () => {
  const w = world({ head: A, installed: A, server: { pid: 100, commit: B } });
  const report = await run(w);
  assert.equal(report.status, "succeeded");
  assert.deepEqual([report.from, report.to, report.installed], [B, B, A]);
  assert.ok(w.calls.includes("ff bbb") && w.calls.includes("live install"));
  assert.deepEqual([w.head, w.installed], [B, B]);
  assert.deepEqual(w.server, { pid: 200, commit: B });
});

test("a server that does not answer yet (starting, draining) is asked again for a while, then the run says so", async () => {
  const w = world();
  const p = ports(w);
  let refusals = 2;
  const status = p.live.status;
  const flaky = {
    ...p,
    live: {
      ...p.live,
      status: async () => {
        if (refusals-- > 0) throw new Error("the server is starting or stopping");
        return status();
      },
    },
  };
  const report = await runUpdate(flaky, { id: "run-1", pollMs: 1_000, healthTimeoutMs: 10_000 });
  assert.equal(report.status, "succeeded");
  assert.equal(report.steps[0]?.endedAt, 3_000);
  // Never answers: preflight fails after its wait, nothing touched.
  const mute = world();
  const q = ports(mute);
  const silent = await runUpdate(
    {
      ...q,
      live: {
        ...q.live,
        status: async () => {
          throw new Error("the server is starting or stopping");
        },
      },
    },
    { id: "run-1", pollMs: 1_000, healthTimeoutMs: 10_000 },
  );
  assert.equal(silent.status, "failed");
  assert.match(silent.error ?? "", /the server runs but does not answer: the server is starting or stopping/);
  assert.deepEqual(steps(silent), ["preflight!"]);
  assert.deepEqual(mute.calls, []);
});

test("--check plans without touching anything; settings override the tracked remote and branch", async () => {
  const w = world();
  const plan = await ports(w).source.plan({ remote: "fork", branch: "next" });
  const commits = [{ sha: B, subject: "feat: something" }];
  assert.deepEqual(plan, { ok: true, plan: { from: A, to: B, branch: "main", source: "fork/next", commits, serverCommits: commits } });
  assert.deepEqual(w.calls, ["fetch fork next"]);
});

test("refuses: local changes, detached HEAD, a branch that cannot fast-forward, no upstream, no service manager", async () => {
  const cases: [Partial<World>, RegExp][] = [
    [{ dirty: ["src/main.ts"] }, /local changes \(src\/main\.ts\)/],
    [{ branch: undefined }, /not on a branch/],
    [{ diverged: new Set([B]) }, /cannot fast-forward/],
    [{ upstream: undefined }, /tracks no remote branch/],
    [{ serviceProblem: "the server does not run under a service manager" }, /service manager/],
    [{ server: { pid: 100, commit: X } }, /the server runs ccccccccc, which origin\/main \(bbbbbbbbb\) does not contain; the checkout is at aaaaaaaaa/],
  ];
  for (const [overrides, reason] of cases) {
    const w = world(overrides);
    const report = await run(w);
    assert.equal(report.status, "failed");
    assert.match(report.error ?? "", reason);
    assert.deepEqual(steps(report), ["preflight!"]);
    assert.equal(w.head, A);
    assert.ok(!w.calls.includes("restart") && !w.calls.includes("hold"));
  }
});

test("from a release's fix to a newer release on main: the branch moves there; anything else that diverged is refused", async () => {
  // The checkout is on v0.2.1, a fix on release/0.2 that main's v0.3.0 does not contain.
  const tags = { "v0.2.1": A, "v0.3.0": B, "v0.2.0": X };
  const jumped = world({ diverged: new Set([B, X]), tags });
  const report = await run(jumped, { ref: "v0.3.0" });
  assert.equal(report.status, "succeeded");
  assert.ok(jumped.calls.includes("reset bbb") && !jumped.calls.some((call) => call.startsWith("ff ")));
  assert.deepEqual([jumped.head, jumped.server?.commit], [B, B]);
  // Rolled back, the branch goes back to the fix.
  const broken = world({ diverged: new Set([B]), tags, broken: new Set([B]) });
  assert.equal((await run(broken, { ref: "v0.3.0" })).status, "rolled_back");
  assert.equal(broken.head, A);
  // An older release, one of the releases before the workflow (v<version>-<build>) that is not newer, a commit, or a
  // checkout that is no release: refused.
  for (const [over, ref] of [
    [{ tags }, "v0.2.0"],
    [{ tags: { ...tags, "v0.2.1-209": B } }, "v0.2.1-209"],
    [{ tags: { "v0.3.0": B } }, "v0.3.0"],
    [{ tags }, B],
  ] as const) {
    const w = world({ diverged: new Set([B, X]), ...over });
    const refused = await run(w, { ref });
    assert.match(refused.error ?? "", /cannot fast-forward/, `${ref}`);
    assert.equal(w.head, A);
  }
});

for (const stage of ["install", "check", "smoke"] as const) {
  test(`candidate fails ${stage}: the run ends with a report, nothing is switched, the worktree is removed`, async () => {
    const w = world({ fail: { [stage]: `${stage} exploded` } });
    const report = await run(w);
    assert.equal(report.status, "failed");
    assert.equal(report.error, `${stage} exploded`);
    assert.equal(report.steps.at(-1)?.name, stage);
    assert.equal(w.head, A);
    assert.deepEqual(w.server, { pid: 100, commit: A });
    assert.equal(w.worktrees.size, 0);
    for (const never of ["hold", "backup", "ff bbb", "restart"]) assert.ok(!w.calls.includes(never), never);
    assert.equal(w.locked, false);
  });
}

test("waits while a turn runs, reports what it waits for, and proceeds when it ends", async () => {
  const w = world({ inFlight: ["Fix the build (s1)"] });
  let sleeps = 0;
  w.onSleep = () => {
    sleeps += 1;
    if (sleeps === 1) assert.deepEqual(w.saved.at(-1)?.waiting, ["Fix the build (s1)"]);
    if (sleeps === 50) w.inFlight = [];
  };
  const report = await run(w);
  assert.equal(report.status, "succeeded");
  assert.equal(sleeps >= 50, true);
  assert.equal(report.waiting, undefined);
  assert.ok(w.calls.indexOf("hold") > w.calls.indexOf("worktree remove"));
  assert.ok(!w.calls.includes("hold forced"));
  // Nothing was switched while the turn ran.
  const wait = report.steps.find((step) => step.name === "wait_idle");
  assert.equal((wait?.endedAt ?? 0) - (wait?.startedAt ?? 0), 50_000);
});

test("--force holds at once, with the turn still running", async () => {
  const w = world({ inFlight: ["Fix the build (s1)"] });
  const report = await run(w, { force: true });
  assert.equal(report.status, "succeeded");
  assert.ok(w.calls.includes("hold forced"));
  assert.match(report.steps.find((step) => step.name === "wait_idle")?.detail ?? "", /forced while running: Fix the build/);
});

test("a deadline: waits for idle until then, then holds as --force would", async () => {
  const w = world({ inFlight: ["Character model (s2)"] });
  const report = await run(w, { deadline: 1_000 + 30_000 });
  assert.equal(report.status, "succeeded");
  assert.equal(report.deadline, 31_000);
  assert.ok(w.calls.includes("hold forced"));
  const wait = report.steps.find((step) => step.name === "wait_idle");
  assert.match(wait?.detail ?? "", /deadline reached while running: Character model/);
  assert.equal((wait?.endedAt ?? 0) - (wait?.startedAt ?? 0), 30_000);
  // Idle before the deadline: an ordinary hold.
  const quiet = world();
  assert.equal((await run(quiet, { deadline: 99_000 })).status, "succeeded");
  assert.ok(!quiet.calls.includes("hold forced"));
});

test("asked to give way before the hold: ends superseded, nothing switched, the candidate removed", async () => {
  // While waiting for idle.
  const w = world({ inFlight: ["Fix the build (s1)"] });
  let stop: { by?: string } | undefined;
  w.onSleep = (state) => {
    if (state.now >= 10_000) stop = { by: "run-2" };
  };
  const report = await run(w, { stopped: () => stop });
  assert.equal(report.status, "superseded");
  assert.match(report.error ?? "", /run-2/);
  assert.equal(w.head, A);
  assert.ok(!w.calls.some((call) => call.startsWith("hold") || call === "backup"));
  assert.equal(w.worktrees.size, 0);
  assert.equal(w.locked, false);
  // While validating: stops after the step in progress.
  const early = world();
  let asked: { by?: string } | undefined;
  const stopping = ports(early, (parts) => ({
    ...parts,
    pnpm: {
      ...parts.pnpm,
      check: async (dir) => {
        asked = { by: "run-3" };
        await parts.pnpm.check(dir);
      },
    },
  }));
  const validating = await runUpdate(stopping, { id: "run-1", pollMs: 1_000, healthTimeoutMs: 10_000, stopped: () => asked });
  assert.equal(validating.status, "superseded");
  assert.ok(!early.calls.includes("smoke"));
  assert.equal(early.worktrees.size, 0);
});

test("asked to give way after the hold: too late, it goes on to the end", async () => {
  const w = world();
  let stop: { by?: string } | undefined;
  const p = ports(w);
  const backup = p.db.backup;
  const report = await runUpdate(
    {
      ...p,
      db: {
        ...p.db,
        backup: async (id) => {
          stop = { by: "run-2" };
          return backup(id);
        },
      },
    },
    { id: "run-1", pollMs: 1_000, healthTimeoutMs: 10_000, stopped: () => stop },
  );
  assert.equal(report.status, "succeeded");
  assert.equal(w.head, B);
});

test("the checkout changed while the candidate was validated: nothing is switched and the server takes work again", async () => {
  const w = world({ inFlight: ["turn"] });
  w.onSleep = () => {
    w.dirty = ["package.json"];
    w.inFlight = [];
  };
  const report = await run(w);
  assert.equal(report.status, "failed");
  assert.match(report.error ?? "", /got local changes/);
  assert.equal(w.head, A);
  assert.equal(w.heldBy, undefined);
  assert.ok(w.calls.includes("release") && !w.calls.includes("restart"));
});

test("install fails in the live checkout: put back before any restart", async () => {
  const w = world({ fail: { liveInstall: "ENOSPC" } });
  let installs = 0;
  const patched = ports(w, (parts) => ({
    ...parts,
    pnpm: {
      ...parts.pnpm,
      install: async (dir) => {
        if (!dir && ++installs === 2) delete w.fail.liveInstall;
        return parts.pnpm.install(dir);
      },
    },
  }));
  const report = await runUpdate(patched, { id: "run-1" });
  assert.equal(report.status, "failed");
  assert.equal(report.error, "ENOSPC");
  assert.equal(w.head, A);
  assert.equal(w.installed, A);
  assert.deepEqual(w.server, { pid: 100, commit: A });
  assert.ok(w.calls.includes("reset aaa") && w.calls.includes("release") && !w.calls.includes("restart"));
});

test("health check fails: rolls back to the recorded commit, the database backup is kept", async () => {
  const w = world({ broken: new Set([B]) });
  const report = await run(w);
  assert.equal(report.status, "rolled_back");
  assert.deepEqual(steps(report).slice(-4), ["restart", "health!", "rollback", "rollback_health"]);
  assert.match(report.error ?? "", /did not come up as commit bbbbbbbbb in time/);
  assert.equal(report.dbBackup, "/backups/run-1.sqlite");
  assert.equal(w.head, A);
  assert.equal(w.installed, A);
  assert.equal(w.server?.commit, A);
  assert.notEqual(w.server?.pid, 100);
  // Bounded: the health check gave up after its timeout.
  const health = report.steps.find((step) => step.name === "health");
  assert.equal((health?.endedAt ?? 0) - (health?.startedAt ?? 0), 10_000);
});

test("a rollback that put the database back says so, and where the newer one is", async () => {
  const report = await run(world({ broken: new Set([B]), newerKept: true }));
  assert.equal(report.status, "rolled_back");
  assert.match(report.error ?? "", /in time .*from before the update.*\/backups\/run-1\.newer\.sqlite/);
});

test("a server that comes up with the wrong commit is not healthy", async () => {
  const w = world();
  const p = ports(w);
  let restarts = 0;
  const report = await runUpdate(
    {
      ...p,
      service: {
        ...p.service,
        restart: async () => {
          await p.service.restart();
          // The first restart leaves a server that still reports the old commit.
          if (++restarts === 1) w.server = { pid: 300, commit: X };
        },
      },
    },
    { id: "run-1", pollMs: 1_000, healthTimeoutMs: 5_000 },
  );
  assert.equal(report.status, "rolled_back");
  assert.match(report.error ?? "", /it reports commit ccccccccc/);
});

test("the rollback does not verify either: rollback_failed, with both reasons", async () => {
  const w = world({ broken: new Set([A, B]) });
  const report = await run(w);
  assert.equal(report.status, "rollback_failed");
  assert.match(report.error ?? "", /bbbbbbbbb in time.*; rollback: .*aaaaaaaaa in time/s);
  assert.equal(w.locked, false);
});

test("the restart itself fails: rolled back and verified on a fresh process", async () => {
  const w = world({ fail: { restart: "launchctl: no such service" } });
  const p = ports(w);
  let restarts = 0;
  const report = await runUpdate(
    {
      ...p,
      service: {
        ...p.service,
        restart: async () => {
          if (++restarts === 2) delete w.fail.restart;
          await p.service.restart();
        },
      },
    },
    { id: "run-1", pollMs: 1_000, healthTimeoutMs: 5_000 },
  );
  assert.equal(report.status, "rolled_back");
  assert.equal(report.error, "launchctl: no such service");
  assert.deepEqual(w.server, { pid: 200, commit: A });
});

test("lock held: a second update is refused and leaves no report", async () => {
  const w = world({ locked: true });
  await assert.rejects(run(w), UpdateLockedError);
  assert.equal(w.saved.length, 0);
  assert.deepEqual(w.calls, []);
});

test("the server is not running: the update still switches and starts it", async () => {
  const w = world({ server: undefined });
  const report = await run(w);
  assert.equal(report.status, "succeeded");
  assert.ok(!w.calls.includes("hold"));
  assert.equal(w.server?.commit, B);
});
