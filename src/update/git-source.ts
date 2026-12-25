// Releases from git, for a server run from a checkout (scripts/launchd.sh): the target is the tracked branch's tip
// (or a commit or release tag given with --ref), validated in a worktree beside the live checkout (install, `pnpm check`, a boot
// smoke test on copied state); the switch fast-forwards the live checkout and installs, the way back resets it.
// A run moves on from the commit the server runs, which is the checkout's own unless the checkout was moved without a
// restart (a `git pull`, or an update that stopped after its switch): then it is validated and restarted onto as well.
import { compareVersions, releaseOfTag } from "../shared/version.ts";
import type { GitPort, PlanResult, ReleaseSource, UpdateOptions, UpdatePlan } from "./types.ts";

export interface GitSourceParts {
  readonly git: GitPort;
  readonly pnpm: {
    /** `pnpm install --frozen-lockfile` in `dir`; undefined: the live checkout. */
    install(dir?: string): Promise<void>;
    check(dir: string): Promise<void>;
  };
  /** Boots the checkout in `dir` against a copy of the state and waits until it reports ready as `sha`. */
  smoke(dir: string, sha: string): Promise<void>;
  /** Where the candidate of `sha` is checked out for validation. */
  candidateDir(sha: string): string;
}

/**
 * What the server runs, of the repository: its code and what it ships (as `SERVER_PARTS` in
 * apps/desktop/scripts/server-bundle.mjs) and its dependencies. `package.json` is not here: every release changes its
 * version, and a dependency changes the lockfile too.
 */
const SERVER_PATHS = [
  "src",
  "extensions",
  "skills",
  "templates",
  "pnpm-lock.yaml",
  // Only the apps read these.
  ":(exclude)src/shared/changed-rows.ts",
  ":(exclude)src/shared/file-icons.json",
  ":(exclude)src/shared/integration-brand.ts",
];

const short = (sha: string) => sha.slice(0, 9);

