// First-run setup's status (src/setup/status.ts), the connectivity test (src/model-auth/test.ts) and doctor
// (src/setup/doctor.ts).
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setGitAvailableForTests } from "../src/git-available.ts";
import { ownerMeets } from "../src/gooko/launch.ts";
import { classifyModelError, readModelTest, testModel } from "../src/model-auth/test.ts";
import type { WorkerOutput, WorkerProvider } from "../src/model-auth/types.ts";
import { saveSettings } from "../src/settings.ts";
import { diagnostics, doctorChecks, doctorExitCode, type OptionalTools, optionalTools, redact } from "../src/setup/doctor.ts";
import { envProxy, setProxyHintForTests, systemProxyOn } from "../src/setup/proxy-hint.ts";
import { setupStatus, skipStep } from "../src/setup/status.ts";
import { CUA_DRIVER_INSTALL, TESTED_CUA_DRIVER } from "../src/shared/cua-driver.ts";
import type { VaultStatus } from "../src/vault/status.ts";
import { scratch, testHome, testStore } from "./helpers.ts";

const provider = (id: string, configured: boolean): WorkerProvider => ({ id, name: id, configured });
// This machine's own proxy (the environment, macOS's settings) is no reason to ask in these tests unless one says so.
setProxyHintForTests("none");

function setup(name: string, providers: WorkerProvider[] = []) {
  const root = scratch(name);
  const home = { ...testHome(root), httpProxy: undefined };
  const db = join(root, "app.sqlite");
  const store = testStore(db);
  const status = () => setupStatus({ home, store, providers: async () => providers });
  return { home, store, db, status, providers };
}

test("a new install is walked through sign-in; one that answered before sees no step", async () => {
  setGitAvailableForTests(true);
  try {
    const fresh = setup("setup-fresh");
    const first = await fresh.status();
    assert.deepEqual(first.steps, ["model"], "no proxy and never tested: no network step");
    assert.equal(first.network.reason, undefined);
    // A provider is signed in: the test is next.
    fresh.providers.push(provider("anthropic", true));
    const signedIn = await fresh.status();
    assert.deepEqual(signedIn.steps, ["test"]);
    assert.equal(signedIn.models.main, "anthropic/claude-sonnet-5-5");
    assert.equal(signedIn.models.mainReachable, true);
    assert.equal(signedIn.profileEmpty, true);

    const working = setup("setup-working", [provider("openai", true)]);
    new DatabaseSync(working.db).prepare("INSERT INTO usage (day, conversation_id, tokens, cost) VALUES ('2026-12-01', 'main', 120, 0)").run();
    const status = await working.status();
    assert.equal(status.answeredBefore, true);
    assert.deepEqual(status.steps, []);
    assert.equal(status.models.mainReachable, false, "the main model's provider is not the one signed in");
  } finally {
    setGitAvailableForTests(undefined);
  }
});

test("a provider list that fails is not 'no provider': a working install sees no step, doctor warns", async () => {
  setGitAvailableForTests(true);
  try {
    const { home, store, db } = setup("setup-unknown");
    new DatabaseSync(db).prepare("INSERT INTO usage (day, conversation_id, tokens, cost) VALUES ('2026-12-01', 'main', 120, 0)").run();
    const status = await setupStatus({
      home,
      store,
      providers: async () => {
        throw new Error("worker timed out");
      },
    });
    assert.deepEqual(status.steps, []);
    assert.equal(status.models.unknown, true);
    const checks = doctorChecks({
      home,
      status,
      live: { running: true, detail: "pid 1" },
      env: { PATH: "/nowhere", GOOKO_VAULT_KEY: process.env.GOOKO_VAULT_KEY },
    });
    assert.equal(checks.find((c) => c.id === "sign-ins")?.level, "warn");
    assert.equal(
      checks.find((c) => c.id === "main-model"),
      undefined,
    );
    // A fresh one is not sent to sign in on a failed list either.
    const fresh = setup("setup-unknown-fresh");
    const first = await setupStatus({ home: fresh.home, store: fresh.store, providers: () => Promise.reject(new Error("crashed")) });
    assert.deepEqual(first.steps, []);
  } finally {
    setGitAvailableForTests(undefined);
  }
});

