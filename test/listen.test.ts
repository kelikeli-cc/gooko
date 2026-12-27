// Where the client API listens: loopback unless the settings say otherwise, GOOKO_BIND over them, a live switch that keeps open connections, and pairing another device opening it to the network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import WebSocket from "ws";
import { ConversationHost } from "../src/conversations.ts";
import { saveSettingsRequest } from "../src/gooko/settings-requests.ts";
import { type GookoHome, gookoHome, prepareHome } from "../src/home.ts";
import { pairingUrls, reachableLanAddresses } from "../src/pairing.ts";
import { PROTOCOL_VERSION, type ServerMessage } from "../src/protocol.ts";
import { type RunningServer, startServer } from "../src/server.ts";
import { startListeners } from "../src/server-listen.ts";
import { type ListenHost, listenAddress, loadSettings, openForPairing, pinListenOnNetwork, saveSettings } from "../src/settings.ts";
import { ensureTlsIdentity } from "../src/tls.ts";
import { freePort, scratch, TEST_USER, testStore, zhError } from "./helpers.ts";

const raw = (home: GookoHome) => JSON.parse(readFileSync(join(home.root, "settings.json"), "utf8")) as Record<string, unknown>;
const NO_BIND: NodeJS.ProcessEnv = {};
/** The rules of a Mac's server, wherever the test runs. */
const plainNic = (address: string) => ({ address, netmask: "", family: "IPv4" as const, mac: "", internal: false, cidr: null });
const MAC: ListenHost = { platform: "darwin", interfaces: { en0: [plainNic("192.168.1.20")] } };

/** A non-loopback IPv4 address of this machine, to reach a listener on every interface from (none: loopback only). */
const otherAddress = Object.values(networkInterfaces())
  .flat()
  .find((nic) => nic && nic.family === "IPv4" && !nic.internal)?.address;

test("a home listens on its own computer alone until its settings say otherwise, one from before the setting too", () => {
  const fresh = gookoHome({ GOOKO_HOME: scratch("listen-new") });
  prepareHome(fresh);
  assert.equal(pinListenOnNetwork(fresh), false);
  assert.equal(raw(fresh).listenOnNetwork, false);
  assert.equal(loadSettings(fresh, NO_BIND).listenOnNetwork, false);
  assert.deepEqual(listenAddress(fresh, NO_BIND), { address: "127.0.0.1", source: "settings" });

  // Settings from before: no key. Written once, so that the file shows what is in force.
  const old = gookoHome({ GOOKO_HOME: scratch("listen-old") });
  prepareHome(old);
  writeFileSync(join(old.root, "settings.json"), `${JSON.stringify({ model: "a/one" })}\n`);
  pinListenOnNetwork(old);
  assert.equal(raw(old).listenOnNetwork, false);
  assert.equal(raw(old).model, "a/one");
  assert.deepEqual(listenAddress(old, NO_BIND), { address: "127.0.0.1", source: "settings" });
  saveSettings(old, { listenOnNetwork: true });
  assert.equal(pinListenOnNetwork(old), false);
  assert.deepEqual(listenAddress(old, NO_BIND), { address: "0.0.0.0", source: "settings" }, "a choice once made is kept");

  // Only an install that is not new is to be told that its other devices can no longer connect.
  const dbOnly = gookoHome({ GOOKO_HOME: scratch("listen-db-only") });
  prepareHome(dbOnly);
  writeFileSync(join(dbOnly.root, "server", "app.sqlite"), "");
  assert.equal(pinListenOnNetwork(dbOnly), true);
  assert.equal(raw(dbOnly).listenOnNetwork, false);

  // A file that does not read is left alone, and opens nothing: it may have said to keep the server closed.
  const broken = gookoHome({ GOOKO_HOME: scratch("listen-broken") });
  prepareHome(broken);
  writeFileSync(join(broken.root, "settings.json"), "{not json");
  pinListenOnNetwork(broken);
  assert.equal(readFileSync(join(broken.root, "settings.json"), "utf8"), "{not json");
  assert.equal(loadSettings(broken, NO_BIND).listenOnNetwork, false);
});

