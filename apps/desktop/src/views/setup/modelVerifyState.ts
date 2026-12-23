// Pure state machine and step helpers for FirstRunSetup's merged Model & Verify step.
// Kept framework-free so `node --test` can verify every transition directly.

import type { ModelTest } from "../../../../../src/model-auth/types.ts";
import type { SetupStatus, SetupStep } from "../../../../../src/setup/types.ts";
import { recommendedModel } from "../../../../../src/shared/recommended-model.ts";

/** Visual steps in the setup stepper: server `model` and `test` collapse into one `model` step. */
export type VisibleSetupStep = "git" | "network" | "model";

export const VISIBLE_STEP_ORDER: readonly VisibleSetupStep[] = ["git", "network", "model"];

export interface PickerModelChoice {
  readonly provider: string;
  readonly id: string;
  readonly name?: string;
}

export type ModelVerifyPhase = "unsigned" | "pick_model" | "testing" | "failed" | "verified";

export interface ModelVerifyState {
  readonly phase: ModelVerifyPhase;
  /** Selected `provider/id` ref (empty while unsigned or waiting for model list). */
  readonly model: string;
  /** Locked `provider/id` ref once connectivity verification passes. */
  readonly verifiedModel?: string;
  /** True only when the already-configured default model is reachable and ready to auto-test once. */
  readonly autoTestPending: boolean;
  readonly result?: ModelTest;
  readonly error: string;
}

export type ModelVerifyEvent =
  | { readonly type: "auth_changed"; readonly signedIn: boolean; readonly main: string; readonly mainReachable: boolean }
  | { readonly type: "models_loaded"; readonly models: readonly PickerModelChoice[]; readonly main: string; readonly mainReachable: boolean }
  | { readonly type: "models_load_failed"; readonly error: string }
  | { readonly type: "select_model"; readonly model: string }
  | { readonly type: "test_started"; readonly model: string }
  | { readonly type: "test_succeeded"; readonly model: string; readonly result: ModelTest }
  | { readonly type: "test_failed"; readonly result?: ModelTest; readonly error: string };

export const modelRefOf = (m: Pick<PickerModelChoice, "provider" | "id">): string => `${m.provider}/${m.id}`;

/** Maps a server setup step into the visual stepper step (`test` folds into `model`). */
export function toVisibleStep(step: SetupStep): VisibleSetupStep {
  return step === "test" ? "model" : step;
}

/** Deduplicated visual steps in canonical order for the named stepper. */
export function visibleSetupSteps(steps: readonly SetupStep[]): VisibleSetupStep[] {
  const present = new Set(steps.map(toVisibleStep));
  return VISIBLE_STEP_ORDER.filter((s) => present.has(s));
}

/** True when at least one provider has a working sign-in (or the worker failed to list providers). */
export function hasAnySignIn(models: Pick<SetupStatus["models"], "providers" | "unknown">): boolean {
  return models.unknown === true || models.providers.length > 0;
}

const sameProviders = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id) => b.includes(id));

/** Whether a status asked for again says otherwise than the step knows. A list that could not be read says nothing. */
export function signInsMoved(
  state: Pick<ModelVerifyState, "phase">,
  known: readonly string[],
  next: Pick<SetupStatus["models"], "providers" | "unknown">,
): boolean {
  if (next.unknown || state.phase === "verified") return false;
  if (state.phase === "unsigned") return next.providers.length > 0;
  return next.providers.length === 0 || !sameProviders(known, next.providers);
}

/**
 * Whether sign-ins read again change nothing for the step: a reconnect and the sign-in's own page can both report the
 * same one, and the second must not stop the test the first started.
 */
export function sameSignIns(state: Pick<ModelVerifyState, "phase">, known: readonly string[], next: readonly string[]): boolean {
  return (state.phase === "testing" || state.phase === "verified") && sameProviders(known, next);
}

