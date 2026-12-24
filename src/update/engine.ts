// The one update engine behind `node src/cli.ts update`, the app's Update button and the agent's request. It moves
// the live install to a newer release; where releases come from is the release source's (a checkout's git, or the
// copy of the server inside the app: src/update/git-source.ts, src/update/app-source.ts):
//
//   preflight   the source's plan (from, to), a service manager to restart through. `from` is the release the live
//               server reports: the install may be ahead of it (moved without a restart), and then is restarted onto
//   prepare     the source validates the target beside the live install (a worktree with install, check and a boot
//               smoke test; or the app's copy, verified and smoke-tested). The live server keeps serving; a failure
//               here ends the run and nothing was touched.
//   wait        until no turn, setup or routine run is in flight; only then new work is held off. No timer, unless a
//               deadline is given: from then on it holds anyway, as with --force. Until the hold a newer update can
//               take its place (`stopped`): the run ends `superseded`, nothing changed
//   switch      database backup, the source moves the live install to the target
//   restart     through the service manager (this process runs outside the service's process tree)
//   health      the new server answers as ready and reports the target release, within a bounded time
//   rollback    otherwise: the source moves back, restart, verify again. When the failed release had changed the
//               database's schema, the previous server puts the backup back as it starts, and keeps the newer database
//               beside it (src/update/rollback-db.ts); otherwise the database stays as it is
//
// Everything it touches comes in as a port (src/update/types.ts), so test/update-engine.test.ts runs it with fakes.
import type { LiveStatus, PlanResult, UpdateOptions, UpdatePlan, UpdatePorts, UpdateReport, UpdateStepName } from "./types.ts";

