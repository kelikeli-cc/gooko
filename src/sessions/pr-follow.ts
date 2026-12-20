// PR follow-up: looks at the open PRs of the sessions their person chose to follow every few minutes and wakes such a
// session (one prompt, system sender) when its PR has a round of feedback worth a turn: a failing check, a conflict,
// people's reviews and comments, or review threads. Rules only (src/projects/pr-watch.ts); what a project adds lives in
// its project.json `prFollow`.
//
// Opt-in: a follow-up acts on GitHub in the person's name, so nothing is followed until it is turned on for that PR
// (`approved`), by the agent's `follow_pr` (when the person asked for it) or by the switch in the apps. A session that is
// not followed is never looked for a PR here and never woken; only a PR its badge already shows as open is read now
// and then, so its badge (and what reads it: a merged PR makes the task ready to close, the session is put away) stays
// true (`refreshBadges`). Following ends with `unfollow_pr`, the switch, or the PR being merged or closed.
//
// A wake-up costs a whole turn, and after the provider's prompt cache expired (minutes) it re-reads the session's
// context at full price. So rounds are batched (checks done, people quiet), several PRs of one session go in one
// prompt, a session is woken at most once per MIN_GAP_MS and MAX_WAKES_PER_DAY times a day, and a round that becomes
// ready while the session runs is delivered right after it settles, while its cache is still warm.
import { randomBytes } from "node:crypto";
import { access } from "node:fs/promises";
import type { BackgroundClaim, BackgroundSource } from "../background/source.ts";
import type { ConversationHost } from "../conversations.ts";
import { prSummaryFromInfo } from "../gooko/helpers.ts";
import { type GookoHome, toolEnv } from "../home.ts";
import { fetchPrSnapshot, fetchPrSnapshotsBatch, type PrSnapshot } from "../projects/pr-snapshot.ts";
import {
  assessPr,
  botsOnly,
  checksVerdict,
  currentKeys,
  describeFeedback,
  MAX_BOT_ROUNDS,
  type PrFeedback,
  type PrFollowRules,
  type PrSeen,
  pruneSeen,
  rememberKeys,
  wakeMessage,
} from "../projects/pr-watch.ts";
import { fetchPrByUrl, fetchPrInfo, loadProjects, worktreeBranches } from "../projects.ts";
import type { ConversationPrSummary, InputDetails, PrInfo } from "../protocol.ts";
import type { ConversationRow, Store } from "../store.ts";
import { type AdoptedFolder, findPrCheckout, type PrFolder, prFolders, samePr } from "./pr-folders.ts";

/** Why a check failed, for the log: what `gh` said, not its command line (the GraphQL query fills the first lines). */
const why = (error: unknown) => {
  const failed = error as { stderr?: unknown; killed?: boolean; signal?: string | null; code?: unknown; cmd?: unknown } | null;
  if (typeof failed?.stderr === "string" && failed.stderr.trim()) return failed.stderr.trim().slice(0, 300);
  // Killed (the timeout) or silent: how it ended, still without the command line.
  if (typeof failed?.cmd === "string")
    return `${failed.cmd.split(" ").slice(0, 3).join(" ")} ${failed.killed ? "timed out" : "failed"} (${failed.signal ?? `exit ${String(failed.code)}`})`;
  return String(error).slice(0, 300);
};

export const TICK_MS = 3 * 60_000;
/** A followed session without a known open PR is asked for one this often (and after each of its turns). */
export const DISCOVER_MS = 15 * 60_000;
export const MIN_GAP_MS = 15 * 60_000;
/** An unfollowed session's open PR badge is read again at most this often (`refreshBadges`). */
export const BADGE_REFRESH_MS = 15 * 60_000;
export const MAX_WAKES_PER_DAY = 8;
/** After a turn ends: soon enough to find the provider's cache warm, late enough for a push to reach GitHub. */
const AFTER_SETTLE_MS = 20_000;
/** After the owner's own turn: they may still be reading or typing. */
export const AFTER_OWNER_MS = 2 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

export interface PendingPrRound {
  readonly id: string;
  readonly text: string;
  readonly details: Extract<InputDetails, { readonly kind: "pr_follow" }>;
  readonly commits: readonly { readonly url: string; readonly keys: readonly string[]; readonly botsOnly: boolean }[];
  readonly summary: string;
}

/** Per session, in the kv table: whether it is followed, what each PR's watcher has seen, wake timestamps, and two-phase round state. */
export interface PrFollowState {
  /**
   * Followed: its person turned it on (`follow_pr`, the apps' switch). Always written as true or false; a stored state
   * without it is from before following was opt-in and is upgraded once at start (`migrateLegacyStates`).
   */
  readonly on?: boolean;
  /** Before following was opt-in: the switch turned off. Read only by the upgrade, never written. */
  readonly off?: boolean;
  /**
   * The PRs its person chose to follow, by address: a follow-up acts on GitHub in their name, so a PR opened later in
   * another of the session's worktrees is asked about on its own (`follows`). Absent while following is on but there was
   * no PR to choose yet (the switch, before one was opened): the open PRs the next look finds are the ones chosen.
   */
  readonly approved?: readonly string[];
  /**
   * Chosen PRs whose branch is checked out outside the session's own folders (a worktree its agent made with git, the
   * repository's main checkout): where to look for them, by PR. Kept here, not in the session's folders, so archiving it
   * never takes such a worktree for one of Gooko's. Looked at only while following is on: turned off and on again with
   * the switch, the PR is found there again; one merged or closed is dropped.
   */
  readonly adopted?: readonly AdoptedFolder[];
  readonly prs: Readonly<Record<string, PrSeen>>;
  readonly wakes: readonly number[];
  readonly pendingRound?: PendingPrRound;
  readonly claimedRound?: PendingPrRound;
}

