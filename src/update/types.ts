// The update engine's vocabulary: what a run records (the durable report) and what the engine needs from the
// machine (where releases come from, the service manager, the live server, a clock), so tests can run it with fakes.

export type UpdateStatus =
  | "running"
  /** Nothing to do: the running server already is the target. */
  | "up_to_date"
  | "succeeded"
  /** Ended before the switch (or the switch was undone without a restart): the old version never stopped serving. */
  | "failed"
  /** The new version did not come up healthy; the previous one is running again. */
  | "rolled_back"
  /** The rollback did not verify either: needs a person. */
  | "rollback_failed"
  /** The updater died mid-run; found at the next start. */
  | "interrupted"
  /** A newer update took its place before it changed anything. */
  | "superseded";

export type UpdateStepName =
  | "preflight"
  /** A checkout's: the target in a worktree, its install and `pnpm check`. */
  | "worktree"
  | "install"
  | "check"
  /** The app's copy: the new one's signature, and its copy beside the live one. */
  | "verify"
  | "copy"
  | "smoke"
  | "wait_idle"
  | "backup"
  | "switch"
  | "restart"
  | "health"
  | "rollback"
  | "rollback_health";

export interface UpdateStep {
  readonly name: UpdateStepName;
  readonly startedAt: number;
  endedAt?: number;
  ok?: boolean;
  error?: string;
  detail?: string;
}

export interface UpdateCommit {
  readonly sha: string;
  readonly subject: string;
}

/** Who asked: the outcome notice goes back to the conversation that requested it. */
export interface UpdateRequester {
  readonly kind: "cli" | "app" | "agent";
  readonly conversation?: string;
}

export interface UpdateReport {
  readonly id: string;
  status: UpdateStatus;
  /** The step in progress (or the last one reached). */
  step?: UpdateStepName;
  readonly startedAt: number;
  finishedAt?: number;
  readonly pid: number;
  readonly force: boolean;
  readonly requester: UpdateRequester;
  from?: string;
  to?: string;
  /** Where the install was when the run began, when that was not `from` (the plan's `installed`). */
  installed?: string;
  branch?: string;
  /** What the target was resolved from, e.g. `origin/main` or a commit given with --ref. */
  source?: string;
  commits: UpdateCommit[];
  steps: UpdateStep[];
  /** While waiting for idle: what is still in flight. */
  waiting?: string[];
  /** When waiting for idle ends anyway (epoch ms): from then on it holds as with `force`. */
  deadline?: number;
  dbBackup?: string;
  /** Set once the live checkout has moved, so an interrupted run says which commit to expect. */
  switched?: boolean;
  error?: string;
  /** The server has told the requesting conversation how the run ended. */
  noticed?: boolean;
}

/**
 * `from` and `to` are release ids (src/release.ts): commits for a checkout, `version+build` for the app's copy. `from` is
 * the release the live server runs (what a rollback goes back to); without a running server, the install's.
 */
export interface UpdatePlan {
  readonly from: string;
  readonly to: string;
  /**
   * Where the install is, when not at `from`: ahead of the running server, moved without a restart (a `git pull` in the
   * checkout, or an update that stopped after its switch). The run validates the target and restarts onto it as usual.
   */
  readonly installed?: string;
  readonly branch?: string;
  /** What the target came from: `origin/main`, a commit, or the app whose copy it is. */
  readonly source: string;
  /**
   * The target is a newer release on another line: the checkout is on an older release's tag (a fix made on a
   * release/ branch) that the target does not contain, so the switch moves the branch there instead of fast-forwarding.
   */
  readonly jump?: true;
  readonly commits: UpdateCommit[];
  /** A checkout's: those of `commits` that change what the server runs. The apps live in the same repository. */
  readonly serverCommits?: readonly UpdateCommit[];
  /** A checkout's: the version of `to`, whose id is a commit. */
  readonly toVersion?: string;
}

export type PlanResult = { readonly ok: true; readonly plan: UpdatePlan } | { readonly ok: false; readonly reason: string };

/** What the live server says about itself on its loopback control endpoint. */
export interface LiveStatus {
  readonly pid: number;
  readonly commit?: string;
  /** The release id (src/release.ts): the commit for a checkout, `version+build` for the app's copy. Servers from
   * before it report only `commit`, which for a checkout is the same. */
  readonly release?: string;
  readonly startedAt: number;
  /** What is in flight right now (turns, setups, routine runs), in the owner's words. */
  readonly waiting: readonly string[];
  /** The id of the update run that holds new work off, if any. */
  readonly heldBy?: string;
}