const DEFAULT_HEALTH_TIMEOUT_MS = 120_000;
const DEFAULT_POLL_MS = 2_000;
const FORCED_DRAIN_MS = 180_000;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The release a live server reports: servers from before release ids report only their commit (a checkout's id). */
const releaseOf = (status: LiveStatus) => status.release ?? status.commit;
/** How long a server that runs but does not answer (starting, or draining before a restart) is asked again. */
const STATUS_WAIT_MS = 30_000;

/**
 * The plan from the release the live server runs (`from`), which is not always the install's: a checkout moved by hand,
 * or an update that stopped after its switch, leaves the install elsewhere. `update --check` shows the same.
 */
export async function planFromRunning(
  ports: Pick<UpdatePorts, "source" | "live" | "clock">,
  options: Pick<UpdateOptions, "ref" | "remote" | "branch">,
  pollMs = DEFAULT_POLL_MS,
): Promise<PlanResult> {
  const until = ports.clock.now() + STATUS_WAIT_MS;
  let live: LiveStatus | undefined;
  for (;;) {
    try {
      live = await ports.live.status();
      break;
    } catch (error) {
      if (ports.clock.now() >= until) return { ok: false, reason: `the server runs but does not answer: ${message(error)}` };
      await ports.clock.sleep(pollMs);
    }
  }
  return ports.source.plan(options, live && releaseOf(live));
}

/** Nothing to do: the server runs the target, and the install holds it (one moved elsewhere is brought back to it). */
export const upToDate = (plan: Pick<UpdatePlan, "from" | "to" | "installed">) => plan.from === plan.to && plan.installed === undefined;

/** A release in a message: a commit shortened, an app release whole. */
const named = (release: string | undefined) =>
  release === undefined ? "no release" : /^[0-9a-f]{40}$/.test(release) ? `commit ${release.slice(0, 9)}` : `release ${release}`;

export class UpdateLockedError extends Error {
  constructor() {
    super("another update is running");
  }
}

/** Runs one update to its end and returns the report (also saved after every step). Throws only when the lock is held. */
export async function runUpdate(ports: UpdatePorts, options: UpdateOptions): Promise<UpdateReport> {
  const unlock = ports.lock();
  if (!unlock) throw new UpdateLockedError();
  const { clock, source } = ports;
  const report: UpdateReport = {
    id: options.id,
    status: "running",
    startedAt: clock.now(),
    pid: process.pid,
    force: options.force === true,
    ...(options.deadline !== undefined ? { deadline: options.deadline } : {}),
    requester: options.requester ?? { kind: "cli" },
    commits: [],
    steps: [],
  };
  const save = () => ports.reports.save(report);
  const finish = (status: UpdateReport["status"], error?: string): UpdateReport => {
    report.status = status;
    report.finishedAt = clock.now();
    delete report.waiting;
    if (error) report.error = error;
    save();
    ports.log(`update ${report.id}: ${status}${error ? `: ${error}` : ""}`);
    return report;
  };
  /** Runs one step, recording its timing and error; resolves false when it failed. */
  const step = async (name: UpdateStepName, run: () => Promise<string | undefined>): Promise<boolean> => {
    const record: UpdateReport["steps"][number] = { name, startedAt: clock.now() };
    report.steps.push(record);
    report.step = name;
    save();
    ports.log(`update ${report.id}: ${name}`);
    try {
      const detail = await run();
      if (detail) record.detail = detail;
      record.ok = true;
    } catch (error) {
      record.ok = false;
      record.error = message(error);
    }
    record.endedAt = clock.now();
    save();
    return record.ok;
  };
  const failure = () => report.steps.at(-1)?.error ?? "failed";
  /** Asked to stop before anything changed: a newer update (`by`) goes on from here. */
  const gaveWay = (stop: { readonly by?: string }) =>
    stop.by
      ? finish("superseded", `a newer update (${stop.by}) took its place; nothing was changed`)
      : finish("failed", "stopped before the hold; nothing was changed");

  try {
    save();
    // --- preflight ---
    let plan: UpdatePlan | undefined;
    const preflight = await step("preflight", async () => {
      const result = await planFromRunning(ports, options, options.pollMs);
      if (!result.ok) throw new Error(result.reason);
      plan = result.plan;
      Object.assign(report, {
        from: plan.from,
        to: plan.to,
        ...(plan.installed ? { installed: plan.installed } : {}),
        ...(plan.branch ? { branch: plan.branch } : {}),
        source: plan.source,
        commits: plan.commits,
      });
      if (upToDate(plan)) return "already up to date";
      const unavailable = await ports.service.unavailable();
      if (unavailable) throw new Error(unavailable);
      const what = plan.commits.length ? `${plan.commits.length} commit(s)` : `${plan.from} → ${plan.to}`;
      return plan.installed ? `${what}; the install is at ${named(plan.installed)}, the server runs ${named(plan.from)}` : what;
    });
    if (!preflight || !plan) return finish("failed", failure());
    if (upToDate(plan)) return finish("up_to_date");
    const stopAfterPreflight = options.stopped?.();
    if (stopAfterPreflight) return gaveWay(stopAfterPreflight);
    const { from, to } = plan;
    const target = plan;

    // --- prepare beside the live install ---
    let prepared = true;
    let stop: { readonly by?: string } | undefined;
    const goOn = () => {
      stop ??= options.stopped?.();
      return !stop;
    };
    try {
      for (const prepare of source.prepare(target)) {
        prepared = (await step(prepare.name, () => prepare.run())) && goOn();
        if (!prepared) break;
      }
    } finally {
      await source.discard(target).catch((error) => ports.log(`update ${report.id}: cleaning up the candidate failed: ${message(error)}`));
    }
    if (stop) return gaveWay(stop);
    if (!prepared) return finish("failed", failure());

    // --- wait for idle, then hold new work off ---
    let before: LiveStatus | undefined;
    /** Held while something still ran (`--force`, or the deadline came): the restart gets the drain's time too. */
    let forced = false;
    const idle = await step("wait_idle", async () => {
      for (;;) {
        if (!goOn()) throw new Error("asked to give way");
        before = await ports.live.status();
        if (!before) return "the server is not running";
        const late = options.deadline !== undefined && clock.now() >= options.deadline;
        const answer = await ports.live.hold(report.id, report.force || late);
        if (answer.held) {
          forced = answer.waiting.length > 0;
          if (!forced) return undefined;
          return `${report.force ? "forced" : "deadline reached"} while running: ${answer.waiting.join(", ")}`;
        }
        if (answer.waiting.join("\n") !== report.waiting?.join("\n")) {
          report.waiting = [...answer.waiting];
          save();
          ports.log(`update ${report.id}: waiting for ${answer.waiting.join(", ") || "the server"}`);
        }
        await clock.sleep(options.pollMs ?? DEFAULT_POLL_MS);
      }
    });
    delete report.waiting;
    if (stop) return gaveWay(stop);
    if (!idle) return finish("failed", failure());
    /** Nothing was restarted: put the install back and let the old server take work again. */
    const undo = async (moved: boolean): Promise<UpdateReport> => {
      const reason = failure();
      if (moved) {
        const back = await step("rollback", async () => {
          await source.switchBack(target);
          return "before any restart";
        });
        if (!back) return finish("rollback_failed", `${reason}; and the install could not be put back: ${failure()}`);
      }
      report.switched = false;
      await ports.live.release(report.id).catch((error) => ports.log(`update ${report.id}: releasing the hold failed: ${message(error)}`));
      return finish("failed", reason);
    };

    // --- switch ---
    const backedUp = await step("backup", async () => {
      report.dbBackup = await ports.db.backup(report.id);
      return report.dbBackup;
    });
    if (!backedUp) return undo(false);
    let moved = false;
    const switched = await step("switch", async () => {
      await source.unchanged(target);
      report.switched = true;
      save();
      moved = true;
      await source.switchTo(target);
      return undefined;
    });
    if (!switched) return undo(moved);

    // --- restart and verify ---
    const healthy = async (name: "health" | "rollback_health", release: string, oldPid: number | undefined) =>
      step(name, async () => {
        // A forced restart first drains the running turns (up to the service's own exit timeout).
        const drain = name === "health" && forced ? FORCED_DRAIN_MS : 0;
        const deadline = clock.now() + (options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS) + drain;
        let seen = "no answer";
        for (;;) {
          const status = await ports.live.status().catch((error) => {
            seen = message(error);
            return undefined;
          });
          if (status) {
            if (status.pid !== oldPid && releaseOf(status) === release) return `pid ${status.pid}`;
            seen = status.pid === oldPid ? "the old process is still running" : `it reports ${named(releaseOf(status))}`;
          }
          if (clock.now() >= deadline) throw new Error(`the server did not come up as ${named(release)} in time (${seen})`);
          await clock.sleep(options.pollMs ?? DEFAULT_POLL_MS);
        }
      });
    const restarted = await step("restart", async () => void (await ports.service.restart()));
    if (restarted && (await healthy("health", to, before?.pid))) {
      await ports.db.prune().catch(() => undefined);
      return finish("succeeded");
    }

    // --- rollback ---
    const reason = failure();
    const afterFailed = await ports.live.status().catch(() => undefined);
    const rolledBack = await step("rollback", async () => {
      await source.switchBack(target);
      report.switched = false;
      await ports.service.restart();
      return undefined;
    });
    // The process to replace is whichever answers now (the unhealthy new one), or none.
    const verified = rolledBack && (await healthy("rollback_health", from, afterFailed?.pid));
    if (verified) {
      const newer = await ports.db.putAside(report.id).catch(() => undefined);
      return finish("rolled_back", newer ? `${reason}; the database is the one from before the update again, the newer one is kept at ${newer}` : reason);
    }
    return finish("rollback_failed", `${reason}; rollback: ${failure()}`);
  } catch (error) {
    // A port threw outside a step (saving the report, say): still leave a terminal report when possible.
    try {
      return finish(report.switched ? "rollback_failed" : "failed", message(error));
    } catch {
      report.status = "failed";
      report.error = message(error);
      return report;
    }
  } finally {
    unlock();
  }
}