export interface PrFollowDeps {
  readonly home: GookoHome;
  readonly store: Store;
  readonly host: Pick<ConversationHost, "lastTurnActor">;
  /** The sidebar badge of a session's primary PR. */
  setPrSummary(id: string, pr: ConversationPrSummary | undefined): void;
  /** The badge as last set (the server's PR cache): which unfollowed sessions have an open PR to keep true. */
  readonly prSummary?: (id: string) => ConversationPrSummary | undefined;
  readonly snapshot?: (url: string, env: NodeJS.ProcessEnv) => Promise<PrSnapshot>;
  readonly findPr?: (cwd: string, branch: string, base: string | undefined, env: NodeJS.ProcessEnv) => Promise<PrInfo | undefined>;
  /** A PR by its address, for its branch (`fetchPrByUrl`). */
  readonly prByUrl?: (url: string, env: NodeJS.ProcessEnv) => Promise<PrInfo | undefined>;
  /** The checkouts of a repository on a branch (`worktreeBranches`). */
  readonly checkouts?: (repo: string) => Promise<readonly { readonly path: string; readonly branch: string }[]>;
  /** Notifies `BackgroundPump` when a PR feedback round is ready to be claimed for `conversationId`. */
  readonly onPoke?: (conversationId: string) => void;
  readonly now?: () => number;
}

interface Round {
  readonly url: string;
  readonly pr: PrSnapshot;
  readonly feedback: PrFeedback;
  readonly folder?: string;
}

/** What `follow` found: the open PRs now followed, or why nothing is. */
export type FollowResult =
  | { readonly following: true; readonly prs: readonly { readonly number: number; readonly url: string; readonly folder?: string }[] }
  | {
      readonly following: false;
      readonly reason: "no_open_pr" | "not_ready";
      readonly closed?: { readonly number: number; readonly url: string; readonly state: string };
    };

const stateKey = (id: string) => `pr-follow:${id}`;
/** A folder of a session in `#known`: by its branch too, as a PR chosen elsewhere may share the folder of another one. */
const folderKey = (id: string, folder: PrFolder) => `${id}\0${folder.path}\0${folder.branch}`;

/**
 * The PRs chosen (`approved`). A state from before PRs were chosen one by one followed the PRs it had looked at (`prs`);
 * undefined: none chosen yet, the next look chooses (see `approved`).
 */
export function chosenPrs(state: PrFollowState): readonly string[] | undefined {
  if (state.approved) return state.approved;
  const seen = Object.keys(state.prs);
  return seen.length ? seen : undefined;
}

/** Whether this PR is followed: following is on and its person chose it, or chose before there was one. */
export function followsPr(state: PrFollowState, url: string): boolean {
  if (state.on !== true) return false;
  const chosen = chosenPrs(state);
  return !chosen || chosen.some((one) => samePr(one, url));
}

export function loadFollowState(store: Store, id: string): PrFollowState {
  try {
    const raw = JSON.parse(store.kvGet(stateKey(id)) ?? "{}") as Partial<PrFollowState>;
    return { ...raw, prs: raw.prs ?? {}, wakes: raw.wakes ?? [] };
  } catch {
    return { prs: {}, wakes: [] };
  }
}

/** Stores a state with `on` spelled out, so no later read has to infer it. */
function writeFollowState(store: Store, id: string, state: PrFollowState): void {
  const { off: _legacy, ...rest } = state;
  store.kvSet(stateKey(id), JSON.stringify({ ...rest, on: rest.on === true }));
}

/**
 * Following became opt-in. A stored state without `on` is from before: its session was followed then unless it was
 * switched off (`off`), but only one that had looked at an open PR (the first look stores the PR in `prs`) had anything
 * under way. That one stays followed, now with `on: true`; every other becomes `on: false` and drops a round it held.
 * A state written since always carries `on`, so the rule meets each old state once.
 */
export function upgradedFollowState(state: PrFollowState): PrFollowState {
  const followed = !state.off && Object.keys(state.prs).length > 0;
  return followed ? { ...state, on: true } : { ...state, on: false, pendingRound: undefined };
}

/** Upgrades the stored states of these sessions that have no `on` yet (`upgradedFollowState`). */
export function migrateLegacyStates(store: Store, ids: readonly string[]): void {
  for (const id of ids) {
    const raw = store.kvGet(stateKey(id));
    if (!raw) continue;
    const state = loadFollowState(store, id);
    if (typeof state.on === "boolean") continue;
    writeFollowState(store, id, upgradedFollowState(state));
  }
}

