// An installed copy of the server that moves between releases by renames: the target is put beside it (`<copy>.next`)
// and boot-tested from there, the switch makes the running copy `<copy>.previous` and the next one the copy, and the
// way back is the reverse. Shared by the app's copy (src/update/app-source.ts) and the standalone server
// (src/update/standalone-source.ts), which differ in where the target comes from and how it is checked.
import { existsSync, renameSync, rmSync } from "node:fs";
import { appReleaseId, type ReleaseFile, readReleaseFile } from "../release.ts";
import { compareReleases, type Release } from "../shared/version.ts";
import type { PlanResult, PrepareStep, UpdatePlan } from "./types.ts";

export interface CopyLayout {
  /** The copy the service runs. */
  readonly installed: string;
  /** What the target is called in a reason (`the app's server`). */
  readonly target: string;
  /** The server's tree in a copy, with its release.json. */
  serverDir(copy: string): string;
  /** The Node a copy brings, which runs it. */
  nodeOf(copy: string): string;
}

/** Where a copy of the target comes from. */
export interface Candidate {
  /** Checks it before anything is copied; what it found goes in the report. */
  verify(plan: UpdatePlan): Promise<string>;
  /** Puts it at `next`, where nothing is. */
  fill(next: string): Promise<void>;
  /** Boots a copy against a copy of the state and waits until it reports ready as `release`. */
  smoke(node: string, serverDir: string, release: string): Promise<void>;
}

export type CopyRelease = ReleaseFile & { readonly id: string };

export interface Copies {
  readonly next: string;
  readonly previous: string;
  releaseOf(copy: string): CopyRelease | undefined;
  /** The plan to `to`, never an older release than the one that runs (`compareReleases`: the version, then the build). */
  plan(to: CopyRelease, running: string | undefined, source: string): PlanResult;
  prepare(plan: UpdatePlan, candidate: Candidate): PrepareStep[];
  /** Makes the next copy the one in place, and what was there (if anything) the previous one. */
  swapIn(): void;
  unchanged(plan: UpdatePlan): Promise<void>;
  switchTo(plan: UpdatePlan): Promise<void>;
  switchBack(plan: UpdatePlan): Promise<void>;
}

export function sideBySide({ installed, target, serverDir, nodeOf }: CopyLayout): Copies {
  const next = `${installed}.next`;
  const previous = `${installed}.previous`;
  const releaseOf = (copy: string): CopyRelease | undefined => {
    const file = readReleaseFile(serverDir(copy));
    return file && { ...file, id: appReleaseId(file.version, file.build) };
  };
  /** Why the target is not installed over `running`. */
  const notNewer = (to: CopyRelease, current: Release, running: string): { ok: false; reason: string } | undefined => {
    const order = compareReleases(to, current);
    if (order === undefined) return { ok: false, reason: `${target} (${to.id}) cannot be compared with the running one (${running})` };
    return order < 0 ? { ok: false, reason: `${target} (${to.id}) is older than the running one (${running})` } : undefined;
  };
  /** Does `work` on the next copy, which is not kept when it fails (the same release is not tried again by itself). */
  const orDrop = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      rmSync(next, { recursive: true, force: true });
      throw error;
    }
  };
  const swapIn = () => {
    rmSync(previous, { recursive: true, force: true });
    if (existsSync(installed)) renameSync(installed, previous);
    try {
      renameSync(next, installed);
    } catch (error) {
      if (existsSync(previous)) renameSync(previous, installed);
      throw error;
    }
  };

  return {
    next,
    previous,
    releaseOf,
    plan(to, running, source) {
      const from = releaseOf(installed);
      if (!from) return { ok: false, reason: `${installed} is not a copy of the server (no release.json)` };
      // Another copy than the one in place runs: an update stopped after its switch (`previous` holds the running one).
      // Servers from before release ids report a commit, not `version+build`: those go by the copy in place.
      const id = running ? /^(.+)\+(\d+)$/.exec(running) : null;
      const runningRelease: Release | undefined = id ? { version: id[1]!, build: Number(id[2]) } : undefined;
      if (running && runningRelease && running !== from.id) {
        const refused = notNewer(to, runningRelease, running);
        if (refused) return refused;
        // The copy in place is the target: restart onto it, with the running one to go back to.
        if (to.id === from.id && releaseOf(previous)?.id === running) {
          return { ok: true, plan: { from: running, to: from.id, installed: from.id, source, commits: [] } };
        }
        // Switching now would replace `previous`, the copy that runs, or have none to go back to.
        return {
          ok: false,
          reason: `the server runs ${running}, not the copy in place (${from.id}); restart the server (it starts ${from.id}), then update`,
        };
      }
      const refused = notNewer(to, from, from.id);
      if (refused) return refused;
      return { ok: true, plan: { from: from.id, to: compareReleases(to, from) === 0 ? from.id : to.id, source, commits: [] } };
    },
    prepare(plan, { verify, fill, smoke }) {
      const boot = async (copy: string) => void (await smoke(nodeOf(copy), serverDir(copy), plan.to));
      if (plan.installed === plan.to) return [{ name: "smoke", run: () => boot(installed) }];
      return [
        { name: "verify", run: () => verify(plan) },
        {
          name: "copy",
          run: () =>
            orDrop(async () => {
              rmSync(next, { recursive: true, force: true });
              await fill(next);
              if (releaseOf(next)?.id !== plan.to) throw new Error(`the copy at ${next} is not ${plan.to}`);
              return next;
            }),
        },
        { name: "smoke", run: () => orDrop(() => boot(next)) },
      ];
    },
    swapIn,
    async unchanged(plan) {
      const now = releaseOf(installed)?.id;
      if (now !== (plan.installed ?? plan.from)) throw new Error(`the running copy changed during the update (now ${now ?? "missing"})`);
      if (plan.installed === plan.to) {
        // The way back: the running copy, kept beside it.
        const kept = releaseOf(previous)?.id;
        if (kept !== plan.from) throw new Error(`the previous copy (${previous}) is ${kept ? `now ${kept}` : "gone"}, not ${plan.from}`);
        return;
      }
      // Prepared maybe hours before the switch (waiting for idle).
      const prepared = releaseOf(next)?.id;
      if (prepared !== plan.to) throw new Error(`the prepared copy ${next} is ${prepared ? `now ${prepared}` : "gone"}`);
    },
    async switchTo(plan) {
      if (plan.installed !== plan.to) swapIn();
    },
    async switchBack(plan) {
      // switchTo failed before or while it moved the running copy, and put it back.
      if (!existsSync(previous) && releaseOf(installed)?.id === plan.from) return;
      if (!existsSync(previous)) throw new Error(`the previous copy (${previous}) is gone`);
      if (releaseOf(previous)?.id !== plan.from) throw new Error(`${previous} is not ${plan.from}`);
      const failed = `${installed}.failed`;
      rmSync(failed, { recursive: true, force: true });
      if (existsSync(installed)) renameSync(installed, failed);
      renameSync(previous, installed);
      rmSync(failed, { recursive: true, force: true });
    },
  };
}
