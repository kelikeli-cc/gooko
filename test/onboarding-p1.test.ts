// Pure-function tests for P1 onboarding: merged Model & Verify state machine, named stepper folding, and
// race-free new-device detection in PairDeviceDialog.
import assert from "node:assert/strict";
import test from "node:test";
import { findNewlyPairedDeviceId } from "../apps/desktop/src/views/settings/pairDeviceDiff.ts";
import {
  hasAnySignIn,
  initialModelVerifyState,
  type PickerModelChoice,
  reduceModelVerify,
  toVisibleStep,
  visibleSetupSteps,
} from "../apps/desktop/src/views/setup/modelVerifyState.ts";
import type { ModelTest } from "../src/model-auth/types.ts";

const MODELS: readonly PickerModelChoice[] = [
  { provider: "openai", id: "gpt-5", name: "GPT-5" },
  { provider: "anthropic", id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
];

const OK_TEST: ModelTest = { ok: true, model: "anthropic/claude-sonnet-4-6", at: 1 };
const NET_FAIL: ModelTest = { ok: false, model: "openai/gpt-5", at: 2, kind: "network", error: "ECONNREFUSED" };
const AUTH_FAIL: ModelTest = { ok: false, model: "openai/gpt-5", at: 3, kind: "auth", error: "401 Unauthorized" };

test("visibleSetupSteps collapses server model + test into one Model stepper item in canonical order", () => {
  assert.deepEqual(visibleSetupSteps(["git", "network", "model", "test"]), ["git", "network", "model"]);
  assert.deepEqual(visibleSetupSteps(["test"]), ["model"]);
  assert.deepEqual(visibleSetupSteps(["git", "test"]), ["git", "model"]);
  assert.equal(toVisibleStep("test"), "model");
  assert.equal(toVisibleStep("network"), "network");
});

test("initialModelVerifyState handles unsigned, reachable default, and env-key non-default installs", () => {
  const unsigned = initialModelVerifyState({ providers: [], main: "anthropic/claude-sonnet-4-6", mainReachable: false });
  assert.equal(unsigned.phase, "unsigned");
  assert.equal(unsigned.autoTestPending, false);
  assert.equal(hasAnySignIn({ providers: [], unknown: true }), true);

  const reachable = initialModelVerifyState({ providers: ["anthropic"], main: "anthropic/claude-sonnet-4-6", mainReachable: true });
  assert.equal(reachable.phase, "pick_model");
  assert.equal(reachable.model, "anthropic/claude-sonnet-4-6");
  assert.equal(reachable.autoTestPending, true);

  // Env-var API key for OpenAI when default model is Anthropic: never auto-tests an arbitrary models[0].
  const envOnly = initialModelVerifyState({ providers: ["openai"], main: "anthropic/claude-sonnet-4-6", mainReachable: false });
  assert.equal(envOnly.phase, "pick_model");
  assert.equal(envOnly.model, "");
  assert.equal(envOnly.autoTestPending, false);
});

test("signing in with non-default provider pre-fills picker without auto-testing and locks once verified", () => {
  let state = initialModelVerifyState({ providers: [], main: "anthropic/claude-sonnet-4-6", mainReachable: false });
  state = reduceModelVerify(state, {
    type: "auth_changed",
    signedIn: true,
    main: "anthropic/claude-sonnet-4-6",
    mainReachable: false,
  });
  assert.equal(state.phase, "pick_model");
  assert.equal(state.autoTestPending, false);

  state = reduceModelVerify(state, {
    type: "models_loaded",
    models: MODELS,
    main: "anthropic/claude-sonnet-4-6",
    mainReachable: false,
  });
  assert.equal(state.model, "openai/gpt-5");
  assert.equal(state.autoTestPending, false);

  state = reduceModelVerify(state, { type: "select_model", model: "anthropic/claude-sonnet-4-6" });
  state = reduceModelVerify(state, { type: "test_started", model: "anthropic/claude-sonnet-4-6" });
  assert.equal(state.phase, "testing");

  state = reduceModelVerify(state, { type: "test_succeeded", model: "anthropic/claude-sonnet-4-6", result: OK_TEST });
  assert.equal(state.phase, "verified");
  assert.equal(state.verifiedModel, "anthropic/claude-sonnet-4-6");

  // Once verified, model selection and auth events cannot corrupt the locked verified state.
  const afterSelect = reduceModelVerify(state, { type: "select_model", model: "openai/gpt-5" });
  assert.equal(afterSelect.verifiedModel, "anthropic/claude-sonnet-4-6");
  assert.equal(afterSelect.phase, "verified");
  const afterSignOut = reduceModelVerify(state, {
    type: "auth_changed",
    signedIn: false,
    main: "anthropic/claude-sonnet-4-6",
    mainReachable: false,
  });
  assert.equal(afterSignOut.phase, "verified");
});

test("signing out before verification returns to unsigned, and test/load errors recover cleanly", () => {
  let state = initialModelVerifyState({ providers: ["openai"], main: "anthropic/claude-sonnet-4-6", mainReachable: false });
  state = reduceModelVerify(state, { type: "models_load_failed", error: "worker down" });
  assert.equal(state.phase, "failed");
  assert.equal(state.error, "worker down");

  state = reduceModelVerify(state, {
    type: "auth_changed",
    signedIn: false,
    main: "anthropic/claude-sonnet-4-6",
    mainReachable: false,
  });
  assert.equal(state.phase, "unsigned");
  assert.equal(state.error, "");

  // Sign back in, fail with network, then auth, then re-auth clears error.
  state = reduceModelVerify(state, {
    type: "auth_changed",
    signedIn: true,
    main: "openai/gpt-5",
    mainReachable: true,
  });
  assert.equal(state.autoTestPending, true);
  state = reduceModelVerify(state, { type: "test_started", model: "openai/gpt-5" });
  state = reduceModelVerify(state, { type: "test_failed", result: NET_FAIL, error: "" });
  assert.equal(state.phase, "failed");
  assert.equal(state.result?.kind, "network");

  state = reduceModelVerify(state, { type: "test_started", model: "openai/gpt-5" });
  state = reduceModelVerify(state, { type: "test_failed", result: AUTH_FAIL, error: "" });
  assert.equal(state.result?.kind, "auth");

  state = reduceModelVerify(state, {
    type: "auth_changed",
    signedIn: true,
    main: "openai/gpt-5",
    mainReachable: true,
  });
  assert.equal(state.phase, "pick_model");
  assert.equal(state.error, "");
});

test("findNewlyPairedDeviceId ignores reconnecting known devices and member invites", () => {
  assert.equal(findNewlyPairedDeviceId(["d1", "d2"], [{ deviceId: "d1" }, { deviceId: "d2" }], false), undefined);
  assert.equal(findNewlyPairedDeviceId(["d1"], [{ deviceId: "d1" }, { deviceId: "d3" }], false), "d3");
  assert.equal(findNewlyPairedDeviceId(["d1"], [{ deviceId: "d1" }, { deviceId: "d3" }], true), undefined);
  assert.equal(findNewlyPairedDeviceId(undefined, [{ deviceId: "d3" }], false), undefined);
});