export class PrFollower implements BackgroundSource {
  readonly intent = "pr_follow" as const;
  readonly #deps: PrFollowDeps;
  readonly #now: () => number;
  /** Per session folder (`<id>\0<path>`): its open PR, and when one was last looked for. */
  readonly #known = new Map<string, { url?: string; lookedAt: number }>();
  readonly #checking = new Set<string>();
  #scanning = false;
  #badgesAt = Number.NEGATIVE_INFINITY;
  readonly #timers = new Set<NodeJS.Timeout>();
  readonly #sessionTimers = new Map<string, NodeJS.Timeout>();
  #stopped = false;

  constructor(deps: PrFollowDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
  }

  start(): void {
    this.reconcileOnBoot();
    const tick = () => {
      void this.checkAll().catch((error) => console.error(`PR follow-up failed: ${why(error)}`));
      void this.refreshBadges().catch((error) => console.error(`PR badge refresh failed: ${why(error)}`));
    };
    const interval = setInterval(tick, TICK_MS);
    const first = setTimeout(tick, 60_000);
    interval.unref();
    first.unref();
    this.#timers.add(interval).add(first);
  }

  /** Replaces any pending per-session check timer so rapid settles never stack duplicate GitHub fetches. */
  #scheduleSessionTimer(id: string, delayMs: number, fn: () => void): void {
    const prev = this.#sessionTimers.get(id);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      if (this.#sessionTimers.get(id) === timer) this.#sessionTimers.delete(id);
      fn();
    }, delayMs);
    timer.unref();
    this.#sessionTimers.set(id, timer);
  }

  stop(): void {
    this.#stopped = true;
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers.clear();
    for (const timer of this.#sessionTimers.values()) clearTimeout(timer);
    this.#sessionTimers.clear();
  }

  /** Whether the session's PR is followed (its person turned it on and it has not ended). */
  enabled(id: string): boolean {
    return loadFollowState(this.#deps.store, id).on === true;
  }

  /** Whether the session follows this PR (`followsPr`); without one, whether it follows any. */
  follows(id: string, url?: string): boolean {
    const state = loadFollowState(this.#deps.store, id);
    return url ? followsPr(state, url) : state.on === true;
  }

  /**
   * The switch (the apps, `unfollow_pr`), for the PR shown beside it (`pr`) or, without one, the session's own PR (its
   * badge). Turned on, the next look is a first look again: what is on the PR by then is not handed over, only what
   * comes after. Turned on while another PR of the session is followed, this one is followed too. Turned off for one of
   * several PRs followed, only that one stops; otherwise following ends, and a round not yet sent is dropped.
   */
  setEnabled(id: string, enabled: boolean, pr?: string): void {
    const state = loadFollowState(this.#deps.store, id);
    const chosen = chosenPrs(state);
    if (state.on === true && pr && chosen) {
      const others = chosen.filter((one) => !samePr(one, pr));
      // What it had seen of this PR is forgotten either way: turned on (again), its next look is a first look.
      const prs = Object.fromEntries(Object.entries(state.prs).filter(([url]) => !samePr(url, pr)));
      if (enabled && others.length === chosen.length) {
        writeFollowState(this.#deps.store, id, { ...state, approved: [...chosen, pr], prs });
        this.#lookAgain(id);
      }
      // Its round may hold this PR's feedback: dropped, the next look queues the others' again.
      if (!enabled && others.length && others.length < chosen.length)
        writeFollowState(this.#deps.store, id, {
          ...state,
          approved: others,
          adopted: state.adopted?.filter((one) => !samePr(one.url, pr)),
          prs,
          pendingRound: undefined,
        });
      if (enabled || others.length) return;
    }
    if (enabled === (state.on === true)) return;
    if (enabled) {
      const badge = this.#deps.prSummary?.(id);
      const shown = pr ?? (badge?.state === "OPEN" ? badge.url : undefined);
      writeFollowState(this.#deps.store, id, {
        ...state,
        on: true,
        approved: shown ? [shown] : undefined,
        adopted: state.adopted?.filter((one) => shown && samePr(one.url, shown)),
        prs: {},
        pendingRound: undefined,
      });
      this.#lookAgain(id);
      return;
    }
    writeFollowState(this.#deps.store, id, { ...state, on: false, approved: undefined, pendingRound: undefined });
    for (const key of this.#known.keys()) if (key.startsWith(`${id}\0`)) this.#known.delete(key);
  }

  /**
   * A PR was just chosen: the session's folders without a known PR, or known by one not followed (it may have been
   * merged since, and a new one opened there), are looked at again on the next look.
   */
  #lookAgain(id: string): void {
    const state = loadFollowState(this.#deps.store, id);
    for (const [key, known] of this.#known) if (key.startsWith(`${id}\0`) && (!known.url || !followsPr(state, known.url))) this.#known.delete(key);
  }

  /**
   * `follow_pr`: turns following on for the session's open PR (`pr`, the one its person said yes to; without it, every
   * open one), looked up now, and takes the first look right away so what is on the PR already is not handed over later.
   * A PR named that none of the session's folders is on is looked for where its branch is checked out in the session's
   * repositories (`findPrCheckout`). Without an open PR nothing changes.
   */
  async follow(id: string, pr?: string): Promise<FollowResult> {
    const row = this.#deps.store.conversation(id);
    if (row?.kind !== "session" || row.status !== "ready") return { following: false, reason: "not_ready" };
    const projects = loadProjects(this.#deps.home);
    const project = row.project ? projects.find((p) => p.id === row.project) : undefined;
    const env = { ...process.env, ...toolEnv(this.#deps.home) };
    // Fresh: a PR opened a moment ago may not be in fetchPrInfo's short cache yet.
    const find = this.#deps.findPr ?? ((cwd, branch, base, toolsEnv) => fetchPrInfo(cwd, branch, base, toolsEnv, undefined, true));
    const folders = prFolders(row, project, loadFollowState(this.#deps.store, id));
    const open: { number: number; url: string; folder: PrFolder }[] = [];
    let closed: { number: number; url: string; state: string } | undefined;
    for (const folder of folders) {
      const found = await find(folder.path, folder.branch, folder.base, env).catch(() => undefined);
      if (found?.state === "OPEN") open.push({ number: found.number, url: found.url, folder });
      // Named: only that one's state is news.
      else if (found && (!pr || samePr(found.url, pr))) closed ??= { number: found.number, url: found.url, state: found.state };
    }
    // Named: that PR alone, so another open one its person was asked about (and declined) is not taken along.
    let picked = pr ? open.filter((one) => samePr(one.url, pr)) : open;
    let adopted: AdoptedFolder | undefined;
    if (pr && !picked.length) {
      const found = await findPrCheckout(row, pr, folders, env, {
        prByUrl: this.#deps.prByUrl ?? fetchPrByUrl,
        find,
        checkouts: this.#deps.checkouts ?? worktreeBranches,
      });
      if (found?.folder) {
        adopted = found.folder;
        const { url: _url, ...where } = found.folder;
        const folder: PrFolder = { ...where, primary: !folders.some((one) => one.primary) };
        folders.push(folder);
        picked = [{ number: found.number, url: found.folder.url, folder }];
        open.push(...picked);
      } else if (found?.closed) closed = found.closed;
    }
    if (!picked.length) return { following: false, reason: "no_open_pr", ...(closed ? { closed } : {}) };
    // Its person said yes to these, with those chosen before; one added starts from a first look.
    const state = loadFollowState(this.#deps.store, id);
    const before = state.on === true ? (chosenPrs(state) ?? []) : [];
    const added = picked.map((one) => one.url).filter((url) => !before.some((one) => samePr(one, url)));
    const prs = state.on === true ? Object.fromEntries(Object.entries(state.prs).filter(([url]) => !added.some((one) => samePr(one, url)))) : {};
    const kept = state.on === true ? (state.adopted ?? []).filter((one) => !adopted || !samePr(one.url, adopted.url)) : [];
    const allAdopted = adopted ? [...kept, adopted] : kept;
    writeFollowState(this.#deps.store, id, {
      ...state,
      on: true,
      approved: [...before, ...added],
      adopted: allAdopted.length ? allAdopted : undefined,
      prs,
      ...(state.on === true ? {} : { pendingRound: undefined }),
    });
    const now = this.#now();
    for (const folder of folders) {
      const url = open.find((one) => one.folder === folder)?.url;
      this.#known.set(folderKey(id, folder), { lookedAt: now, ...(url ? { url } : {}) });
    }
    const fresh = this.#deps.store.conversation(id);
    if (fresh) await this.checkSession(fresh, projects).catch((error) => console.error(`PR follow-up of ${id} failed: ${why(error)}`));
    return {
      following: true,
      prs: picked.map((one) => ({ number: one.number, url: one.url, ...(folders.length > 1 ? { folder: one.folder.name } : {}) })),
    };
  }

  /** Teardown hook on session archival: clears any pending/claimed round and scheduled GitHub check. */
  clearConversation(id: string): void {
    const timer = this.#sessionTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.#sessionTimers.delete(id);
    }
    const state = loadFollowState(this.#deps.store, id);
    if (state.pendingRound || state.claimedRound) {
      this.#save(id, { ...state, pendingRound: undefined, claimedRound: undefined });
    }
  }

  /** Event #4 (boot reconciliation): upgrades states from before opt-in, commits already-persisted claimed rounds and releases unpersisted ones. */
  reconcileOnBoot(): void {
    const sessions = this.#deps.store.listActiveConversations().filter((row) => row.kind === "session");
    migrateLegacyStates(
      this.#deps.store,
      sessions.map((row) => row.id),
    );
    for (const row of sessions) {
      const state = loadFollowState(this.#deps.store, row.id);
      if (!state.claimedRound) continue;
      const persisted = this.#deps.store.persistedBackgroundIds(row.id, "gooko-pr-follow");
      if (persisted.has(state.claimedRound.id)) {
        this.delivered(row.id, [state.claimedRound.id]);
      } else {
        this.release(row.id, [state.claimedRound.id]);
      }
    }
  }

  #throttleDelayMs(id: string, state: PrFollowState): number | null {
    if (this.#stopped || !state.pendingRound || state.claimedRound || state.on !== true) return null;
    const row = this.#deps.store.conversation(id);
    if (row?.kind !== "session" || row.status !== "ready" || this.#deps.store.hasFirstMessage(id)) return null;
    const now = this.#now();
    const wakes = state.wakes.filter((at) => now - at < DAY_MS);
    if (wakes.length >= MAX_WAKES_PER_DAY) return null;
    const gapWait = Math.max(0, (wakes.at(-1) ?? 0) + MIN_GAP_MS - now);
    const ownerTurn = this.#deps.host.lastTurnActor(id)?.kind === "owner";
    const quietFor = now - (row.lastActivityAt ?? 0);
    const ownerWait = ownerTurn && quietFor >= 0 && quietFor < AFTER_OWNER_MS ? AFTER_OWNER_MS - quietFor : 0;
    return Math.max(gapWait, ownerWait);
  }

  /** `BackgroundSource.pending`: true when a ready PR round exists and all business throttles (D20) allow waking. */
  pending(conversationId: string): boolean {
    return this.#throttleDelayMs(conversationId, loadFollowState(this.#deps.store, conversationId)) === 0;
  }

  /** `BackgroundSource.readyInMs`: remaining throttle delay (MIN_GAP_MS / AFTER_OWNER_MS) for a pending PR round. */
  readyInMs(conversationId: string): number | undefined {
    const delay = this.#throttleDelayMs(conversationId, loadFollowState(this.#deps.store, conversationId));
    return delay === null ? undefined : delay;
  }

  /** `BackgroundSource.claim`: moves `pendingRound` -> `claimedRound` and returns the custom message payload. */
  claim(conversationId: string): BackgroundClaim | undefined {
    const state = loadFollowState(this.#deps.store, conversationId);
    if (this.#throttleDelayMs(conversationId, state) !== 0 || !state.pendingRound) return undefined;
    const round = state.pendingRound;
    this.#save(conversationId, { ...state, pendingRound: undefined, claimedRound: round });
    return {
      intent: "pr_follow",
      customType: "gooko-pr-follow",
      content: round.text,
      display: true,
      commandDetails: round.details,
      ids: [round.id],
    };
  }

  /** `BackgroundSource.delivered`: commits seen PR feedback keys, botRounds, and daily wake count on entry persistence. */
  delivered(conversationId: string, ids: readonly string[]): void {
    const state = loadFollowState(this.#deps.store, conversationId);
    const matchedClaimed = state.claimedRound && ids.includes(state.claimedRound.id) ? state.claimedRound : undefined;
    const matchedPending = !matchedClaimed && state.pendingRound && ids.includes(state.pendingRound.id) ? state.pendingRound : undefined;
    const round = matchedClaimed ?? matchedPending;
    if (!round) return;
    const now = this.#now();
    const wakes = state.wakes.filter((at) => now - at < DAY_MS);
    const after: Record<string, PrSeen> = { ...state.prs };
    for (const commit of round.commits) {
      const seen = { ...rememberKeys(after[commit.url] ?? { ids: [] }, commit.keys), waitingSince: undefined };
      after[commit.url] = commit.botsOnly ? { ...seen, botRounds: (seen.botRounds ?? 0) + 1 } : seen;
    }
    this.#save(conversationId, {
      ...state,
      prs: after,
      wakes: [...wakes, now],
      ...(matchedClaimed ? { claimedRound: undefined } : {}),
      ...(matchedPending ? { pendingRound: undefined } : {}),
    });
    console.log(`${new Date().toISOString()} pr-follow woke ${conversationId} ${round.summary}`);
  }

  /** `BackgroundSource.release`: restores an unpersisted claimed round back to `pendingRound` without losing keys. */
  release(conversationId: string, ids: readonly string[]): void {
    const state = loadFollowState(this.#deps.store, conversationId);
    const round = state.claimedRound;
    if (!round || !ids.includes(round.id)) return;
    this.#save(conversationId, { ...state, pendingRound: state.pendingRound ?? round, claimedRound: undefined });
  }

  /** `BackgroundSource.pendingConversations`: active sessions holding an unclaimed pending PR round. */
  pendingConversations(): readonly string[] {
    const out: string[] = [];
    for (const row of this.#deps.store.listActiveConversations()) {
      if (row.kind !== "session" || row.status !== "ready") continue;
      const state = loadFollowState(this.#deps.store, row.id);
      if (state.pendingRound && !state.claimedRound && state.on === true) out.push(row.id);
    }
    return out;
  }

  /** A followed session's turn ended: its PR may be new, and a ready round goes in while the cache is warm. */
  settled(id: string): void {
    if (this.#stopped || !this.enabled(id)) return;
    const owner = this.#deps.host.lastTurnActor(id)?.kind === "owner";
    this.#scheduleSessionTimer(id, owner ? AFTER_OWNER_MS + AFTER_SETTLE_MS : AFTER_SETTLE_MS, () => {
      // A PR may have been opened in that turn: look again; known open ones stay known.
      for (const [key, known] of this.#known) if (key.startsWith(`${id}\0`) && !known.url) this.#known.delete(key);
      const row = this.#deps.store.conversation(id);
      if (row) void this.checkSession(row).catch((error) => console.error(`PR follow-up of ${id} failed: ${why(error)}`));
    });
  }

  async checkAll(): Promise<void> {
    // A scan slowed down by GitHub is not overlapped by the next tick.
    if (this.#scanning) return;
    this.#scanning = true;
    try {
      const projects = loadProjects(this.#deps.home);
      // Only followed sessions: one nobody chose to follow costs no `gh` call.
      const rows = this.#deps.store.listActiveConversations().filter((row) => row.kind === "session" && this.enabled(row.id));
      // Sessions archived or no longer followed since: their folders are forgotten.
      const active = new Set(rows.map((row) => row.id));
      for (const key of this.#known.keys()) if (!active.has(key.split("\0")[0]!)) this.#known.delete(key);
      // Pre-fetch all known open PR snapshots in ONE batched GraphQL call instead of N sequential `gh` processes.
      let prefetched: Map<string, PrSnapshot> | undefined;
      if (!this.#deps.snapshot) {
        const env = { ...process.env, ...toolEnv(this.#deps.home) };
        const urls: string[] = [];
        for (const row of rows) {
          if (row.status !== "ready") continue;
          const project = row.project ? projects.find((p) => p.id === row.project) : undefined;
          const state = loadFollowState(this.#deps.store, row.id);
          for (const folder of prFolders(row, project, state)) {
            const url = this.#known.get(folderKey(row.id, folder))?.url;
            if (url && followsPr(state, url)) urls.push(url);
          }
        }
        if (urls.length > 1) prefetched = await fetchPrSnapshotsBatch(urls, env);
      }
      for (const row of rows) {
        if (this.#stopped) return;
        // One session's failure (gh down, a folder gone) holds up no other.
        await this.checkSession(row, projects, prefetched).catch((error) => console.error(`PR follow-up of ${row.id} failed: ${why(error)}`));
      }
    } finally {
      this.#scanning = false;
    }
  }

  /**
   * Read-only, for sessions nobody follows: a badge that shows an open PR is read again (one batched query, at most
   * every BADGE_REFRESH_MS), so a PR merged or closed on GitHub shows as such. Only the badge changes: no PR is looked
   * for, nothing is stored here, nothing is queued or sent. A badge that is merged, closed or missing is never read.
   */
  async refreshBadges(): Promise<void> {
    const now = this.#now();
    if (this.#stopped || !this.#deps.prSummary || now - this.#badgesAt < BADGE_REFRESH_MS) return;
    this.#badgesAt = now;
    const open = new Map<string, string>();
    for (const row of this.#deps.store.listActiveConversations()) {
      if (row.kind !== "session" || row.status !== "ready" || this.enabled(row.id)) continue;
      const badge = this.#deps.prSummary(row.id);
      if (badge?.state === "OPEN") open.set(row.id, badge.url);
    }
    if (!open.size) return;
    const env = { ...process.env, ...toolEnv(this.#deps.home) };
    const read = this.#deps.snapshot;
    const snapshots = read
      ? new Map(
          await Promise.all([...new Set(open.values())].map(async (url) => [url, await read(url, env).catch(() => undefined)] as const)).then((pairs) =>
            pairs.filter((pair): pair is readonly [string, PrSnapshot] => Boolean(pair[1])),
          ),
        )
      : await fetchPrSnapshotsBatch([...open.values()], env);
    for (const [id, url] of open) {
      const pr = snapshots.get(url);
      // Followed, archived or changed meanwhile: that badge is someone else's to set now.
      if (!pr || this.enabled(id) || this.#deps.store.conversation(id)?.status !== "ready" || this.#deps.prSummary(id)?.url !== url) continue;
      this.#deps.setPrSummary(id, prSummary(pr));
    }
  }

  async checkSession(row: ConversationRow, projects = loadProjects(this.#deps.home), prefetched?: ReadonlyMap<string, PrSnapshot>): Promise<void> {
    if (row.kind !== "session" || row.status !== "ready" || this.#checking.has(row.id)) return;
    const { store } = this.#deps;
    if (!this.enabled(row.id)) return;
    this.#checking.add(row.id);
    try {
      const project = row.project ? projects.find((p) => p.id === row.project) : undefined;
      const rules: PrFollowRules = project?.prFollow ?? { ignoredChecks: [] };
      const env = { ...process.env, ...toolEnv(this.#deps.home) };
      const folders = prFolders(row, project, loadFollowState(store, row.id));
      // Perform all async GitHub fetches first; assess and persist against fresh state synchronously after all awaits
      // so concurrent `delivered()` commits cannot be clobbered by a stale `prs` snapshot.
      const fetched: { readonly folder: PrFolder; readonly key: string; readonly url: string; readonly pr: PrSnapshot }[] = [];
      /** Merged or closed PRs found by looking for one: with no chosen PR left open, following ends. */
      const endedUrls: string[] = [];
      /** Open PRs that could not be read this time: a chosen one still counts as open. */
      const unread: string[] = [];
      /** None chosen yet: the open PRs this look finds are (`approved`). */
      const choosing = chosenPrs(loadFollowState(store, row.id)) === undefined;
      for (const folder of folders) {
        const key = folderKey(row.id, folder);
        const found = await this.#openPr(key, folder, env, row.id);
        // A PR its person did not choose to follow is not assessed or woken for (it was asked about on its own); the
        // session's own one is still read for its badge.
        const chosen = (url: string) => choosing || followsPr(loadFollowState(store, row.id), url);
        if (found.ended) endedUrls.push(found.ended);
        const url = found.url;
        if (!url || (!chosen(url) && !folder.primary)) continue;
        // Checked out in two folders (chosen where it was, then checked out in one of the session's own): read once.
        if (fetched.some((one) => samePr(one.url, url))) continue;
        // One folder's PR that cannot be read holds up no other; it is looked for again next time.
        const pr =
          prefetched?.get(url) ??
          (await (this.#deps.snapshot ?? fetchPrSnapshot)(url, env).catch((error: unknown) => {
            console.error(`PR follow-up of ${row.id} could not read ${url}: ${why(error)}`);
            this.#known.delete(key);
            unread.push(url);
            return undefined;
          }));
        if (!pr) continue;
        // Archived while GitHub answered: its badge and state are gone and stay gone.
        if (store.conversation(row.id)?.status !== "ready") return;
        if (folder.primary) this.#deps.setPrSummary(row.id, prSummary(pr));
        if (chosen(url)) fetched.push({ folder, key, url, pr });
        // Not followed and merged or closed: its folder is looked at again for a new PR.
        else if (pr.state === "MERGED" || pr.state === "CLOSED") this.#known.set(key, { lookedAt: this.#now() });
      }
      const latest = loadFollowState(store, row.id);
      if (latest.on !== true) return;
      // Chosen meanwhile (`follow_pr`, the switch): only those; otherwise the PRs this look found open are the choice.
      const chosenNow = chosenPrs(latest);
      const found = chosenNow ? fetched.filter((one) => chosenNow.some((url) => samePr(url, one.url))) : fetched;
      const choice = chosenNow ?? found.filter((one) => one.pr.state !== "MERGED" && one.pr.state !== "CLOSED").map((one) => one.url);
      const prs: Record<string, PrSeen> = { ...latest.prs };
      const rounds: Round[] = [];
      const now = this.#now();
      let open = unread.some((url) => !chosenNow || chosenNow.some((one) => samePr(one, url)));
      for (const { key, url, pr } of found) {
        if (pr.state === "MERGED" || pr.state === "CLOSED") {
          this.#known.set(key, { lookedAt: now });
          endedUrls.push(url);
        }
      }
      // A chosen PR merged or closed is followed no longer; one chosen but not looked at yet (its PR just opened, or not
      // found yet) still is.
      const isEnded = (url: string) => endedUrls.some((one) => samePr(one, url));
      // None chosen yet (followed before there was a PR): the session's PR found merged or closed ends it too.
      const endedChosen = chosenNow ? choice.some(isEnded) : endedUrls.length > 0;
      const remaining = choice.filter((url) => !isEnded(url));
      const fresh: PrFollowState = choice.length ? { ...latest, approved: remaining, adopted: latest.adopted?.filter((one) => !isEnded(one.url)) } : latest;
      for (const { folder, url, pr } of found) {
        if (pr.state === "MERGED" || pr.state === "CLOSED") continue;
        open = true;
        let seen = prs[url];
        // First look: what is on the PR already is not news.
        if (!seen) {
          prs[url] = { ids: currentKeys(pr, rules), head: pr.head, headAt: now };
          continue;
        }
        seen = pruneSeen(seen, pr);
        if (seen.head !== pr.head) seen = { ...seen, head: pr.head, headAt: now, waitingSince: undefined };
        const result = assessPr(pr, seen, now, rules);
        // The wait of a round counts from its first new item until it is handed over, also while the session is busy.
        seen = { ...seen, waitingSince: result.waiting || result.feedback ? (seen.waitingSince ?? now) : undefined };
        let feedback = result.feedback;
        // Bots alone wake a session at most MAX_BOT_ROUNDS times per PR; past that their threads stay for the owner.
        if (feedback && botsOnly(feedback) && (seen.botRounds ?? 0) >= MAX_BOT_ROUNDS) {
          seen = rememberKeys(seen, feedback.keys);
          feedback = undefined;
        }
        prs[url] = seen;
        if (feedback) rounds.push({ url, pr, feedback, ...(folders.length > 1 ? { folder: folder.name } : {}) });
      }
      // The PR was merged or closed and no other chosen one is open or still to be looked at: following ends here, and no
      // round of it is sent any more.
      if (endedChosen && (!remaining.length || (!open && !remaining.some((url) => !Object.keys(prs).some((seen) => samePr(seen, url)))))) {
        writeFollowState(store, row.id, { ...fresh, prs, on: false, approved: undefined, adopted: undefined, pendingRound: undefined });
        for (const key of this.#known.keys()) if (key.startsWith(`${row.id}\0`)) this.#known.delete(key);
        console.log(`${new Date().toISOString()} pr-follow stopped following ${row.id}: its PR was merged or closed`);
        return;
      }
      if (!rounds.length) {
        this.#save(row.id, { ...fresh, prs, pendingRound: undefined });
        return;
      }
      const botRound = rounds.every((round) => botsOnly(round.feedback)) ? Math.max(...rounds.map((round) => (prs[round.url]?.botRounds ?? 0) + 1)) : undefined;
      const described = rounds.map((round) => describeFeedback(round.pr, round.feedback, round.folder));
      const text = wakeMessage(described, rules, {
        bots: rounds.some((round) => round.feedback.threads.some((thread) => thread.bot)),
        botRound,
      });
      const prNumbers = [...new Set(rounds.map((round) => round.pr.number))];
      const failedChecks = rounds.reduce((n, round) => n + round.feedback.failing.length, 0);
      const hasConflict = rounds.some((round) => round.feedback.conflict);
      const commentCount = rounds.reduce((n, round) => n + round.feedback.reviews.length + round.feedback.threads.length + round.feedback.comments.length, 0);
      const summary = rounds.map((round) => `#${round.pr.number}:${round.feedback.keys.length}${botsOnly(round.feedback) ? "(bots)" : ""}`).join(",");
      const pendingRound: PendingPrRound = {
        id: `pr-${randomBytes(6).toString("hex")}`,
        text,
        details: { kind: "pr_follow", prNumbers, failedChecks, hasConflict, commentCount, summaryBody: described.join("\n\n") },
        commits: rounds.map((round) => ({ url: round.url, keys: [...round.feedback.keys], botsOnly: botsOnly(round.feedback) })),
        summary,
      };
      // Preserve an in-flight `claimedRound`; otherwise publish the latest round and poke `BackgroundPump`.
      this.#save(row.id, { ...fresh, prs, ...(fresh.claimedRound ? {} : { pendingRound }) });
      if (!fresh.claimedRound) this.#deps.onPoke?.(row.id);
    } finally {
      this.#checking.delete(row.id);
    }
  }

  /**
   * The folder's open PR: known, or looked for at most every DISCOVER_MS. A merged or closed one only updates the badge
   * and says which (`ended`).
   */
  async #openPr(key: string, folder: PrFolder, env: NodeJS.ProcessEnv, id: string): Promise<{ readonly url?: string; readonly ended?: string }> {
    const known = this.#known.get(key);
    if (known?.url) return { url: known.url };
    const now = this.#now();
    if (known && now - known.lookedAt < DISCOVER_MS) return {};
    const find = this.#deps.findPr ?? fetchPrInfo;
    const pr = await find(folder.path, folder.branch, folder.base, env).catch(() => undefined);
    const url = pr?.state === "OPEN" ? pr.url : undefined;
    if (pr && !url && folder.primary) this.#deps.setPrSummary(id, prSummaryFromInfo(pr));
    this.#known.set(key, { lookedAt: now, ...(url ? { url } : {}) });
    return url ? { url } : pr && (pr.state === "MERGED" || pr.state === "CLOSED") ? { ended: pr.url } : {};
  }

  /** Saves the state, keeping the switch as it was flipped meanwhile. */
  #save(id: string, next: PrFollowState): PrFollowState {
    const current = loadFollowState(this.#deps.store, id);
    const merged = { ...next, on: current.on === true };
    if (JSON.stringify(merged) !== JSON.stringify(current)) writeFollowState(this.#deps.store, id, merged);
    return merged;
  }
}

export function prSummary(pr: PrSnapshot): ConversationPrSummary {
  const checks = checksVerdict(pr);
  return { number: pr.number, url: pr.url, state: pr.state === "DRAFT" ? "OPEN" : pr.state, draft: pr.state === "DRAFT", ...(checks ? { checks } : {}) };
}

/**
 * A session that works on a branch finished a turn: its PR (the sidebar's badge) is looked up again, in the background.
 * Whether its worktree is still there is asked off the event loop: it may sit on a slow volume, and sessions settle
 * while that volume is busiest.
 */
export function refreshPrBadge(home: GookoHome, store: Store, row: ConversationRow, update: (id: string, pr?: PrInfo) => void): void {
  if (!row.branch || row.status !== "ready" || !row.cwd) return;
  const project = row.project ? loadProjects(home).find((p) => p.id === row.project) : undefined;
  const { id, cwd, branch } = row;
  void access(cwd)
    .then(() => fetchPrInfo(cwd, branch, row.base ?? project?.base, { ...process.env, ...toolEnv(home) }))
    .then((pr) => {
      if (store.conversation(id)?.status === "ready") update(id, pr);
    })
    .catch(() => undefined);
}
