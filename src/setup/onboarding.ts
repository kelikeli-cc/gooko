// A person's getting-started guide (OnboardingState in ./types.ts): decided once, then only ever moving forward. Read
// by the apps through `onboarding_status`; what is done is looked up at each read and kept, so a project added and
// removed between two reads is the one case it misses.
import { readUserContext } from "../assistant.ts";
import type { GookoHome } from "../home.ts";
import { mainOf } from "../people.ts";
import { loadProjects } from "../projects/config.ts";
import type { Store } from "../store.ts";
import type { OnboardingState } from "./types.ts";

/** What a person has done, as it stands now. */
export interface OnboardingFacts {
  readonly wrote: boolean;
  readonly profile: boolean;
  readonly project: boolean;
  readonly task: boolean;
}

const keyOf = (userId: string) => `onboarding.${userId}`;

function parse(raw: string | undefined): OnboardingState | undefined {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<OnboardingState> & { done?: Partial<OnboardingState["done"]> };
    if (typeof value.eligible !== "boolean") return undefined;
    return {
      eligible: value.eligible,
      dismissed: value.dismissed === true,
      wrote: value.wrote === true,
      done: { profile: value.done?.profile === true, project: value.done?.project === true, task: value.done?.task === true },
    };
  } catch {
    return undefined;
  }
}

/**
 * The next state from the kept one and what is true now. A person seen for the first time gets a guide only if they have
 * not started yet (written, told Gooko about themselves, added a project or a task): an install used before this guide
 * existed shows none to its people.
 */
export function foldOnboarding(prev: OnboardingState | undefined, facts: OnboardingFacts): OnboardingState {
  const eligible = prev?.eligible ?? !(facts.wrote || facts.profile || facts.project || facts.task);
  return {
    eligible,
    dismissed: prev?.dismissed ?? false,
    wrote: (prev?.wrote ?? false) || facts.wrote,
    done: {
      profile: (prev?.done.profile ?? false) || facts.profile,
      project: (prev?.done.project ?? false) || facts.project,
      task: (prev?.done.task ?? false) || facts.task,
    },
  };
}

export interface OnboardingDeps {
  readonly home: Pick<GookoHome, "root">;
  readonly store: Store;
  /** The person's tasks (src/tasks/tasks.ts), open or just finished. */
  readonly taskCount: (userId: string) => number;
}

export function onboardingFacts(deps: OnboardingDeps, userId: string): OnboardingFacts {
  return {
    wrote: deps.store.ownerWrote(mainOf(userId)),
    profile: readUserContext(deps.home, userId).trim() !== "",
    project: loadProjects(deps.home).some((p) => p.userId === userId),
    task: deps.store.listConversations().some((row) => row.userId === userId && row.kind === "session") || deps.taskCount(userId) > 0,
  };
}

/** The person's guide as it stands, kept if it moved. */
export function readOnboarding(deps: OnboardingDeps, userId: string): OnboardingState {
  const raw = deps.store.kvGet(keyOf(userId));
  const prev = parse(raw);
  // No guide, or nothing left that it shows: what they do from now on changes nothing.
  if (prev && (!prev.eligible || (prev.dismissed && prev.wrote))) return prev;
  const next = foldOnboarding(prev, onboardingFacts(deps, userId));
  const text = JSON.stringify(next);
  if (text !== raw) deps.store.kvSet(keyOf(userId), text);
  return next;
}

/** Closed for good, on every device of theirs. */
export function dismissOnboarding(deps: OnboardingDeps, userId: string): OnboardingState {
  const next = { ...readOnboarding(deps, userId), dismissed: true };
  deps.store.kvSet(keyOf(userId), JSON.stringify(next));
  return next;
}