export function initialModelVerifyState(models: Pick<SetupStatus["models"], "providers" | "unknown" | "main" | "mainReachable">): ModelVerifyState {
  if (!hasAnySignIn(models)) {
    return { phase: "unsigned", model: "", autoTestPending: false, error: "" };
  }
  if (models.mainReachable && models.main) {
    return { phase: "pick_model", model: models.main, autoTestPending: true, error: "" };
  }
  return { phase: "pick_model", model: "", autoTestPending: false, error: "" };
}

/**
 * Transitions for the merged Model & Verify step:
 * - Never silently saves or auto-tests `models[0]` when `mainReachable` is false; the user confirms first.
 * - Locks the model once `verified`, preventing post-greeting default switches from leaving an untested default.
 * - Handles signing back out cleanly by returning to `unsigned`.
 */
export function reduceModelVerify(state: ModelVerifyState, event: ModelVerifyEvent): ModelVerifyState {
  switch (event.type) {
    case "auth_changed": {
      if (state.phase === "verified") return state;
      if (!event.signedIn) {
        return { phase: "unsigned", model: "", autoTestPending: false, error: "" };
      }
      if (state.phase === "unsigned") {
        if (event.mainReachable && event.main) {
          return { phase: "pick_model", model: event.main, autoTestPending: true, error: "" };
        }
        return { phase: "pick_model", model: "", autoTestPending: false, error: "" };
      }
      // Sign-ins changed under a running test: its answer no longer counts (the step drops it), so pick or test again.
      if (state.phase === "testing") return { ...state, phase: "pick_model", autoTestPending: false, result: undefined, error: "" };
      // Re-authenticated after an auth failure: clear stale error and let the user pick or retry.
      if (state.phase === "failed") {
        const nextModel = state.model || (event.mainReachable ? event.main : "");
        return { phase: "pick_model", model: nextModel, autoTestPending: false, error: "" };
      }
      return state;
    }

    case "models_loaded": {
      // A test on its way keeps its model; the list landing meanwhile changes nothing it shows.
      if (state.phase === "unsigned" || state.phase === "verified" || state.phase === "testing") return state;
      // The list failed before and came on a retry: back to picking.
      const base: ModelVerifyState = state.phase === "failed" && !state.result ? { ...state, phase: "pick_model", error: "" } : state;
      const refs = new Set(event.models.map(modelRefOf));
      if (base.model && refs.has(base.model)) return base;
      if (event.mainReachable && event.main && refs.has(event.main)) {
        return { ...base, model: event.main };
      }
      // Pre-fill the picker in UI state only (never auto-saved or auto-tested).
      const first = recommendedModel(event.models);
      // Nothing to pick (the provider's own list did not come): said so, with a way to ask again.
      if (!first) return { ...base, phase: "failed", model: "", autoTestPending: false, result: undefined, error: "" };
      return { ...base, model: first ? modelRefOf(first) : "", autoTestPending: false };
    }

    case "models_load_failed": {
      // The test of the default model can still pass without the list: it decides.
      if (state.phase === "unsigned" || state.phase === "verified" || state.phase === "testing") return state;
      return { ...state, phase: "failed", autoTestPending: false, result: undefined, error: event.error };
    }

    case "select_model": {
      if (state.phase === "verified" || state.phase === "testing" || state.phase === "unsigned") return state;
      return {
        ...state,
        phase: "pick_model",
        model: event.model,
        autoTestPending: false,
        result: undefined,
        error: "",
      };
    }

    case "test_started": {
      if (state.phase === "verified" || state.phase === "unsigned") return state;
      return {
        ...state,
        phase: "testing",
        model: event.model,
        autoTestPending: false,
        result: undefined,
        error: "",
      };
    }

    case "test_succeeded": {
      if (state.phase !== "testing") return state;
      return {
        phase: "verified",
        model: event.model,
        verifiedModel: event.model,
        autoTestPending: false,
        result: event.result,
        error: "",
      };
    }

    case "test_failed": {
      if (state.phase !== "testing") return state;
      return {
        ...state,
        phase: "failed",
        autoTestPending: false,
        result: event.result,
        error: event.error,
      };
    }
  }
}
