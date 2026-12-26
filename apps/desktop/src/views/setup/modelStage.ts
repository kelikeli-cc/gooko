// Where first-run setup's model step is, read from the server's status: the server picks a model and tests it
// (src/gooko/first-model.ts), so nothing of it is kept here. Framework-free so `node --test` reads it directly.

import type { ModelTest } from "../../../../../src/model-auth/types.ts";
import type { SetupStatus, SetupStep } from "../../../../../src/setup/types.ts";

/** Visual steps in the setup stepper: server `model` and `test` collapse into one `model` step. */
export type VisibleSetupStep = "git" | "network" | "model";

const VISIBLE_STEP_ORDER: readonly VisibleSetupStep[] = ["git", "network", "model"];

/** Maps a server setup step into the visual stepper step (`test` folds into `model`). */
export function toVisibleStep(step: SetupStep): VisibleSetupStep {
  return step === "test" ? "model" : step;
}

/** Deduplicated visual steps in canonical order for the named stepper. */
export function visibleSetupSteps(steps: readonly SetupStep[]): VisibleSetupStep[] {
  const present = new Set(steps.map(toVisibleStep));
  return VISIBLE_STEP_ORDER.filter((s) => present.has(s));
}

export interface ModelStage {
  readonly at: "signIn" | "choosing" | "testing";
  /** The model it is about, `provider/id`; none while the server is still picking, or when the person has to. */
  readonly model?: string;
  /** Why the person is asked: the test failed (`kind`), or no list of models came (`list`). */
  readonly failed?: { readonly kind: NonNullable<ModelTest["kind"]> | "list"; readonly error?: string };
}

/** The key or sign-in itself is refused; a 403 may be about the one model only. */
export const signInRefused = (failed: ModelStage["failed"]): boolean => failed?.kind === "auth" && !/\b403\b|forbidden/i.test(failed.error ?? "");

/** What still stands of the failure once the person chose another model: a refused key refuses that provider's others too. */
export function failureWith(stage: ModelStage, chosen: string | undefined): ModelStage["failed"] {
  const provider = (ref: string | undefined) => ref?.split("/")[0];
  if (!chosen || chosen === stage.model) return stage.failed;
  return signInRefused(stage.failed) && provider(chosen) === provider(stage.model) ? stage.failed : undefined;
}

/** Nothing once a model answers: setup is over then. */
export function modelStage({
  models,
  lastTest,
  firstModel,
  answeredBefore,
}: Pick<SetupStatus, "models" | "lastTest" | "firstModel" | "answeredBefore">): ModelStage | undefined {
  if (firstModel?.state === "trying") return { at: "testing", ...(firstModel.model ? { model: firstModel.model } : {}) };
  if (answeredBefore) return undefined;
  if (models.providers.length === 0 && !models.unknown) return { at: "signIn" };
  if (firstModel?.state === "failed") return { at: "choosing", failed: { kind: "list", error: firstModel.error } };
  if (!models.mainReachable && !models.unknown) return { at: "choosing" };
  const tested = lastTest?.model === models.main ? lastTest : undefined;
  if (tested?.ok) return undefined;
  return {
    at: "choosing",
    model: models.main,
    ...(tested ? { failed: { kind: tested.kind ?? "other", ...(tested.error ? { error: tested.error } : {}) } } : {}),
  };
}