test("GOOKO_BIND wins over the setting, and pairing leaves it as it is", () => {
  const home = gookoHome({ GOOKO_HOME: scratch("listen-env") });
  prepareHome(home);
  pinListenOnNetwork(home);
  assert.deepEqual(listenAddress(home, { GOOKO_BIND: "0.0.0.0" }), { address: "0.0.0.0", source: "env" });
  assert.equal(loadSettings(home, { GOOKO_BIND: "0.0.0.0" }).listenOnNetwork, true);
  saveSettings(home, { listenOnNetwork: true });
  assert.deepEqual(listenAddress(home, { GOOKO_BIND: "127.0.0.1" }), { address: "127.0.0.1", source: "env" });
  assert.equal(loadSettings(home, { GOOKO_BIND: "127.0.0.1" }).listenOnNetwork, false);

  saveSettings(home, { listenOnNetwork: false });
  const forced = openForPairing(home, { GOOKO_BIND: "127.0.0.1" });
  assert.deepEqual(forced, { address: "127.0.0.1", source: "env", turnedOn: false });
  assert.equal(raw(home).listenOnNetwork, false, "GOOKO_BIND decides: the setting is not touched");

  // By the setting alone, pairing another device lets it onto the network (`node src/cli.ts pair` and the app's).
  assert.deepEqual(openForPairing(home, NO_BIND, MAC), { address: "0.0.0.0", source: "settings", turnedOn: true });
  assert.equal(raw(home).listenOnNetwork, true);
  assert.deepEqual(openForPairing(home, NO_BIND, MAC), { address: "0.0.0.0", source: "settings", turnedOn: false });
});

test("pairing links offer only the addresses listened on", () => {
  const nic = (address: string, internal = false) => ({
    address,
    netmask: "255.255.255.0",
    family: "IPv4" as const,
    mac: "00:00:00:00:00:00",
    internal,
    cidr: `${address}/24`,
  });
  const nics = { lo0: [nic("127.0.0.1", true)], en0: [nic("192.168.1.20")], utun4: [nic("100.64.0.3")] };
  const all = ["wss://192.168.1.20:4801", "wss://100.64.0.3:4801", "wss://host.local:4801"];
  assert.deepEqual(pairingUrls(4801, [], {}, nics, "Host", "0.0.0.0"), all);
  assert.deepEqual(pairingUrls(4801, [], {}, nics, "Host"), all, "every interface unless told otherwise");
  assert.deepEqual(pairingUrls(4801, [], {}, nics, "Host", "127.0.0.1"), []);
  // A tunnel or proxy that ends on this Mac still reaches loopback.
  assert.deepEqual(pairingUrls(4801, ["wss://host.example.com:443"], {}, nics, "Host", "127.0.0.1"), ["wss://host.example.com"]);
  assert.deepEqual(pairingUrls(4801, [], {}, nics, "Host", "192.168.1.20"), ["wss://192.168.1.20:4801"]);
  assert.deepEqual(reachableLanAddresses("127.0.0.1", nics), []);
  assert.deepEqual(reachableLanAddresses("::", nics), ["192.168.1.20", "100.64.0.3"]);
});