test("the network step comes only with a reason: a proxy on this Mac or a test that failed on the network", async () => {
  setGitAvailableForTests(true);
  try {
    // A proxy in the Mac's settings (or the server's environment): asked, and told why.
    setProxyHintForTests("system");
    const system = setup("setup-net-system");
    const viaSystem = await system.status();
    assert.deepEqual(viaSystem.steps, ["network", "model"]);
    assert.equal(viaSystem.network.reason, "system");
    setProxyHintForTests("env");
    assert.equal((await system.status()).network.reason, "env");
    // Chosen (a proxy or none): not asked again, whatever the Mac has.
    writeFileSync(join(system.home.root, "settings.json"), JSON.stringify({ httpProxy: null }));
    const chosen = await system.status();
    assert.deepEqual(chosen.steps, ["model"]);
    assert.equal(chosen.network.reason, undefined);
    // An install that answered before is not asked either.
    const working = setup("setup-net-working", [provider("anthropic", true)]);
    new DatabaseSync(working.db).prepare("INSERT INTO usage (day, conversation_id, tokens, cost) VALUES ('2026-12-01', 'main', 120, 0)").run();
    assert.deepEqual((await working.status()).steps, []);
    setProxyHintForTests("none");

    // No proxy anywhere; the test message fails on the network: the network step comes before trying again.
    const failed = setup("setup-net-test", [provider("anthropic", true)]);
    assert.deepEqual((await failed.status()).steps, ["test"]);
    await testModel(failed.home, "anthropic/claude-sonnet-5-5", async () => ({ t: "tested", ok: false, error: "connect ETIMEDOUT 192.0.2.1:443" }));
    const afterNetwork = await failed.status();
    assert.deepEqual(afterNetwork.steps, ["network", "test"]);
    assert.equal(afterNetwork.network.reason, "test");
    // A sign-in failure is not the network's.
    await testModel(failed.home, "anthropic/claude-sonnet-5-5", async () => ({ t: "tested", ok: false, error: "401 Unauthorized" }));
    assert.deepEqual((await failed.status()).steps, ["test"]);
  } finally {
    setGitAvailableForTests(undefined);
    setProxyHintForTests("none");
  }
});

test("a proxy is noticed in the server's environment and in macOS's network settings", () => {
  assert.equal(envProxy({}), false);
  assert.equal(envProxy({ HTTPS_PROXY: "http://127.0.0.1:7890" }), true);
  assert.equal(envProxy({ all_proxy: "socks5://127.0.0.1:7890" }), true);
  assert.equal(envProxy({ https_proxy: " " }), false);
  const scutil = (lines: string) => `<dictionary> {\n  ExceptionsList : <array> {\n    0 : *.local\n  }\n${lines}  FTPPassive : 1\n}\n`;
  assert.equal(systemProxyOn(scutil("  HTTPEnable : 0\n  HTTPSEnable : 0\n  ProxyAutoConfigEnable : 0\n  SOCKSEnable : 0\n")), false);
  assert.equal(systemProxyOn(scutil("  HTTPEnable : 1\n  HTTPPort : 7890\n  HTTPProxy : 127.0.0.1\n")), true);
  assert.equal(systemProxyOn(scutil("  ProxyAutoConfigEnable : 1\n  ProxyAutoConfigURLString : http://host.local/proxy.pac\n")), true);
  assert.equal(systemProxyOn(""), false);
});

