// What the first-run setup, Settings' checklist and `doctor` read about this install (src/setup/status.ts). No Node
// imports: the desktop app reads these types too.
import type { ModelTest } from "../model-auth/types.ts";

/** The steps of first-run setup that can still be due, in order. */
export type SetupStep = "git" | "network" | "model" | "test";

/** What makes first-run setup ask about a proxy; without one of these a new install connects directly. */
export type NetworkReason = "env" | "system" | "test";

/** How far the server is with finding a new install a model that answers (src/gooko/first-model.ts). */
export type FirstModelView =
  | { readonly state: "idle" }
  /** Picking one, then testing `model`. */
  | { readonly state: "trying"; readonly model?: string }
  /** It did not get as far as a test, whose own result is `lastTest`. */
  | { readonly state: "failed"; readonly error: string };

export interface SetupStatus {
  readonly server: {
    /** The release id: a commit (checkout) or version+build (a packaged copy). */
    readonly release: string;
    readonly version: string;
    readonly mode: "app" | "standalone" | "source";
    readonly node: string;
    readonly pi: string;
    readonly protocol: number;
  };
  /** Git can run (Apple's command line tools or another git); without it nothing is versioned. */
  readonly git: boolean;
  readonly network: {
    readonly proxy?: string;
    /** `env`: GOOKO_HTTP_PROXY decides (Settings cannot change it); `unset`: never asked. */
    readonly source: "env" | "settings" | "direct" | "unset";
    /** What the server sends out itself takes the proxy too (otherwise only conversations do). */
    readonly everything?: true;
    /**
     * Why the network step is due, only while it is: proxy variables in the server's environment (`env`), a proxy in
     * the Mac's network settings (`system`), or the last test message failing on the network (`test`).
     */
    readonly reason?: NetworkReason;
  };
  readonly models: {
    /** Providers with a working credential of some kind (Gooko's sign-in, an environment variable, models.json). */
    readonly providers: readonly string[];
    /** The sign-ins could not be listed (the worker failed): `providers` is empty for that reason, not for want of one. */
    readonly unknown?: boolean;
    /** Subscription sign-ins that stopped working. */
    readonly failing: readonly string[];
    /** The model Gooko's main conversation uses (provider/id). */
    readonly main: string;
    /** Its provider has a credential. */
    readonly mainReachable: boolean;
  };
  readonly lastTest?: ModelTest;
  /** Left out by `doctor`, which runs apart from the server. */
  readonly firstModel?: FirstModelView;
  /** A model has answered on this install before (any conversation used tokens). */
  readonly answeredBefore: boolean;
  /** The owner's USER.md is empty: Gooko gets to know them in the first conversation. */
  readonly profileEmpty: boolean;
  readonly projects: number;
  readonly devices: number;
  /** Steps still due, in order; a skipped one is only in `skipped`. */
  readonly steps: readonly SetupStep[];
  readonly skipped: readonly SetupStep[];
}

/**
 * A person's getting-started guide in the apps (src/setup/onboarding.ts): whether they get one, whether they closed it,
 * and what they have done so far. Kept per person on the server, so every device of theirs shows the same, and `done`
 * only grows: removing the one project does not uncheck it.
 */
export interface OnboardingState {
  /** Decided once, the first time it is read: a person who had already written or added a project gets no guide. */
  readonly eligible: boolean;
  /** Closed on one of their devices. */
  readonly dismissed: boolean;
  /** They have written in their main conversation themselves (a greeting, a routine or a briefing does not count). */
  readonly wrote: boolean;
  readonly done: {
    /** Their USER.md has content. */
    readonly profile: boolean;
    readonly project: boolean;
    /** A session or a task of theirs. */
    readonly task: boolean;
  };
}

/** One line of `doctor` (doctor.ts). */
export interface DoctorCheck {
  readonly id: string;
  readonly level: "ok" | "warn" | "fail";
  readonly title: string;
  readonly detail: string;
  /** What to do about a warn or fail, or how to get a missing optional tool. */
  readonly hint?: string;
  /**
   * Information, not health: an optional tool that is missing or not signed in. Its level is ok, so doctor's exit status
   * and an app that does not know this field treat it as fine; the command line and Settings show it without a colour.
   */
  readonly info?: true;
}