/** What an update would do, without doing it: `update --check`. `running`: the commit the live server reports. */
export async function planUpdate(
  ports: Pick<GitSourceParts, "git">,
  options: Pick<UpdateOptions, "ref" | "remote" | "branch"> = {},
  running?: string,
): Promise<PlanResult> {
  const { git } = ports;
  const head = await git.head();
  const branch = await git.branch();
  if (!branch) return { ok: false, reason: "the install's checkout is not on a branch (detached HEAD), so it cannot fast-forward" };
  let source: string;
  let to: string | undefined;
  if (options.ref) {
    source = options.ref;
    to = await git.resolve(options.ref);
    if (!to) {
      // A commit that is not here yet: fetch the tracked branch once and look again; then a release's tag of that name.
      const tracked = await trackedBranch(ports, branch, options);
      if (tracked) await git.fetch(tracked.remote, tracked.branch);
      to = await git.resolve(options.ref);
      if (!to && tracked) {
        // Named in full (`refs/tags/v0.2.0`) or by its name: the tag is the name.
        await git.fetchTag(tracked.remote, options.ref.replace(/^refs\/tags\//, "")).catch(() => undefined);
        to = await git.resolve(options.ref);
      }
    }
    if (!to) return { ok: false, reason: `unknown commit: ${options.ref}` };
  } else {
    const tracked = await trackedBranch(ports, branch, options);
    if (!tracked) return { ok: false, reason: `branch ${branch} tracks no remote branch; set one (git branch --set-upstream-to) or pass --ref` };
    await git.fetch(tracked.remote, tracked.branch);
    source = `${tracked.remote}/${tracked.branch}`;
    to = await git.resolve(source);
    if (!to) return { ok: false, reason: `${source} does not exist` };
  }
  let jump = false;
  if (to !== head && !(await git.isAncestor(head, to))) {
    jump = options.ref !== undefined && (await newerReleaseLine(git, head, options.ref));
    if (!jump) {
      return {
        ok: false,
        reason: `${branch} (${short(head)}) cannot fast-forward to ${source} (${short(to)}): the checkout has commits the target lacks`,
      };
    }
  }
  const dirty = await git.dirty();
  if (dirty.length > 0) {
    const shown = dirty.slice(0, 5).join(", ");
    return { ok: false, reason: `the install's checkout has local changes (${shown}${dirty.length > 5 ? `, and ${dirty.length - 5} more` : ""})` };
  }
  // The server may run another commit than the checkout holds: the run then goes on from the one that runs, which a
  // rollback puts back. A server that does not report a commit (or none runs) goes by the checkout.
  let from = head;
  if (running && running !== head && /^[0-9a-f]{40}$/.test(running)) {
    if (running !== to && !(await git.isAncestor(running, to))) {
      return { ok: false, reason: `the server runs ${short(running)}, which ${source} (${short(to)}) does not contain; the checkout is at ${short(head)}` };
    }
    from = running;
  }
  const plan = { from, to, ...(head !== from ? { installed: head } : {}), branch, source, ...(jump ? { jump: true as const } : {}) };
  if (to === from) return { ok: true, plan: { ...plan, commits: [] } };
  const [commits, serverCommits, toVersion] = await Promise.all([git.log(from, to), git.log(from, to, SERVER_PATHS), git.versionAt(to)]);
  return { ok: true, plan: { ...plan, commits, serverCommits, ...(toVersion ? { toVersion } : {}) } };
}

/**
 * Whether `ref`, a release's tag, is newer than a release whose tag is on `head`: the checkout is exactly a release
 * (a fix made on a release/ branch, which main's next release does not contain), and nothing of its own is lost by
 * moving the branch to the newer one. Versions only: the releases before the workflow are tagged with their build.
 */
async function newerReleaseLine(git: GitPort, head: string, ref: string): Promise<boolean> {
  const target = releaseOfTag(ref);
  if (!target) return false;
  return (await git.tagsAt(head)).some((tag) => {
    const here = releaseOfTag(tag);
    return here !== undefined && compareVersions(target.version, here.version) === 1;
  });
}

async function trackedBranch(ports: Pick<GitSourceParts, "git">, branch: string, options: Pick<UpdateOptions, "remote" | "branch">) {
  const upstream = await ports.git.upstream(branch);
  const remote = options.remote ?? upstream?.remote;
  const tracked = options.branch ?? upstream?.branch;
  return remote && tracked ? { remote, branch: tracked } : undefined;
}

export function gitSource(parts: GitSourceParts): ReleaseSource {
  const { git, pnpm } = parts;
  const candidate = (plan: UpdatePlan) => parts.candidateDir(plan.to);
  return {
    plan: (options, running) => planUpdate(parts, options, running),
    prepare: (plan) => [
      { name: "worktree", run: async () => void (await git.addWorktree(candidate(plan), plan.to)) },
      { name: "install", run: async () => void (await pnpm.install(candidate(plan))) },
      { name: "check", run: async () => void (await pnpm.check(candidate(plan))) },
      { name: "smoke", run: async () => void (await parts.smoke(candidate(plan), plan.to)) },
    ],
    discard: (plan) => git.removeWorktree(candidate(plan)),
    async unchanged(plan) {
      // The checkout may have changed while the candidate was being validated.
      if ((await git.head()) !== (plan.installed ?? plan.from)) throw new Error("the install's checkout moved during the update");
      const dirty = await git.dirty();
      if (dirty.length > 0) throw new Error(`the install's checkout got local changes during the update (${dirty.slice(0, 5).join(", ")})`);
    },
    async switchTo(plan) {
      // Already there when the checkout was moved by hand: the install that step skipped is what matters. From a
      // release's fix to a newer release on main, the branch moves (reset --keep: the checkout is clean, checked).
      if (plan.jump) await git.resetTo(plan.to);
      else await git.fastForward(plan.to);
      await pnpm.install();
    },
    async switchBack(plan) {
      await git.resetTo(plan.from);
      await pnpm.install();
    },
  };
}
