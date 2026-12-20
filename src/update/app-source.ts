// Releases from the app, for a server the app installed (apps/desktop/electron/server-install.ts): the target is
// the copy of the server inside a newer Gooko.app (`Contents/Helpers/Gooko Server.app`). It is checked against the
// running one's signature, copied beside it (`Gooko Server.app.next`) and boot-tested from there; the switch is two
// renames (the running copy becomes `Gooko Server.app.previous`), and the way back is the reverse. The updater runs
// from the newer app's copy, never from the one it replaces. A run that stopped after its switch leaves the target in
// place while the old copy still runs: the next run boot-tests that copy and restarts onto it, nothing to move.
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { appReleaseId, readReleaseFile } from "../release.ts";
import { compareReleases, type Release } from "../shared/version.ts";
import type { ReleaseSource, UpdatePlan } from "./types.ts";

type Run = (command: string, args: readonly string[], options?: { timeoutMs?: number }) => Promise<string>;

export interface AppSourceParts {
  /** The running copy: `~/.gooko/server/Gooko Server.app`. */
  readonly installed: string;
  /** The newer app's copy to install. */
  readonly from: string;
  readonly run: Run;
  /** Boots `node src/main.ts` of a copy against a copy of the state and waits until it reports ready as `release`. */
  smoke(node: string, serverDir: string, release: string): Promise<void>;
}

const serverDir = (helper: string) => join(helper, "Contents", "Resources", "server");

/** Why the app's server is not installed over `running` (`compareReleases`: the version first, then the build). */
function notNewer(to: Release & { readonly id: string }, current: Release, running: string): { ok: false; reason: string } | undefined {
  const order = compareReleases(to, current);
  if (order === undefined) return { ok: false, reason: `the app's server (${to.id}) cannot be compared with the running one (${running})` };
  return order < 0 ? { ok: false, reason: `the app's server (${to.id}) is older than the running one (${running})` } : undefined;
}

/**
 * The app whose copy of the server updates the installed one: the desktop app records where it runs from at each
 * start (`server/app.json`); without that, the usual place.
 */
export function appHelperFor(serverRoot: string): string {
  try {
    const raw = JSON.parse(readFileSync(join(serverRoot, "app.json"), "utf8")) as { helper?: unknown };
    if (typeof raw.helper === "string" && raw.helper.startsWith("/") && raw.helper.endsWith(".app")) return raw.helper;
  } catch {}
  return "/Applications/Gooko.app/Contents/Helpers/Gooko Server.app";
}
const nodeOf = (helper: string) => join(helper, "Contents", "Resources", "node");

function releaseOf(helper: string) {
  const file = readReleaseFile(serverDir(helper));
  return file && { ...file, id: appReleaseId(file.version, file.build) };
}

/** Where the app copy lives, for the report: `/Applications/Gooko.app` rather than its helper inside. */
const appOf = (helper: string) => (/\.app\/Contents\/Helpers\/[^/]+\.app\/?$/.test(helper) ? dirname(dirname(dirname(helper))) : helper);

export function appSource(parts: AppSourceParts): ReleaseSource {
  const { installed, run } = parts;
  const next = `${installed}.next`;
  const previous = `${installed}.previous`;

  /** Same signer as the running copy (an ad-hoc build has none to compare: then only that it is intact). */
  const verify = async () => {
    await run("codesign", ["--verify", "--deep", "--strict", parts.from]);
    const described = await run("codesign", ["--display", "--requirements", "-", installed]);
    const requirement = /designated => (.+)/.exec(described)?.[1]?.trim();
    if (!requirement) throw new Error(`the running copy has no designated requirement to check the new one against:\n${described.trim()}`);
    if (requirement.startsWith("cdhash")) return "intact (the running copy is ad-hoc signed: no signer to compare)";
    await run("codesign", ["--verify", "--deep", "--strict", "--test-requirement", `=${requirement}`, parts.from]);
    return "intact, signed like the running copy";
  };

  /** A copy that failed its checks is not kept (the same release is not tried again by itself). */
  const orDrop = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      rmSync(next, { recursive: true, force: true });
      throw error;
    }
  };

  return {
    async plan(options, running) {
      const from = releaseOf(installed);
      if (!from) return { ok: false, reason: `${installed} is not the app's copy of the server (no release.json)` };
      const to = releaseOf(parts.from);
      if (!to) return { ok: false, reason: `${parts.from} carries no server release` };
      // The release the owner confirmed; the app may have been replaced since.
      if (options.ref && options.ref !== to.id) return { ok: false, reason: `the app now carries ${to.id}, not ${options.ref}; check for updates again` };
      // Another copy than the one in place runs: an update stopped after its switch (`previous` holds the running one).
      // Servers from before release ids report a commit, not `version+build`: those go by the copy in place.
      const id = running ? /^(.+)\+(\d+)$/.exec(running) : null;
      const runningRelease: Release | undefined = id ? { version: id[1]!, build: Number(id[2]) } : undefined;
      if (running && runningRelease && running !== from.id) {
        const refused = notNewer(to, runningRelease, running);
        if (refused) return refused;
        // The copy in place is the target: restart onto it, with the running one to go back to.
        if (to.id === from.id && releaseOf(previous)?.id === running) {
          return { ok: true, plan: { from: running, to: from.id, installed: from.id, source: appOf(parts.from), commits: [] } };
        }
        // Switching now would replace `previous`, the copy that runs, or have none to go back to.
        return {
          ok: false,
          reason: `the server runs ${running}, not the copy in place (${from.id}); restart the server (it starts ${from.id}), then update`,
        };
      }
      const refused = notNewer(to, from, from.id);
      if (refused) return refused;
      const target = compareReleases(to, from) === 0 ? from.id : to.id;
      return { ok: true, plan: { from: from.id, to: target, source: appOf(parts.from), commits: [] } };
    },
    prepare: (plan: UpdatePlan) =>
      plan.installed === plan.to
        ? [{ name: "smoke", run: async () => void (await parts.smoke(nodeOf(installed), serverDir(installed), plan.to)) }]
        : [
            { name: "verify", run: verify },
            {
              name: "copy",
              run: () =>
                orDrop(async () => {
                  rmSync(next, { recursive: true, force: true });
                  await run("/usr/bin/ditto", [parts.from, next], { timeoutMs: 10 * 60_000 });
                  // Copied out of a downloaded app: the quarantine flag would stop launchd from running it.
                  await run("/usr/bin/xattr", ["-dr", "com.apple.quarantine", next]).catch(() => undefined);
                  await run("codesign", ["--verify", "--deep", "--strict", next]);
                  if (releaseOf(next)?.id !== plan.to) throw new Error(`the copy at ${next} is not ${plan.to}`);
                  return next;
                }),
            },
            { name: "smoke", run: () => orDrop(async () => void (await parts.smoke(nodeOf(next), serverDir(next), plan.to))) },
          ],
    // The copy stays for the switch; the next run's copy step replaces a leftover.
    discard: async () => undefined,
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
      if (plan.installed === plan.to) return;
      rmSync(previous, { recursive: true, force: true });
      renameSync(installed, previous);
      try {
        renameSync(next, installed);
      } catch (error) {
        renameSync(previous, installed);
        throw error;
      }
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
