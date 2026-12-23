// Releases from the app, for a server the app installed (apps/desktop/electron/server-install.ts): the target is
// the copy of the server inside a newer Gooko.app (`Contents/Helpers/Gooko Server.app`). It is checked against the
// running one's signature, copied beside it (`Gooko Server.app.next`) and boot-tested from there; the switch is two
// renames (the running copy becomes `Gooko Server.app.previous`), and the way back is the reverse. The updater runs
// from the newer app's copy, never from the one it replaces. A run that stopped after its switch leaves the target in
// place while the old copy still runs: the next run boot-tests that copy and restarts onto it, nothing to move.
import { readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { sideBySide } from "./copies.ts";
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

/** Where the app copy lives, for the report: `/Applications/Gooko.app` rather than its helper inside. */
const appOf = (helper: string) => (/\.app\/Contents\/Helpers\/[^/]+\.app\/?$/.test(helper) ? dirname(dirname(dirname(helper))) : helper);

export function appSource(parts: AppSourceParts): ReleaseSource {
  const { installed, run } = parts;
  const copies = sideBySide({ installed, target: "the app's server", serverDir });
  const { next } = copies;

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

  return {
    async plan(options, running) {
      const to = copies.releaseOf(parts.from);
      if (!to) return { ok: false, reason: `${parts.from} carries no server release` };
      // The release the owner confirmed; the app may have been replaced since.
      if (options.ref && options.ref !== to.id) return { ok: false, reason: `the app now carries ${to.id}, not ${options.ref}; check for updates again` };
      return copies.plan(to, running, appOf(parts.from));
    },
    prepare: (plan: UpdatePlan) =>
      plan.installed === plan.to
        ? [{ name: "smoke", run: async () => void (await parts.smoke(nodeOf(installed), serverDir(installed), plan.to)) }]
        : [
            { name: "verify", run: verify },
            {
              name: "copy",
              run: () =>
                copies.orDrop(async () => {
                  rmSync(next, { recursive: true, force: true });
                  await run("/usr/bin/ditto", [parts.from, next], { timeoutMs: 10 * 60_000 });
                  // Copied out of a downloaded app: the quarantine flag would stop launchd from running it.
                  await run("/usr/bin/xattr", ["-dr", "com.apple.quarantine", next]).catch(() => undefined);
                  await run("codesign", ["--verify", "--deep", "--strict", next]);
                  if (copies.releaseOf(next)?.id !== plan.to) throw new Error(`the copy at ${next} is not ${plan.to}`);
                  return next;
                }),
            },
            { name: "smoke", run: () => copies.orDrop(async () => void (await parts.smoke(nodeOf(next), serverDir(next), plan.to))) },
          ],
    // The copy stays for the switch; the next run's copy step replaces a leftover.
    discard: async () => undefined,
    unchanged: copies.unchanged,
    switchTo: copies.switchTo,
    switchBack: copies.switchBack,
  };
}