export interface GitPort {
  head(): Promise<string>;
  /** The checked-out branch, or undefined when HEAD is detached. */
  branch(): Promise<string | undefined>;
  /** Tracked files with local changes. */
  dirty(): Promise<string[]>;
  /** `remote/branch` the branch tracks. */
  upstream(branch: string): Promise<{ remote: string; branch: string } | undefined>;
  fetch(remote: string, branch: string): Promise<void>;
  /** Fetches one tag (and no other) from `remote`; a tag already here is not moved. Throws when it has none. */
  fetchTag(remote: string, tag: string): Promise<void>;
  resolve(ref: string): Promise<string | undefined>;
  isAncestor(ancestor: string, descendant: string): Promise<boolean>;
  /** The tags on `sha`. */
  tagsAt(sha: string): Promise<string[]>;
  /** The commits after `from` up to `to`, the newest first; only those that touch `paths`, when given. */
  log(from: string, to: string, paths?: readonly string[]): Promise<UpdateCommit[]>;
  /** The version in the `package.json` of `sha`. */
  versionAt(sha: string): Promise<string | undefined>;
  addWorktree(dir: string, sha: string): Promise<void>;
  removeWorktree(dir: string): Promise<void>;
  fastForward(sha: string): Promise<void>;
  /** Moves the branch back; refuses to discard local changes. */
  resetTo(sha: string): Promise<void>;
}

/** A step of preparing the target beside the live install (named in the report). */
export interface PrepareStep {
  readonly name: UpdateStepName;
  run(): Promise<string | undefined>;
}

/**
 * Where releases come from and how the live install moves between them: a git checkout (src/update/git-source.ts)
 * or the copy of the server inside the app (src/update/app-source.ts). The engine does the rest.
 */
export interface ReleaseSource {
  /** `running`: the release the live server reports, which the update moves on from; undefined when none runs. */
  plan(options: Pick<UpdateOptions, "ref" | "remote" | "branch">, running?: string): Promise<PlanResult>;
  /** Validates the target beside the live install, which keeps serving; a failing step ends the run. */
  prepare(plan: UpdatePlan): readonly PrepareStep[];
  /** After preparing, whatever the outcome: what only validation needed. */
  discard(plan: UpdatePlan): Promise<void>;
  /** Throws when the live install changed since the plan (someone moved it meanwhile). */
  unchanged(plan: UpdatePlan): Promise<void>;
  /** Moves the live install to the target (the old server still runs, held, until the restart). */
  switchTo(plan: UpdatePlan): Promise<void>;
  /** Puts the live install back to `from`, the release that ran. */
  switchBack(plan: UpdatePlan): Promise<void>;
}

export interface UpdatePorts {
  readonly clock: { now(): number; sleep(ms: number): Promise<void> };
  readonly source: ReleaseSource;
  readonly db: {
    backup(runId: string): Promise<string>;
    /** Where the failed release's database is kept, when the rollback put this run's backup back in its place. */
    putAside(runId: string): Promise<string | undefined>;
    prune(): Promise<void>;
  };
  readonly live: {
    /** The running server, or undefined when none runs. Throws when one runs but does not answer. */
    status(): Promise<LiveStatus | undefined>;
    /** Stops new work if nothing is in flight (or anyway with `force`); answers what it still waits for. */
    hold(runId: string, force: boolean): Promise<{ held: boolean; waiting: readonly string[] }>;
    release(runId: string): Promise<void>;
  };
  readonly service: {
    /** Why the service cannot be restarted from here, if it cannot. */
    unavailable(): Promise<string | undefined>;
    restart(): Promise<void>;
  };
  readonly reports: { save(report: UpdateReport): void };
  /** One update at a time: the release function, or undefined when another run holds the lock. */
  lock(): (() => void) | undefined;
  log(line: string): void;
}

export interface UpdateOptions {
  readonly id: string;
  readonly force?: boolean;
  /** A commit to update to instead of the tracked branch's tip. */
  readonly ref?: string;
  readonly requester?: UpdateRequester;
  /** Overrides of the tracked remote and branch (settings); default: the checkout's upstream. */
  readonly remote?: string;
  readonly branch?: string;
  readonly healthTimeoutMs?: number;
  readonly pollMs?: number;
  /** When to stop waiting for idle and hold anyway (epoch ms). */
  readonly deadline?: number;
  /** Asked to stop (a newer update, `by`): honoured only before the hold, while nothing has changed. */
  readonly stopped?: () => { readonly by?: string } | undefined;
}