test("a server that is no Mac opens on its mesh VPN address alone, and only its own machine opens it further", () => {
  const onVps: ListenHost = { platform: "linux", interfaces: { eth0: [plainNic("203.0.113.7")] } };
  const onMesh: ListenHost = { platform: "linux", interfaces: { eth0: [plainNic("203.0.113.7")], tailscale0: [plainNic("100.64.0.3")] } };
  const newHome = (name: string) => {
    const home = gookoHome({ GOOKO_HOME: scratch(name) });
    prepareHome(home);
    return home;
  };

  // Settings written before the first start, or a file that does not read, open nothing.
  const prepared = newHome("listen-linux-prepared");
  writeFileSync(join(prepared.root, "settings.json"), `${JSON.stringify({ model: "a/one" })}\n`);
  assert.equal(listenAddress(prepared, NO_BIND).address, "127.0.0.1");
  pinListenOnNetwork(prepared);
  assert.equal(listenAddress(prepared, NO_BIND).address, "127.0.0.1");
  const broken = newHome("listen-linux-broken");
  writeFileSync(join(broken.root, "settings.json"), "{not json");
  assert.equal(listenAddress(broken, NO_BIND).address, "127.0.0.1");

  // Pairing on a machine with a public address alone leaves it closed; with a mesh VPN it opens there and only there.
  const vps = newHome("listen-linux-vps");
  pinListenOnNetwork(vps);
  assert.deepEqual(openForPairing(vps, NO_BIND, onVps), { address: "127.0.0.1", source: "settings", turnedOn: false });
  assert.equal(raw(vps).listenOnNetwork, false);
  assert.deepEqual(openForPairing(vps, NO_BIND, onMesh), { address: "100.64.0.3", source: "settings", turnedOn: true });
  assert.equal(listenAddress(vps, NO_BIND).address, "100.64.0.3", "kept while the VPN is down");

  // An address chosen on the machine is what pairing and Settings turn on again.
  saveSettings(vps, { listenOnNetwork: false, listenOn: "0.0.0.0" });
  assert.deepEqual(openForPairing(vps, NO_BIND, onVps), { address: "0.0.0.0", source: "settings", turnedOn: true });
});

test("a rented Mac with a public address opens no more than a Linux server does", () => {
  const home = (name: string) => {
    const home = gookoHome({ GOOKO_HOME: scratch(name) });
    prepareHome(home);
    pinListenOnNetwork(home);
    return home;
  };
  const rented = { en0: [plainNic("203.0.113.7")], en1: [plainNic("192.168.1.20")] };
  const closed = home("listen-mac-public");
  assert.deepEqual(openForPairing(closed, NO_BIND, { platform: "darwin", interfaces: rented }), {
    address: "127.0.0.1",
    source: "settings",
    turnedOn: false,
  });
  const mesh = { ...rented, utun4: [plainNic("100.64.0.3")] };
  assert.equal(openForPairing(closed, NO_BIND, { platform: "darwin", interfaces: mesh }).address, "100.64.0.3");

  // At home, the mesh VPN beside the Wi-Fi changes nothing.
  const atHome = { en0: [plainNic("192.168.1.20")], utun4: [plainNic("100.64.0.3")] };
  assert.equal(openForPairing(home("listen-mac-home"), NO_BIND, { platform: "darwin", interfaces: atHome }).address, "0.0.0.0");
});

/** An authenticated client: its welcome, and the next message it is sent. */
function connect(address: string, port: number, token: string) {
  return new Promise<{ ws: WebSocket; welcome: ServerMessage; next: () => Promise<ServerMessage> }>((resolve, reject) => {
    const ws = new WebSocket(`wss://${address}:${port}`, { rejectUnauthorized: false });
    const queue: ServerMessage[] = [];
    const waiters: ((message: ServerMessage) => void)[] = [];
    const next = () => (queue.length > 0 ? Promise.resolve(queue.shift()!) : new Promise<ServerMessage>((res) => waiters.push(res)));
    ws.on("message", (data) => {
      const message = JSON.parse(String(data)) as ServerMessage;
      const waiter = waiters.shift();
      if (waiter) waiter(message);
      else queue.push(message);
    });
    ws.on("error", reject);
    ws.on("open", async () => {
      ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL_VERSION, token, platform: "ios" }));
      resolve({ ws, welcome: await next(), next });
    });
  });
}

/** Whether a TLS WebSocket can be opened at the address now (refused: false). */
const reachable = (address: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const ws = new WebSocket(`wss://${address}:${port}`, { rejectUnauthorized: false });
    ws.on("open", () => {
      ws.close();
      resolve(true);
    });
    ws.on("error", () => resolve(false));
  });

async function request(client: Awaited<ReturnType<typeof connect>>, method: string, params: Record<string, unknown> = {}) {
  const key = `k-${Math.random()}`;
  client.ws.send(JSON.stringify({ t: "request", key, method, params }));
  for (;;) {
    const message = await client.next();
    if (message.t === "response" && message.key === key) return message;
  }
}