test("the owner is met like a member only on an install that had never answered", () => {
  const fresh = setup("owner-meets-fresh");
  assert.equal(ownerMeets(fresh.store), true);
  new DatabaseSync(fresh.db).prepare("INSERT INTO usage (day, conversation_id, tokens, cost) VALUES ('2026-12-01', 'main', 120, 0)").run();
  assert.equal(ownerMeets(fresh.store), true, "decided once: the first meeting's own answers do not end it");
  const used = setup("owner-meets-used");
  new DatabaseSync(used.db).prepare("INSERT INTO usage (day, conversation_id, tokens, cost) VALUES ('2026-12-01', 'main', 120, 0)").run();
  assert.equal(ownerMeets(used.store), false);
});

test("the setup status never carries the proxy's password", async () => {
  // A proxy with a password is set in the environment (GOOKO_HTTP_PROXY).
  const { home: base, store } = setup("setup-proxy-password");
  const home = { ...base, httpProxy: "http://alice:hunter2@127.0.0.1:7890" };
  const status = await setupStatus({ home, store, providers: async () => [] });
  assert.equal(status.network.proxy, "http://127.0.0.1:7890");
});

test("the setup status says when the server's own requests take the proxy too", async () => {
  const { home: base, store } = setup("setup-proxy-scope");
  const home = { ...base, httpProxy: "http://127.0.0.1:7890" };
  assert.equal((await setupStatus({ home, store, providers: async () => [] })).network.everything, undefined);
  saveSettings(home, { httpProxyScope: "all" });
  assert.equal((await setupStatus({ home, store, providers: async () => [] })).network.everything, true);
});

test("skipped steps leave the first run but stay listed; git and sign-in can be skipped, nothing else", async () => {
  setGitAvailableForTests(false);
  try {
    const { store, status } = setup("setup-skip");
    assert.deepEqual((await status()).steps, ["git", "model"]);
    skipStep(store, "git");
    skipStep(store, "model");
    const skipped = await status();
    assert.deepEqual(skipped.steps, []);
    assert.deepEqual(skipped.skipped, ["git", "model"]);
    assert.throws(() => skipStep(store, "network"));
    skipStep(store, "git", false);
    assert.deepEqual((await status()).steps, ["git"]);
  } finally {
    setGitAvailableForTests(undefined);
  }
});

test("the connectivity test says whether to sign in again or look at the network, and is kept", async () => {
  const { home } = setup("setup-test");
  const answer = (output: WorkerOutput) => async () => output;
  const ok = await testModel(home, "anthropic/claude-sonnet-5-5", answer({ t: "tested", ok: true }));
  assert.equal(ok.ok, true);
  assert.deepEqual(readModelTest(home), ok);
  const auth = await testModel(home, "openai/gpt-5", answer({ t: "tested", ok: false, error: "401 Unauthorized: invalid x-api-key" }));
  assert.equal(auth.kind, "auth");
  const slow = await testModel(home, "openai/gpt-5", async () => {
    throw new Error("Command failed: timed out");
  });
  assert.equal(slow.kind, "network");
  assert.equal(readModelTest(home)?.kind, "network");
  await assert.rejects(testModel(home, "not a model", answer({ t: "tested", ok: true })));

  assert.equal(classifyModelError("407 Proxy Authentication Required"), "network");
  assert.equal(classifyModelError("connect ECONNREFUSED 127.0.0.1:9"), "network");
  assert.equal(
    classifyModelError('403 {"error":{"code":"unsupported_country_region_territory","message":"Country, region, or territory not supported"}}'),
    "network",
  );
  assert.equal(classifyModelError("403 Request not allowed"), "network");
  assert.equal(classifyModelError("400 User location is not supported for the API use."), "network");
  assert.equal(classifyModelError("timed out after 45 s: Request was aborted"), "network");
  assert.equal(classifyModelError("403 Forbidden: your key lacks access"), "auth");
  assert.equal(classifyModelError("OAuth token has expired. Please log in again"), "auth");
  assert.equal(classifyModelError("400 model not found"), "other");
});

