// The proxy's scope (src/home.ts): a Pi process always has the proxy, so a model request has no other way out; what the
// server sends out itself has it only when the owner lets everything through it.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ConversationHost } from "../src/conversations.ts";
import { conversationEnv, gookoHome, hostProxy, piEnv, serverEnv } from "../src/home.ts";
import { workerEnv } from "../src/model-auth/manager.ts";
import { checkProxy } from "../src/proxy-check.ts";
import { loadSettings, saveSettings } from "../src/settings.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

const PROXY = "http://10.0.0.1:7890";
const KEYS = ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"];
const NAMES = [...KEYS, "ALL_PROXY", "all_proxy"];
// What the machine that runs these tests has of its own.
const dropProxy = () => {
  for (const name of [...NAMES, "NO_PROXY", "no_proxy"]) delete process.env[name];
};
dropProxy();

test("a Pi process has the proxy whatever its scope; the server's own git, gh and scripts only when the owner lets them", () => {
  const root = scratch("proxy-scope");
  const home = gookoHome({ GOOKO_HOME: root });
  saveSettings(home, { httpProxy: PROXY });
  assert.equal(loadSettings(home).httpProxyScope, "conversations", "conversations only, unless the owner says otherwise");
  for (const key of KEYS) {
    assert.equal(piEnv(home)[key], PROXY, "a model request has no way out but the proxy");
    assert.equal(workerEnv(home)[key], PROXY, "the same for signing in and the model test");
    assert.equal(serverEnv(home)[key], undefined);
  }
  assert.equal(serverEnv(home).NO_PROXY, undefined);
  assert.equal(serverEnv(home).GOOKO_HOME, root, "the rest of the environment stays");
  assert.equal(hostProxy(home), undefined, "APNs and the host's app updates use the host's own network");

  saveSettings(home, { httpProxyScope: "all" });
  for (const key of KEYS) {
    assert.equal(piEnv(home)[key], PROXY);
    assert.equal(serverEnv(home)[key], PROXY);
  }
  assert.equal(hostProxy(home), PROXY);

  // The scope also holds for a proxy the host's environment decides.
  const fromEnv = gookoHome({ GOOKO_HOME: root, GOOKO_HTTP_PROXY: "http://10.0.0.2:1" });
  assert.equal(piEnv(fromEnv).HTTPS_PROXY, "http://10.0.0.2:1");
  assert.equal(serverEnv(fromEnv).HTTPS_PROXY, "http://10.0.0.2:1");
  saveSettings(home, { httpProxyScope: "conversations" });
  assert.equal(piEnv(fromEnv).HTTPS_PROXY, "http://10.0.0.2:1");
  assert.equal(serverEnv(fromEnv).HTTPS_PROXY, undefined);
  assert.equal(hostProxy(fromEnv), undefined);

  // Anything else in settings.json reads as conversations only.
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "settings.json"), JSON.stringify({ httpProxy: PROXY, httpProxyScope: "some" }));
  assert.equal(loadSettings(home).httpProxyScope, "conversations");
  assert.equal(serverEnv(home).HTTPS_PROXY, undefined);
});

test("a proxy only the host's own environment names is used by no conversation, nor by the server's git once the owner chose to go directly", (t) => {
  const HOST = "http://10.0.0.9:3128";
  t.after(dropProxy);
  for (const name of NAMES) process.env[name] = HOST;
  const home = gookoHome({ GOOKO_HOME: scratch("proxy-of-the-host") });
  const named = (env: NodeJS.ProcessEnv) => NAMES.filter((name) => env[name] === HOST);
  // Nothing asked yet: git reaches the network the way this host does.
  assert.deepEqual([named(conversationEnv(home)), named(serverEnv(home))], [[], NAMES]);
  saveSettings(home, { httpProxy: null });
  assert.deepEqual([named(conversationEnv(home)), named(serverEnv(home))], [[], []]);
  // A proxy for conversations only leaves git on the host's own network.
  saveSettings(home, { httpProxy: PROXY });
  assert.equal(conversationEnv(home).HTTPS_PROXY, PROXY);
  assert.deepEqual(named(serverEnv(home)), NAMES);
});

test("a proxy test reaches the model providers through the proxy and says what it reached without it", async () => {
  const through: Record<string, string | undefined> = {};
  const curl = async (args: string[], env: NodeJS.ProcessEnv) => {
    through[args.at(-1) ?? ""] = env === process.env ? undefined : env.https_proxy;
    return { stdout: "200" };
  };
  const direct = (results: Awaited<ReturnType<typeof checkProxy>>) => results.filter((r) => r.direct).map((r) => r.name);

  // For conversations only: GitHub is checked the way the server reaches it then, and the result says so.
  assert.deepEqual(direct(await checkProxy(PROXY, "conversations", 1, curl)), ["GitHub"]);
  assert.deepEqual(through, {
    "https://api.anthropic.com": PROXY,
    "https://api.openai.com": PROXY,
    "https://generativelanguage.googleapis.com": PROXY,
    "https://github.com": undefined,
  });
  assert.deepEqual(direct(await checkProxy(PROXY, "all", 1, curl)), []);
  assert.equal(through["https://github.com"], PROXY);
  // No proxy at all: nothing is marked, there is no proxy it went around.
  assert.deepEqual(direct(await checkProxy(undefined, "conversations", 1, curl)), []);
});

test("a conversation that is starting when the proxy changes is marked to relaunch, not taken for up to date", async () => {
  const dir = scratch("proxy-recycle");
  const store = testStore(join(dir, "app.sqlite"));
  const host = new ConversationHost(testHome(dir), store, { model: "t/m" });
  let entered: (() => void) | undefined;
  let stop: (() => void) | undefined;
  const launching = new Promise<void>((resolve) => {
    entered = resolve;
  });
  host.setHooks({
    // The start stays here, as it does while the child's launch is prepared; it never gets as far as a process.
    launch: () =>
      new Promise((_, reject) => {
        entered?.();
        stop = () => reject(new Error("stopped by the test"));
      }),
  });
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "s-start", kind: "session", cwd: dir, title: "Start", status: "ready" });
  assert.equal(await host.recycle("s-start"), true, "nothing running, nothing starting: the next start reads the new settings");
  const command = host.command("k1", "s-start", { type: "prompt", message: "hello" }, undefined, { kind: "owner" });
  await launching;
  assert.equal(await host.recycle("s-start"), false, "the start may have read the old settings already");
  stop?.();
  const ack = await command;
  assert.equal(ack.t === "ack" && ack.status, "failed");
});
