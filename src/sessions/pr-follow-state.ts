// What the server keeps about following a session's pull requests (`pr-follow:<session>` in the kv table), and what can
// be read from it: which PRs are followed, and which its person turned down. src/sessions/pr-follow.ts acts on it.
import type { GookoHome } from "../home.ts";
import type { PrSeen } from "../projects/pr-watch.ts";
import type { Project } from "../projects.ts";
import type { InputDetails } from "../protocol.ts";
import { loadPersonSettings } from "../settings.ts";
import type { ConversationRow, Store } from "../store.ts";
import { type AdoptedFolder, samePr } from "./pr-folders.ts";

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
   * without it is from before following was opt-in (0.3.4 and older) and is upgraded once at start (`migrateLegacyStates`).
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
  /**
   * PRs its person stopped following (or said not to follow), by address: never followed on Gooko's own again. Always
   * written; a stored state without it is from before, and is given it once at start (`migrateLegacyStates`).
   */
  readonly declined?: readonly string[];
  /** Turned off without naming a PR: none of the session's is followed on Gooko's own, until one is turned on. */
  readonly declinedAll?: boolean;
  readonly prs: Readonly<Record<string, PrSeen>>;
  readonly wakes: readonly number[];
  readonly pendingRound?: PendingPrRound;
  readonly claimedRound?: PendingPrRound;
}

/** Whether a session's PRs are followed without asking: as its project says, or its person for all of theirs. */
export function autoFollows(home: Pick<GookoHome, "root">, row: Pick<ConversationRow, "userId">, project: Project | undefined): boolean {
  return project?.prFollow.auto ?? loadPersonSettings(home, row.userId).autoFollowPrs;
}

const stateKey = (id: string) => `pr-follow:${id}`;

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
export function writeFollowState(store: Store, id: string, state: PrFollowState): void {
  const { off: _legacy, ...rest } = state;
  store.kvSet(stateKey(id), JSON.stringify({ ...rest, on: rest.on === true, declined: rest.declined ?? [] }));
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

/**
 * Upgrades the stored states of these sessions that have no `on` yet (`upgradedFollowState`), or no `declined`: one that
 * is off with a PR it had looked at was switched off for it (or that PR ended, and it makes no difference).
 */
export function migrateLegacyStates(store: Store, ids: readonly string[]): void {
  for (const id of ids) {
    const raw = store.kvGet(stateKey(id));
    if (!raw) continue;
    const state = loadFollowState(store, id);
    if (typeof state.on === "boolean" && state.declined) continue;
    const next = typeof state.on === "boolean" ? state : upgradedFollowState(state);
    writeFollowState(store, id, next.on || next.declined ? next : { ...next, declined: Object.keys(next.prs) });
  }
}

/** Whether its person turned this PR down, by itself or with all of the session's. */
export function declinedPr(state: PrFollowState, url: string): boolean {
  return state.declinedAll === true || Boolean(state.declined?.some((one) => samePr(one, url)));
}

/** The state with these PRs turned down (`declined`), or no longer so: one turned on ends a no to all of them. */
export function markDeclined(state: PrFollowState, urls: readonly string[], declined: boolean): PrFollowState {
  const others = (state.declined ?? []).filter((one) => !urls.some((url) => samePr(one, url)));
  return declined ? { ...state, declined: [...others, ...urls] } : { ...state, declined: others, declinedAll: undefined };
}

/** Whether the session follows a PR other than this one (its own, as its badge shows it): that one is still open. */
export function followsAnother(store: Store, id: string, url: string | undefined): boolean {
  const state = loadFollowState(store, id);
  return state.on === true && (chosenPrs(state) ?? []).some((one) => !url || !samePr(one, url));
}
