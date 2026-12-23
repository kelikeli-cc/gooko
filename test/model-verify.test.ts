// Pure functions behind first-run setup: signing in and checking a model, what it suggests, and the new device
// PairDeviceDialog finds.
import assert from "node:assert/strict";
import test from "node:test";
import { loginIntro, loginStep, mayBeBlank, ownWay } from "../apps/desktop/src/views/settings/loginFlow.ts";
import type { ModelLoginView, ModelProvider } from "../apps/desktop/src/views/settings/modelAuthTypes.ts";
import { findNewlyPairedDeviceId } from "../apps/desktop/src/views/settings/pairDeviceDiff.ts";
import { featuredSignIns } from "../apps/desktop/src/views/setup/featuredSignIns.ts";
import {
  hasAnySignIn,
  initialModelVerifyState,
  type PickerModelChoice,
  reduceModelVerify,
  sameSignIns,
  signInsMoved,
  toVisibleStep,
  visibleSetupSteps,
} from "../apps/desktop/src/views/setup/modelVerifyState.ts";
import type { ModelTest } from "../src/model-auth/types.ts";
import { recommendedModel } from "../src/shared/recommended-model.ts";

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

test("a sign-in change during a test, or a model list landing or failing then, never decides the test; a failed list recovers", () => {
  const testing = reduceModelVerify(initialModelVerifyState({ providers: ["anthropic"], main: "anthropic/claude-sonnet-4-6", mainReachable: true }), {
    type: "test_started",
    model: "anthropic/claude-sonnet-4-6",
  });
  assert.equal(testing.phase, "testing");
  // The list failing or landing meanwhile leaves the test to decide.
  assert.deepEqual(reduceModelVerify(testing, { type: "models_load_failed", error: "boom" }), testing);
  assert.deepEqual(reduceModelVerify(testing, { type: "models_loaded", models: MODELS, main: "openai/gpt-5", mainReachable: true }), testing);
  // Sign-ins changed: back to picking (the step drops the old answer).
  const changed = reduceModelVerify(testing, { type: "auth_changed", signedIn: true, main: "anthropic/claude-sonnet-4-6", mainReachable: true });
  assert.equal(changed.phase, "pick_model");
  assert.equal(changed.model, "anthropic/claude-sonnet-4-6");

  // The list failed with nothing picked; on a retry it lands and the step is back to picking.
  const unreachable = initialModelVerifyState({ providers: ["openai"], main: "anthropic/claude-sonnet-4-6", mainReachable: false });
  const failed = reduceModelVerify(unreachable, { type: "models_load_failed", error: "boom" });
  assert.equal(failed.phase, "failed");
  const back = reduceModelVerify(failed, { type: "models_loaded", models: MODELS, main: "anthropic/claude-sonnet-4-6", mainReachable: false });
  assert.equal(back.phase, "pick_model");
  assert.equal(back.error, "");
  assert.equal(back.model, "openai/gpt-5");
});

test("a status asked for again after a lost connection moves the step on only when the sign-ins really changed", () => {
  const unsigned = initialModelVerifyState({ providers: [], main: "", mainReachable: false });
  assert.equal(signInsMoved(unsigned, [], { providers: ["anthropic"] }), true);
  assert.equal(signInsMoved(unsigned, [], { providers: [] }), false);
  // The worker could not read the list: no reason to leave the sign-in page.
  assert.equal(signInsMoved(unsigned, [], { providers: [], unknown: true }), false);

  const picking = initialModelVerifyState({ providers: ["openai"], main: "anthropic/claude-sonnet-4-6", mainReachable: false });
  assert.equal(signInsMoved(picking, ["openai"], { providers: ["openai"] }), false);
  // Another device signed out of one and in to the other: the models to pick from are not these any more.
  assert.equal(signInsMoved(picking, ["openai"], { providers: ["anthropic"] }), true);
  assert.equal(signInsMoved(picking, ["openai"], { providers: [] }), true);
  assert.equal(signInsMoved({ phase: "verified" }, ["openai"], { providers: [] }), false);
});

test("a sign-in reported twice does not stop the test the first report started", () => {
  const picking = initialModelVerifyState({ providers: ["anthropic"], main: "anthropic/claude-sonnet-4-6", mainReachable: true });
  const testing = reduceModelVerify(picking, { type: "test_started", model: "anthropic/claude-sonnet-4-6" });
  assert.equal(sameSignIns(testing, ["anthropic"], ["anthropic"]), true);
  assert.equal(sameSignIns(testing, ["anthropic"], ["anthropic", "openai"]), false);
  // Signed in to the same provider again after a refused test: that is a change.
  assert.equal(sameSignIns({ phase: "failed" }, ["anthropic"], ["anthropic"]), false);
});

test("a signed-in provider without a single model says so and can be asked again, instead of a button that never works", () => {
  const picking = initialModelVerifyState({ providers: ["openai"], main: "anthropic/claude-sonnet-4-6", mainReachable: false });
  const empty = reduceModelVerify(picking, { type: "models_loaded", models: [], main: "anthropic/claude-sonnet-4-6", mainReachable: false });
  assert.equal(empty.phase, "failed");
  assert.equal(empty.result, undefined);
  const again = reduceModelVerify(empty, { type: "models_loaded", models: MODELS, main: "anthropic/claude-sonnet-4-6", mainReachable: false });
  assert.equal(again.phase, "pick_model");
  assert.equal(again.model, "openai/gpt-5");
});

