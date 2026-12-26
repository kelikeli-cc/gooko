// Pure functions behind first-run setup: signing in and checking a model, what it suggests, and the new device
// PairDeviceDialog finds.
import assert from "node:assert/strict";
import test from "node:test";
import { loginIntro, loginStep, mayBeBlank, ownWay } from "../apps/desktop/src/views/settings/loginFlow.ts";
import type { ModelLoginView, ModelProvider } from "../apps/desktop/src/views/settings/modelAuthTypes.ts";
import { findNewlyPairedDeviceId } from "../apps/desktop/src/views/settings/pairDeviceDiff.ts";
import { featuredSignIns } from "../apps/desktop/src/views/setup/featuredSignIns.ts";
import { failureWith, modelStage, toVisibleStep, visibleSetupSteps } from "../apps/desktop/src/views/setup/modelStage.ts";
import { everydayModel, recommendedModel, recommendedModels } from "../src/shared/recommended-model.ts";

test("visibleSetupSteps collapses server model + test into one Model stepper item in canonical order", () => {
  assert.deepEqual(visibleSetupSteps(["git", "network", "model", "test"]), ["git", "network", "model"]);
  assert.deepEqual(visibleSetupSteps(["test"]), ["model"]);
  assert.deepEqual(visibleSetupSteps(["git", "test"]), ["git", "model"]);
  assert.equal(toVisibleStep("test"), "model");
  assert.equal(toVisibleStep("network"), "network");
});

test("another model leaves a failure behind, except a refused key, which refuses that provider's others too", () => {
  const stage = (kind: "auth" | "network") => ({ at: "choosing", model: "gateway/a", failed: { kind, error: "no" } }) as const;
  assert.equal(failureWith(stage("network"), undefined)?.kind, "network");
  assert.equal(failureWith(stage("network"), "gateway/b"), undefined);
  assert.equal(failureWith(stage("auth"), "gateway/b")?.kind, "auth");
  assert.equal(failureWith(stage("auth"), "other/b"), undefined);
  // A 403 is about the model as likely as about the key.
  const forbidden = { at: "choosing", model: "gateway/a", failed: { kind: "auth", error: "403: no access to this model" } } as const;
  assert.equal(failureWith(forbidden, "gateway/b"), undefined);
});

test("the model step shows what the server says: signing in, its test, why it asks, and nothing once a model answers", () => {
  const main = "openai/gpt-6.2-sol";
  const at = (over: Partial<Parameters<typeof modelStage>[0]> & { providers?: string[]; unknown?: boolean; mainReachable?: boolean } = {}) => {
    const { providers = ["openai"], unknown, mainReachable = true, ...rest } = over;
    return modelStage({ models: { providers, failing: [], main, mainReachable, ...(unknown ? { unknown } : {}) }, answeredBefore: false, ...rest });
  };
  const failure = { at: 1, model: main, ok: false } as const;
  assert.deepEqual(at({ providers: [], mainReachable: false }), { at: "signIn" });
  // The list of accounts could not be read: no reason to ask for one that may be there.
  assert.equal(at({ providers: [], mainReachable: false, unknown: true })?.at, "choosing");
  // While the server is at it, an earlier failure is not shown.
  assert.deepEqual(at({ firstModel: { state: "trying" }, lastTest: failure }), { at: "testing" });
  assert.deepEqual(at({ firstModel: { state: "trying", model: main } }), { at: "testing", model: main });
  assert.deepEqual(at({ lastTest: { ...failure, kind: "network", error: "ETIMEDOUT" } }), {
    at: "choosing",
    model: main,
    failed: { kind: "network", error: "ETIMEDOUT" },
  });
  // Another model's failure says nothing of this one; one no account reaches is not suggested.
  assert.deepEqual(at({ lastTest: { ...failure, model: "openai/other" } }), { at: "choosing", model: main });
  assert.deepEqual(at({ mainReachable: false }), { at: "choosing" });
  assert.deepEqual(at({ firstModel: { state: "failed", error: "no model" } }), { at: "choosing", failed: { kind: "list", error: "no model" } });
  assert.deepEqual(at({ lastTest: { at: 1, model: main, ok: true } }), undefined);
  // Signed out of it since: the test that passed is over.
  assert.equal(at({ providers: [], mainReachable: false, lastTest: { at: 1, model: main, ok: true } })?.at, "signIn");
});