async function serverFor(name: string, env: NodeJS.ProcessEnv = NO_BIND) {
  const dir = scratch(name);
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  pinListenOnNetwork(home);
  const store = testStore(join(dir, "server", "app.sqlite"));
  const conversations = new ConversationHost(home, store, { model: "anthropic/claude-sonnet-4-6" });
  const tls = ensureTlsIdentity(join(dir, "tls"));
  const port = await freePort();
  const server: RunningServer = await startServer({
    host: conversations,
    store,
    tls,
    port,
    bind: listenAddress(home, env).address,
    listen: {
      wanted: () => listenAddress(home, env),
      openForPairing: () => openForPairing(home, env, MAC),
      setOnNetwork: (on) => saveSettings(home, { listenOnNetwork: on }),
    },
    publicUrls: () => loadSettings(home).publicUrls,
    localSecret: "s".repeat(64),
  });
  return { home, store, port, server };
}

test("switching where it listens keeps open connections and accepts on the new address", async () => {
  const { home, store, port, server } = await serverFor("listen-switch");
  try {
    assert.equal(server.listenAddress(), "127.0.0.1");
    if (otherAddress) assert.equal(await reachable(otherAddress, port), false, "a new home is not on the network");
    const device = store.registerDevice("iPhone");
    const first = await connect("127.0.0.1", port, device.token);
    assert.equal(first.welcome.t, "welcome");
    if (first.welcome.t === "welcome") assert.deepEqual(first.welcome.host?.lanAddresses, [], "nothing else to try while on loopback");

    saveSettings(home, { listenOnNetwork: true });
    assert.equal(await server.applyListen(), "0.0.0.0");
    // The connection made before is still answered.
    const answer = await request(first, "client.setState", { state: "present" });
    assert.equal(answer.t === "response" && answer.error, undefined);
    assert.equal(await reachable("127.0.0.1", port), true);
    if (otherAddress) {
      const second = await connect(otherAddress, port, device.token);
      assert.equal(second.welcome.t, "welcome");
      if (second.welcome.t === "welcome") assert.ok(second.welcome.host?.lanAddresses.includes(otherAddress));
      saveSettings(home, { listenOnNetwork: false });
      assert.equal(await server.applyListen(), "127.0.0.1");
      // Both stay; only new connections from elsewhere are refused.
      assert.equal(second.ws.readyState, WebSocket.OPEN);
      const again = await request(second, "client.setState", { state: "away" });
      assert.equal(again.t === "response" && again.error, undefined);
      assert.equal(await reachable(otherAddress, port), false);
      second.ws.close();
    } else {
      saveSettings(home, { listenOnNetwork: false });
      assert.equal(await server.applyListen(), "127.0.0.1");
    }
    assert.equal(first.ws.readyState, WebSocket.OPEN);
    assert.equal(await reachable("127.0.0.1", port), true);
    first.ws.close();
  } finally {
    await server.close();
  }
});

test("an address that can't be listened on keeps the old listener and reports why", async () => {
  // 192.0.2.0/24 is for documentation: no interface has .254 here (eth0 may hold another of its addresses).
  const env = { GOOKO_BIND: "127.0.0.1" };
  const { port, server } = await serverFor("listen-fail", env);
  try {
    env.GOOKO_BIND = "192.0.2.254";
    await assert.rejects(() => server.applyListen(), /EADDRNOTAVAIL|EINVAL/);
    assert.equal(server.listenAddress(), "127.0.0.1");
    assert.equal(await reachable("127.0.0.1", port), true);
    // The next switch works from there.
    env.GOOKO_BIND = "0.0.0.0";
    assert.equal(await server.applyListen(), "0.0.0.0");
    assert.equal(await reachable("127.0.0.1", port), true);
  } finally {
    await server.close();
  }
});