test("the model filled in after a sign-in is the provider's newest everyday one, not the first of an alphabetical list", () => {
  const of = (provider: string, ...ids: string[]) => ids.map((id) => ({ provider, id }));
  assert.equal(recommendedModel(of("openai", "gpt-4.1", "gpt-5.6-luna", "gpt-6-sol", "gpt-6.2-sol", "gpt-6.10-sol", "gpt-6.3-astra"))?.id, "gpt-6.10-sol");
  // A dated snapshot is not a newer version.
  assert.equal(recommendedModel(of("anthropic", "claude-haiku-5-5", "claude-sonnet-4-5-20250929", "claude-sonnet-5-5"))?.id, "claude-sonnet-5-5");
  // A provider with none of those lines keeps its first model; no models, nothing to fill in.
  assert.equal(recommendedModel(of("groq", "llama", "qwen"))?.id, "llama");
  assert.equal(recommendedModel([]), undefined);
});

test("the accounts offered by name are the ones this host's Pi can sign in to that way, one row a plan", () => {
  const provider = (id: string, ...ways: ("oauth" | "apiKey")[]) =>
    ({ id, name: id, configured: false, ...Object.fromEntries(ways.map((way) => [way, { name: id, subscription: true }])) }) as unknown as ModelProvider;
  const offered = (...providers: ModelProvider[]) => featuredSignIns(providers).map((f) => `${f.plan}:${f.provider.id}:${f.method}`);
  assert.deepEqual(
    offered(
      provider("google", "apiKey"),
      provider("openai-codex", "oauth"),
      provider("openai", "apiKey"),
      provider("anthropic", "oauth", "apiKey"),
      provider("groq", "apiKey"),
    ),
    ["claude:anthropic:oauth", "chatgpt:openai-codex:oauth", "gemini:google:api_key"],
  );
  assert.deepEqual(offered(provider("groq", "apiKey"), provider("anthropic", "apiKey")), []);
});

test("how to sign in is answered by where the app runs, and asked only when there is a way not known here", () => {
  const ask = (...ids: string[]) => ({ id: 1, type: "select" as const, message: "", options: ids.map((id) => ({ id, label: id })) });
  assert.equal(ownWay(ask("browser", "copy_code"), true), "browser");
  // A browser on another computer cannot come back to the host: a code can.
  assert.equal(ownWay(ask("browser", "copy_code"), false), "copy_code");
  assert.equal(ownWay(ask("browser", "device_code"), false), "device_code");
  // Radius spells it with a hyphen.
  assert.equal(ownWay(ask("browser", "device-code"), false), "device-code");
  assert.equal(ownWay(ask("browser", "company_sso"), true), undefined);
  assert.equal(ownWay(ask("team", "personal"), true), undefined);
});

test("a sign-in page that comes back to the host waits for it; one that shows a code asks for the code", () => {
  const view = (redirect: string): ModelLoginView => ({
    loginId: "l",
    provider: "anthropic",
    method: "oauth",
    state: "waiting",
    messages: [],
    authUrl: `https://claude.ai/oauth/authorize?redirect_uri=${encodeURIComponent(redirect)}`,
    prompt: { id: 2, type: "manual_code", message: "" },
  });
  assert.equal(loginStep(view("http://localhost:53692/callback"), true), "browser");
  assert.equal(loginStep(view("https://platform.claude.com/oauth/code/callback"), false), "code");
  // OpenRouter names the address it goes back to `callback_url`.
  assert.equal(loginStep({ ...view(""), authUrl: "https://openrouter.ai/auth?callback_url=http%3A%2F%2Flocalhost%3A3000%2F" }, true), "browser");
  // The browser came back: the question closes, and nothing is left to do but wait.
  assert.equal(loginStep({ ...view("http://localhost:53692/callback"), prompt: undefined }, true), "finishing");
  // What to do stays the same sentence to the end; before the page is known, only the host's own browser is sure.
  for (const state of ["waiting", "done"] as const) {
    assert.equal(loginIntro({ ...view("http://localhost:53692/callback"), state }, false), "address");
    assert.equal(loginIntro({ ...view("http://localhost:53692/callback"), state }, true), "browser");
    assert.equal(loginIntro({ ...view("https://platform.claude.com/oauth/code/callback"), state }, true), "code");
  }
  assert.equal(loginIntro(undefined, false), undefined);
});

test("a question goes through empty only when it says it may: an account id left out would be saved as nothing", () => {
  const text = (message: string) => ({ id: 1, type: "text" as const, message });
  assert.equal(mayBeBlank(text("GitHub Enterprise URL/domain (blank for github.com)")), true);
  assert.equal(mayBeBlank(text("Enter Cloudflare account ID")), false);
  assert.equal(mayBeBlank({ id: 1, type: "secret", message: "Enter API key (blank to cancel)" }), false);
});
