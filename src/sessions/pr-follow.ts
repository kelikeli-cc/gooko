// PR follow-up: looks at the open PRs of every session every few minutes and wakes a session (one prompt, system
// sender) when its PR has a round of feedback worth a turn: a failing check, a conflict, people's reviews and comments,
// or review threads. Rules only (src/projects/pr-watch.ts); what a project adds lives in its project.json `prFollow`.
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
import { fetchPrInfo, loadProjects, type Project } from "../projects.ts";
import type { ConversationPrSummary, InputDetails, PrInfo } from "../protocol.ts";
import type { ConversationRow, Store } from "../store.ts";
import { sessionWorktreeList } from "./lifecycle.ts";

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
/** A session without a known open PR is asked for one this often (and after each of its turns). */
export const DISCOVER_MS = 15 * 60_000;
export const MIN_GAP_MS = 15 * 60_000;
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

/** Per session, in the kv table: off switch, what each PR's watcher has seen, wake timestamps, and two-phase round state. */
export interface PrFollowState {
  readonly off?: boolean;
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
  readonly snapshot?: (url: string, env: NodeJS.ProcessEnv) => Promise<PrSnapshot>;
  readonly findPr?: (cwd: string, branch: string, base: string | undefined, env: NodeJS.ProcessEnv) => Promise<PrInfo | undefined>;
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

const stateKey = (id: string) => `pr-follow:${id}`;

export function loadFollowState(store: Store, id: string): PrFollowState {
  try {
    const raw = JSON.parse(store.kvGet(stateKey(id)) ?? "{}") as Partial<PrFollowState>;
    return { ...raw, prs: raw.prs ?? {}, wakes: raw.wakes ?? [] };
  } catch {
    return { prs: {}, wakes: [] };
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
  readonly #timers = new Set<NodeJS.Timeout>();
  readonly #sessionTimers = new Map<string, NodeJS.Timeout>();
  #stopped = false;

  constructor(deps: PrFollowDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
  }

  start(): void {
    this.reconcileOnBoot();
    const tick = () => void this.checkAll().catch((error) => console.error(`PR follow-up failed: ${why(error)}`));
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

  enabled(id: string): boolean {
    return !loadFollowState(this.#deps.store, id).off;
  }

  setEnabled(id: string, enabled: boolean): void {
    const state = loadFollowState(this.#deps.store, id);
    this.#deps.store.kvSet(stateKey(id), JSON.stringify({ ...state, off: enabled ? undefined : true, ...(enabled ? {} : { pendingRound: undefined }) }));
    if (enabled && state.pendingRound && !state.claimedRound) this.#deps.onPoke?.(id);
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

  /** Event #4 (boot reconciliation): commit already-persisted claimed rounds and release unpersisted ones. */
  reconcileOnBoot(): void {
    for (const row of this.#deps.store.listActiveConversations()) {
      if (row.kind !== "session") continue;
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
    if (this.#stopped || !state.pendingRound || state.claimedRound || state.off) return null;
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
      if (state.pendingRound && !state.claimedRound && !state.off) out.push(row.id);
    }
    return out;
  }

  /** A session's turn ended: its PR may be new, and a ready round goes in while the cache is warm. */
  settled(id: string): void {
    if (this.#stopped) return;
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
      const rows = this.#deps.store.listActiveConversations().filter((row) => row.kind === "session");
      // Sessions archived since: their folders are forgotten.
      const active = new Set(rows.map((row) => row.id));
      for (const key of this.#known.keys()) if (!active.has(key.split("\0")[0]!)) this.#known.delete(key);
      // Pre-fetch all known open PR snapshots in ONE batched GraphQL call instead of N sequential `gh` processes.
      let prefetched: Map<string, PrSnapshot> | undefined;
      if (!this.#deps.snapshot) {
        const env = { ...process.env, ...toolEnv(this.#deps.home) };
        const urls: string[] = [];
        for (const row of rows) {
          if (row.status !== "ready" || loadFollowState(this.#deps.store, row.id).off) continue;
          const project = row.project ? projects.find((p) => p.id === row.project) : undefined;
          for (const folder of sessionPrFolders(row, project)) {
            const url = this.#known.get(`${row.id}\0${folder.path}`)?.url;
            if (url) urls.push(url);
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

  async checkSession(row: ConversationRow, projects = loadProjects(this.#deps.home), prefetched?: ReadonlyMap<string, PrSnapshot>): Promise<void> {
    if (row.kind !== "session" || row.status !== "ready" || this.#checking.has(row.id)) return;
    const { store } = this.#deps;
    const before = loadFollowState(store, row.id);
    if (before.off) return;
    this.#checking.add(row.id);
    try {
      const project = row.project ? projects.find((p) => p.id === row.project) : undefined;
      const rules: PrFollowRules = project?.prFollow ?? { ignoredChecks: [] };
      const env = { ...process.env, ...toolEnv(this.#deps.home) };
      const folders = sessionPrFolders(row, project);
      // Perform all async GitHub fetches first; assess and persist against fresh state synchronously after all awaits
      // so concurrent `delivered()` commits cannot be clobbered by a stale `prs` snapshot.
      const fetched: { readonly folder: PrFolder; readonly key: string; readonly url: string; readonly pr: PrSnapshot }[] = [];
      for (const folder of folders) {
        const key = `${row.id}\0${folder.path}`;
        const url = await this.#openPr(key, folder, env, row.id);
        if (!url) continue;
        // One folder's PR that cannot be read holds up no other; it is looked for again next time.
        const pr =
          prefetched?.get(url) ??
          (await (this.#deps.snapshot ?? fetchPrSnapshot)(url, env).catch((error: unknown) => {
            console.error(`PR follow-up of ${row.id} could not read ${url}: ${why(error)}`);
            this.#known.delete(key);
            return undefined;
          }));
        if (!pr) continue;
        // Archived while GitHub answered: its badge and state are gone and stay gone.
        if (store.conversation(row.id)?.status !== "ready") return;
        if (folder.primary) this.#deps.setPrSummary(row.id, prSummary(pr));
        fetched.push({ folder, key, url, pr });
      }
      const fresh = loadFollowState(store, row.id);
      if (fresh.off) return;
      const prs: Record<string, PrSeen> = { ...fresh.prs };
      const rounds: Round[] = [];
      const now = this.#now();
      for (const { folder, key, url, pr } of fetched) {
        if (pr.state === "MERGED" || pr.state === "CLOSED") {
          this.#known.set(key, { lookedAt: now });
          continue;
        }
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
      if (!fresh.claimedRound && !fresh.off) this.#deps.onPoke?.(row.id);
    } finally {
      this.#checking.delete(row.id);
    }
  }

  /** The folder's open PR: known, or looked for at most every DISCOVER_MS. A closed one only updates the badge. */
  async #openPr(key: string, folder: PrFolder, env: NodeJS.ProcessEnv, id: string): Promise<string | undefined> {
    const known = this.#known.get(key);
    if (known?.url) return known.url;
    const now = this.#now();
    if (known && now - known.lookedAt < DISCOVER_MS) return undefined;
    const find = this.#deps.findPr ?? fetchPrInfo;
    const pr = await find(folder.path, folder.branch, folder.base, env).catch(() => undefined);
    const url = pr?.state === "OPEN" ? pr.url : undefined;
    if (pr && !url && folder.primary) this.#deps.setPrSummary(id, prSummaryFromInfo(pr));
    this.#known.set(key, { lookedAt: now, ...(url ? { url } : {}) });
    return url;
  }

  /** Saves the state, keeping an off switch flipped meanwhile. */
  #save(id: string, next: PrFollowState): PrFollowState {
    const current = loadFollowState(this.#deps.store, id);
    const merged = { ...next, off: current.off };
    if (JSON.stringify(merged) !== JSON.stringify(current)) this.#deps.store.kvSet(stateKey(id), JSON.stringify(merged));
    return merged;
  }
}

interface PrFolder {
  readonly path: string;
  readonly name: string;
  readonly branch: string;
  readonly base?: string;
  readonly primary: boolean;
}

/** The session's worktrees with a branch: each may have a PR of its own. */
export function sessionPrFolders(row: ConversationRow, project?: Project): PrFolder[] {
  return sessionWorktreeList(row, project).flatMap((ws) => {
    if (!ws.branch) return [];
    const primary = Boolean(ws.primary) || ws.path === row.cwd;
    const base = ws.base ?? (primary ? (row.base ?? project?.base) : undefined);
    return [{ path: ws.path, name: ws.name, branch: ws.branch, primary, ...(base ? { base } : {}) }];
  });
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