const NO_TOOLS: OptionalTools = { gh: "missing", agentBrowser: false, agentDevice: false, cuaDriver: false, chrome: false, ffmpeg: false };

test("doctor says what is wrong and what to do; its export leaves secrets and names out", async () => {
  setGitAvailableForTests(false);
  try {
    const { home, status } = setup("setup-doctor");
    writeFileSync(
      join(home.root, "settings.json"),
      JSON.stringify({
        httpProxy: "http://127.0.0.1:7890",
        browseRoots: ["/Users/me/Secret"],
        publicUrls: ["wss://host.local:4801"],
        branchPrefix: "alice/",
        update: { remote: "git@example.com:acme/app.git", branch: "main" },
      }),
    );
    const s = await status();
    const checks = doctorChecks({
      home,
      status: s,
      live: { running: true, detail: "pid 1" },
      env: { PATH: "/nowhere", GOOKO_VAULT_KEY: process.env.GOOKO_VAULT_KEY },
      tools: NO_TOOLS,
      platform: "darwin",
    });
    const level = (id: string) => checks.find((c) => c.id === id)?.level;
    assert.equal(level("git"), "warn");
    // gh is optional: missing is information, not a warning.
    assert.equal(level("gh"), "ok");
    assert.equal(checks.find((c) => c.id === "gh")?.info, true);
    assert.equal(level("sign-ins"), "fail");
    assert.match(checks.find((c) => c.id === "git")?.hint ?? "", /xcode-select --install/);
    // A server on Linux is not sent to Apple's tools.
    const linux = doctorChecks({ home, status: s, live: { running: true, detail: "pid 1" }, tools: NO_TOOLS, platform: "linux" });
    assert.doesNotMatch(JSON.stringify(linux), /xcode-select/);
    // Settings shows them in the owner's language; the ids and levels stay.
    const zh = doctorChecks({
      home,
      status: s,
      live: { running: true, detail: "pid 1" },
      env: { PATH: "/nowhere", GOOKO_VAULT_KEY: process.env.GOOKO_VAULT_KEY },
      language: "zh-CN",
      tools: NO_TOOLS,
    });
    assert.deepEqual(
      zh.map((c) => [c.id, c.level]),
      checks.map((c) => [c.id, c.level]),
    );
    assert.equal(zh.find((c) => c.id === "sign-ins")?.title, "模型登录");
    // The install moved on without a restart: the server line says so, and how to restart onto it.
    const server = (release: string) =>
      doctorChecks({ home, status: s, live: { running: true, detail: "pid 1", release }, env: { PATH: "/nowhere" } }).find((c) => c.id === "server");
    assert.equal(server(s.server.release)?.level, "ok");
    const moved = server("f".repeat(40));
    assert.equal(moved?.level, "warn");
    assert.match(moved?.detail ?? "", /installed \(source\), but the server still runs fffffffff/);
    assert.match(moved?.hint ?? "", /node src\/cli\.ts update/);
    // Saved secrets: fine with none; failing when they need a key that is not there.
    assert.equal(level("vault"), "ok");
    const vaultLevel = (vault: VaultStatus) =>
      doctorChecks({
        home,
        status: s,
        live: { running: true, detail: "pid 1" },
        env: { PATH: "/nowhere", GOOKO_VAULT_KEY: process.env.GOOKO_VAULT_KEY },
        vault,
      }).find((c) => c.id === "vault")?.level;
    const person = { userId: "u1", sealed: 2, keyVersion: 1 };
    assert.equal(vaultLevel({ kind: "keychain", where: "Keychain gooko.vault", keys: [{ version: 1, present: true }], people: [person] }), "ok");
    assert.equal(vaultLevel({ kind: "keychain", where: "Keychain gooko.vault", keys: [{ version: 1, present: false }], people: [person] }), "fail");
    assert.equal(vaultLevel({ kind: "keychain", where: "Keychain gooko.vault", keys: [{ version: 1, present: "locked" }], people: [person] }), "fail");
    const base = { kind: "keychain" as const, where: "Keychain gooko.vault", keys: [{ version: 1, present: true }] };
    // Over SSH the login keychain cannot be read: not a failure of the server, which reads it on the desktop.
    assert.equal(vaultLevel({ ...base, keys: [{ version: 1, present: "SSH", notHere: true }], people: [person] }), "warn");
    mkdirSync(join(home.root, "server", "logs"), { recursive: true });
    writeFileSync(join(home.root, "server", "logs", "gooko.log"), 'cut line\nerror: {"password":"hunter2","refresh_token":"r1"} at 192.168.1.9\nfine line\n');
    const file = diagnostics({ home, status: s, live: { running: true, detail: "pid 1" }, checks });
    assert.doesNotMatch(file, /Secret|host\.local|7890|hunter2|r1"|192\.168|alice\//);
    assert.match(file, /<redacted>/);
    assert.ok(JSON.parse(file).checks.length > 3);
  } finally {
    setGitAvailableForTests(undefined);
  }
  const masked = redact(
    "token=abc123secret sk-ant-api03-abcdefghij ghp_abcdefghijklmnopqrstu alice@example.com https://github.com/acme/app/pull/3 /Users/me/x",
    "/Users/me",
  );
  assert.equal(masked, "token=<redacted> <key> <token> <email> https://<url> ~/<path>");
  assert.equal(
    redact(
      "connect ECONNREFUSED fd7a:115c:a1e0::1:4801 getaddrinfo ENOTFOUND proxy.acme.internal at 15:32:10.841 in /Users/me/Code/acme-app, log ~/.gooko/server/logs/gooko.log",
      "/Users/me",
    ),
    "connect ECONNREFUSED <ip> getaddrinfo ENOTFOUND <host> at 15:32:10.841 in ~/<path>, log ~/.gooko/server/logs/gooko.log",
  );
  assert.equal(
    redact("access_token=abcdef12 client_secret: xyz ya29.a0AfH6SMBabcdefgh connect ECONNREFUSED 192.168.1.2:7890 host.local:4801 127.0.0.1:4801"),
    "access_token=<redacted> client_secret: <redacted> <token> connect ECONNREFUSED <ip>:7890 <host>.local:4801 127.0.0.1:4801",
  );
});

test("doctor has a line per optional tool: there, it is ok; missing, it is information with how to get it, and never a failure", async () => {
  setGitAvailableForTests(true);
  try {
    const { home, status } = setup("setup-doctor-tools", [provider("anthropic", true)]);
    const s = await status();
    const env = { PATH: "/nowhere", GOOKO_VAULT_KEY: process.env.GOOKO_VAULT_KEY };
    const live = { running: true, detail: "pid 1" };
    const ids = ["gh", "agent-browser", "agent-device", "computer-control", "browser-control", "video"];
    const all: OptionalTools = { gh: "signed-in", agentBrowser: true, agentDevice: true, cuaDriver: true, chrome: true, ffmpeg: true };
    const present = doctorChecks({ home, status: s, live, env, tools: all });
    const missing = doctorChecks({ home, status: s, live, env, tools: NO_TOOLS });
    for (const id of ids) {
      const there = present.find((c) => c.id === id);
      const gone = missing.find((c) => c.id === id);
      assert.equal(there?.level, "ok", id);
      assert.equal(there?.info, undefined, id);
      assert.equal(gone?.level, "ok", id);
      assert.equal(gone?.info, true, id);
      assert.match(gone?.detail ?? "", /^Optional/, id);
      assert.ok(gone?.hint, id);
    }
    // The exit status follows the other checks only.
    assert.equal(doctorExitCode(missing), doctorExitCode(present));
    const signedOut = doctorChecks({ home, status: s, live, env, tools: { ...all, gh: "signed-out" } }).find((c) => c.id === "gh");
    assert.equal(signedOut?.info, true);
    assert.match(signedOut?.hint ?? "", /gh auth login/);
    const browser = doctorChecks({ home, status: s, live, env, tools: { ...all, chrome: false } }).find((c) => c.id === "browser-control");
    assert.match(browser?.detail ?? "", /Google Chrome/);
    assert.doesNotMatch(browser?.detail ?? "", /cua-driver/);
    // A cua-driver older than the tested release is a warning, never a failure; the tested one or newer, or one whose
    // version could not be read, is plain ok.
    const computer = (cuaDriverVersion?: string, language?: "zh-CN") =>
      doctorChecks({ home, status: s, live, env, tools: { ...all, ...(cuaDriverVersion ? { cuaDriverVersion } : {}) }, language }).find(
        (c) => c.id === "computer-control",
      );
    const older = computer("0.73.0");
    assert.equal(older?.level, "warn");
    assert.equal(older?.detail, `CuaDriver 0.73.0 is older than the tested ${TESTED_CUA_DRIVER} — update it`);
    assert.ok(older?.hint?.startsWith(`Run ${CUA_DRIVER_INSTALL},`), older?.hint);
    assert.match(computer("0.73.0", "zh-CN")?.detail ?? "", /^CuaDriver 0\.73\.0 比测试过的/);
    assert.equal(doctorExitCode([older!]), doctorExitCode([present.find((c) => c.id === "computer-control")!]));
    for (const version of [TESTED_CUA_DRIVER, "0.78.2", "0.80.0", "1.0.0", undefined]) {
      assert.equal(computer(version)?.level, "ok", version);
      assert.equal(computer(version)?.info, undefined, version);
    }
    assert.equal(computer("0.77.9")?.level, "warn");
    const zh = doctorChecks({ home, status: s, live, env, tools: NO_TOOLS, language: "zh-CN" });
    assert.match(zh.find((c) => c.id === "agent-device")?.detail ?? "", /^可选/);
    // Without the probe's answer the lines are left out.
    assert.equal(
      doctorChecks({ home, status: s, live, env }).some((c) => ids.includes(c.id)),
      false,
    );
  } finally {
    setGitAvailableForTests(undefined);
  }
});

test("the optional tools are looked for on the server's PATH, and gh is asked for a saved sign-in", async () => {
  const bin = scratch("doctor-tools-bin");
  const tool = (name: string, body = "exit 0") => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  const env = (extra: NodeJS.ProcessEnv = {}) => ({ PATH: bin, ...extra });
  assert.deepEqual(
    { ...(await optionalTools({ PATH: bin })), chrome: false },
    { gh: "missing", agentBrowser: false, agentDevice: false, cuaDriver: false, chrome: false, ffmpeg: false },
  );
  tool("gh", '[ "$1 $2" = "auth token" ] && [ -n "$SIGNED_IN" ] && echo t && exit 0; exit 1');
  tool("agent-browser");
  tool("agent-device");
  tool("ffmpeg");
  assert.equal((await optionalTools(env())).gh, "signed-out");
  assert.equal((await optionalTools(env())).ffmpeg, false);
  tool("ffprobe");
  tool("cua-driver", '[ "$1" = "--version" ] && echo "cua-driver 0.73.0"');
  const found = await optionalTools(env({ SIGNED_IN: "1" }));
  assert.equal(found.cuaDriverVersion, "0.73.0");
  // A driver that does not say its version is found all the same, without one.
  tool("cua-driver", "exit 1");
  const silent = await optionalTools(env());
  assert.equal(silent.cuaDriver, true);
  assert.equal(silent.cuaDriverVersion, undefined);
  assert.equal(found.gh, "signed-in");
  assert.equal(found.agentBrowser, true);
  assert.equal(found.agentDevice, true);
  assert.equal(found.cuaDriver, true);
  assert.equal(found.ffmpeg, true);
});
