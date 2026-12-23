// The getting-started guide's steps (GettingStartedCard): what the server keeps (src/setup/onboarding.ts) or what
// this window already sees, whichever says done first. Framework-free so `node --test` reads it directly.
import type { OnboardingState, SetupStatus } from "../../../../../src/setup/types.ts";

export type GuideStepId = "model" | "profile" | "project" | "task";

export interface GuideStep {
  readonly id: GuideStepId;
  readonly done: boolean;
}

export interface GuideFacts {
  /** The owner sets up the models; a member has nothing to do there. */
  readonly owner: boolean;
  /** The owner's setup status, when known. */
  readonly setup?: Pick<SetupStatus, "steps" | "skipped">;
  readonly hasProjects: boolean;
  /** A session or a task of theirs, as this window sees it. */
  readonly hasTask: boolean;
}

/** Folders macOS asks about before an app may read them (Files and Folders in Privacy & Security). */
export const isProtectedFolder = (path: string) => /^(?:\/Users\/[^/]+|~)\/(Desktop|Documents|Downloads)(\/|$)/.test(path);

/** Signed in and tested: no model step due and none skipped. */
export const modelReady = (setup: Pick<SetupStatus, "steps" | "skipped">) =>
  !setup.steps.some((s) => s === "model" || s === "test") && !setup.skipped.includes("model");

export function guideSteps(state: OnboardingState, facts: GuideFacts): GuideStep[] {
  return [
    ...(facts.owner ? [{ id: "model" as const, done: facts.setup ? modelReady(facts.setup) : false }] : []),
    { id: "profile", done: state.done.profile },
    { id: "project", done: state.done.project || facts.hasProjects },
    { id: "task", done: state.done.task || facts.hasTask },
  ];
}