test("listening on one address keeps loopback beside it, for the updater and the CLI", { skip: !otherAddress }, async () => {
  const { home, port, server } = await serverFor("listen-one-address");
  try {
    saveSettings(home, { listenOnNetwork: true, listenOn: otherAddress });
    assert.equal(await server.applyListen(), otherAddress);
    assert.equal(await reachable(otherAddress!, port), true);
    assert.equal(await reachable("127.0.0.1", port), true);
    saveSettings(home, { listenOnNetwork: false });
    assert.equal(await server.applyListen(), "127.0.0.1");
    assert.equal(await reachable(otherAddress!, port), false);
  } finally {
    await server.close();
  }
});

test("a server whose one address is not there yet at boot starts on loopback and takes it when it comes", { skip: !otherAddress }, async () => {
  const port = await freePort();
  const dir = scratch("listen-late");
  let there = false;
  const listeners = await startListeners({
    tls: ensureTlsIdentity(join(dir, "tls")),
    port,
    first: "192.0.2.254",
    // The address comes up later: until then the machine does not have it.
    bindTo: (address) => (address === "192.0.2.254" && there ? otherAddress! : address),
    retryMs: 20,
    onRequest: (_request, response) => response.end(),
    onUpgrade: (_request, socket) => socket.destroy(),
  });
  try {
    assert.equal(listeners.address(), "127.0.0.1");
    there = true;
    while (listeners.address() !== "192.0.2.254") await new Promise((resolve) => setTimeout(resolve, 10));
  } finally {
    await listeners.close();
  }
});

test("pairing another device lets a loopback server onto the network; the host's own app does not", async () => {
  const { home, store, port, server } = await serverFor("listen-pair");
  try {
    // "Use on this Mac": the host's app pairs over loopback with the local secret, and the server stays local.
    const paired = await new Promise<ServerMessage>((resolve, reject) => {
      const ws = new WebSocket(`wss://127.0.0.1:${port}`, { rejectUnauthorized: false });
      ws.on("error", reject);
      ws.on("open", () => ws.send(JSON.stringify({ t: "pair_local", secret: "s".repeat(64), name: "Mac" })));
      ws.on("message", (data) => {
        resolve(JSON.parse(String(data)) as ServerMessage);
        ws.close();
      });
    });
    assert.equal(paired.t, "paired");
    assert.equal(raw(home).listenOnNetwork, false);
    assert.equal(server.listenAddress(), "127.0.0.1");

    // A member can't open the owner's host: they are told to ask.
    const bob = store.accounts.createMember("Bob");
    const bobDevice = store.redeemPairingCode(store.createPairingCode(bob.id, 60_000), "iPhone");
    assert.ok(bobDevice.ok);
    const member = await connect("127.0.0.1", port, bobDevice.token);
    const refused = await request(member, "devices.createPairing");
    assert.match(String(refused.t === "response" && refused.error?.message), /Only the computer running Gooko can connect/);
    assert.equal(raw(home).listenOnNetwork, false);
    member.ws.close();

    // The owner's "Pair a device".
    const owner = await connect("127.0.0.1", port, store.registerDevice("Mac").token);
    const offer = await request(owner, "devices.createPairing");
    assert.equal(offer.t === "response" && offer.error, undefined);
    assert.equal(raw(home).listenOnNetwork, true);
    assert.equal(server.listenAddress(), "0.0.0.0");
    const urls = offer.t === "response" ? (offer.result as { urls: string[] }).urls : [];
    if (otherAddress) {
      assert.ok(urls.includes(`wss://${otherAddress}:${port}`));
      assert.equal(await reachable(otherAddress, port), true);
    }
    assert.ok(!urls.some((url) => url.includes("127.0.0.1")));
    owner.ws.close();
  } finally {
    await server.close();
  }
});

test("a mistyped address for a pairing link opens nothing", () => {
  const home = gookoHome({ GOOKO_HOME: scratch("pair-url") });
  prepareHome(home);
  // Closed, with an address that pairing another device would open.
  saveSettings(home, { listenOnNetwork: false, listenOn: "0.0.0.0" });
  const { GOOKO_BIND: _bind, ...env } = process.env;
  const pair = (...args: string[]) =>
    spawnSync(process.execPath, ["src/cli.ts", "pair", ...args], { env: { ...env, GOOKO_HOME: home.root }, encoding: "utf8" });
  assert.equal(pair("--url", "https//gooko.example.com").status, 1);
  assert.equal(raw(home).listenOnNetwork, false);
  assert.equal(pair("--url", "wss://gooko.example.com:4801").status, 0);
  assert.equal(raw(home).listenOnNetwork, false);
  assert.equal(pair().status, 0);
  assert.equal(raw(home).listenOnNetwork, true);
});