test("findNewlyPairedDeviceId ignores reconnecting known devices and member invites", () => {
  assert.equal(findNewlyPairedDeviceId(["d1", "d2"], [{ deviceId: "d1" }, { deviceId: "d2" }], false), undefined);
  assert.equal(findNewlyPairedDeviceId(["d1"], [{ deviceId: "d1" }, { deviceId: "d3" }], false), "d3");
  assert.equal(findNewlyPairedDeviceId(["d1"], [{ deviceId: "d1" }, { deviceId: "d3" }], true), undefined);
  assert.equal(findNewlyPairedDeviceId(undefined, [{ deviceId: "d3" }], false), undefined);
});

test("the model filled in after a sign-in is the provider's newest everyday one, not the first of an alphabetical list", () => {
  const of = (provider: string, ...ids: string[]) => ids.map((id) => ({ provider, id }));
  assert.equal(recommendedModel(of("openai", "gpt-4.1", "gpt-5.6-luna", "gpt-6-sol", "gpt-6.2-sol", "gpt-6.10-sol", "gpt-6.3-astra"))?.id, "gpt-6.10-sol");
  // A dated snapshot is not a newer version.
  assert.equal(recommendedModel(of("anthropic", "claude-haiku-5-5", "claude-sonnet-4-5-20250929", "claude-sonnet-5-5"))?.id, "claude-sonnet-5-5");
  assert.equal(
    recommendedModel(of("google", "deep-research-max-preview", "gemini-3.5-flash", "gemini-3.8-flash", "gemini-3.8-flash-lite", "gemini-4-neon"))?.id,
    "gemini-3.8-flash",
  );
  assert.equal(everydayModel(of("groq", "llama", "qwen")), undefined);
  // A gateway names the maker before the model: its first of hundreds may be one the account cannot use.
  const gateway = of("vercel-ai-gateway", "alibaba/qwen3-14b", "anthropic/claude-sonnet-5.5", "anthropic/claude-sonnet-5.6", "deepseek/deepseek-v4.1-flash");
  assert.equal(everydayModel(gateway)?.id, "anthropic/claude-sonnet-5.6");
  assert.equal(
    everydayModel(of("gateway", "alibaba/qwen3-14b", "deepseek/deepseek-v4-flash", "deepseek/deepseek-v4.1-flash"))?.id,
    "deepseek/deepseek-v4.1-flash",
  );
  // A provider with none of those lines keeps its first model; no models, nothing to fill in.
  assert.equal(recommendedModel(of("groq", "llama", "qwen"))?.id, "llama");
  assert.equal(recommendedModel([]), undefined);
});

test("a provider's main models are the newest of each family, without variants, previews and old generations", () => {
  const of = (...ids: string[]) => recommendedModels(ids.map((id) => ({ provider: "p", id }))).map((m) => m.id);
  assert.deepEqual(
    of("claude-haiku-4-5", "claude-haiku-4-5-20251001", "claude-opus-4-8", "claude-opus-5", "claude-opus-5-6", "claude-opus-5-10", "claude-sonnet-5-6"),
    ["claude-haiku-4-5", "claude-opus-5-10", "claude-sonnet-5-6"],
  );
  assert.deepEqual(of("chat-latest", "gpt-4o", "gpt-4o-2024-11-20", "gpt-5.4", "gpt-5.4-mini", "gpt-6-sol", "gpt-6.2-sol", "gpt-6.2-sol-healthcare"), [
    "gpt-5.4",
    "gpt-6.2-sol",
  ]);
  assert.deepEqual(
    of("gemini-2.5-pro", "gemini-3.1-pro-preview", "gemini-3.1-flash-lite", "gemini-3.8-flash", "gemini-3.8-flash-lite", "gemini-4-neon", "gemini-helium"),
    ["gemini-3.8-flash", "gemini-4-neon", "gemini-helium"],
  );
  // A gateway's hundreds: only the leading families, whoever is named before the model.
  const others = Array.from({ length: 20 }, (_, i) => `maker${i}/model${String.fromCharCode(97 + i)}`);
  assert.deepEqual(of(...others, "anthropic/claude-opus-5.6", "anthropic/claude-opus-5.6:free", "z-ai/glm-5.4"), ["anthropic/claude-opus-5.6", "z-ai/glm-5.4"]);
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