test("the host's own app can pair as often as it likes; wrong secrets are limited", async () => {
  const { port, server } = await serverFor("listen-pair-again");
  const pair = (secret: string) =>
    new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`wss://127.0.0.1:${port}`, { rejectUnauthorized: false });
      ws.on("error", reject);
      ws.on("open", () => ws.send(JSON.stringify({ t: "pair_local", secret, name: "Mac" })));
      ws.on("message", (data) => {
        const reply = JSON.parse(String(data)) as ServerMessage;
        resolve(reply.t === "pair_failed" ? reply.reason : reply.t);
        ws.close();
      });
    });
  const right = "s".repeat(64);
  try {
    // Back and forth in first-run setup pairs anew each time.
    for (let i = 0; i < 15; i++) assert.equal(await pair(right), "paired");
    for (let i = 0; i < 10; i++) assert.equal(await pair("wrong"), "unauthorized");
    assert.equal(await pair("wrong"), "rate_limited");
    assert.equal(await pair(right), "paired");
  } finally {
    await server.close();
  }
});

test("a server GOOKO_BIND keeps on loopback says so instead of a link no device can use", async () => {
  const { home, store, port, server } = await serverFor("listen-pair-env", { GOOKO_BIND: "127.0.0.1" });
  try {
    const owner = await connect("127.0.0.1", port, store.registerDevice("Mac").token);
    const refused = await request(owner, "devices.createPairing");
    assert.match(String(refused.t === "response" && refused.error?.message), /only listens on its own computer: GOOKO_BIND=127\.0\.0\.1/);
    assert.equal(server.listenAddress(), "127.0.0.1");
    // A remote access URL (a tunnel ending on this Mac) is a way in: the link carries it alone.
    saveSettings(home, { publicUrls: ["wss://host.example.com:443"] });
    const offer = await request(owner, "devices.createPairing");
    assert.equal(offer.t === "response" && offer.error, undefined);
    assert.deepEqual(offer.t === "response" && (offer.result as { urls: string[] }).urls, ["wss://host.example.com"]);
    assert.equal(server.listenAddress(), "127.0.0.1");
    owner.ws.close();
  } finally {
    await server.close();
  }
});

test("Settings saves listenOnNetwork for the owner, and refuses it while GOOKO_BIND decides", async () => {
  const dir = scratch("listen-save");
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  pinListenOnNetwork(home);
  const store = testStore(join(dir, "server", "app.sqlite"));
  // The address was chosen on the machine itself: a server that is no Mac opens to no other from Settings.
  saveSettings(home, { listenOn: "0.0.0.0" });
  const ctx = { home, store, host: { recycle: async () => undefined }, assistants: () => [], modelsReady: () => undefined } as never;
  const owner = { userId: TEST_USER, role: "owner", deviceId: "d", deviceName: "Mac", isLocal: true, platform: "macos", remoteAddress: "" } as never;
  const before = process.env.GOOKO_BIND;
  try {
    delete process.env.GOOKO_BIND;
    await saveSettingsRequest(ctx, { listenOnNetwork: true }, owner);
    assert.equal(raw(home).listenOnNetwork, true);
    await assert.rejects(() => saveSettingsRequest(ctx, { listenOnNetwork: "yes" }, owner), /listenOnNetwork must be a boolean/);
    process.env.GOOKO_BIND = "127.0.0.1";
    await assert.rejects(() => saveSettingsRequest(ctx, { listenOnNetwork: false }, owner), zhError(/GOOKO_BIND/));
    assert.equal(raw(home).listenOnNetwork, true);
  } finally {
    if (before === undefined) delete process.env.GOOKO_BIND;
    else process.env.GOOKO_BIND = before;
  }
});
