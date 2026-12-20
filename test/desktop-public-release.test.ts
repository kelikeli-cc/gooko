// The public release feed (apps/desktop/electron/public-release.ts): its manifest, how the updater reads it, and the host
// telling the desktop app on its own Mac which proxy to take.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import WebSocket from "ws";
import type { DesktopUpdateState } from "../apps/desktop/src/clientTypes.ts";
import { ConversationHost } from "../src/conversations.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import type { ServerMessage } from "../src/protocol.ts";
import { startServer } from "../src/server.ts";
import { ensureTlsIdentity } from "../src/tls.ts";
import { scratch, testStore } from "./helpers.ts";

const require = createRequire(import.meta.url);
const { betaFeedUrl, fetchPublicRelease, parsePublicRelease, releaseFeedUrl } = require("../apps/desktop/electron/public-release.ts");
const { createDesktopUpdater } = require("../apps/desktop/electron/updater.ts");
const { createUpdateNet } = require("../apps/desktop/electron/http-download.ts");

const SHA = "b".repeat(64);
const BASE = "https://github.com/acme/app/releases/download/v0.2.0-7";
const release = (build: number, extra: Record<string, unknown> = {}) => ({
  version: "0.2.0",
  build,
  arch: process.arch === "x64" ? "x64" : "arm64",
  platform: "darwin",
  sha256: SHA,
  size: 1000,
  notes: "Fixes",
  localizedNotes: { "zh-CN": "修复" },
  publishedAt: "2026-12-12T00:00:00Z",
  zipPath: `${BASE}/Gooko-darwin-arm64.zip`,
  dmgPath: `${BASE}/Gooko.dmg`,
  aarPath: `${BASE}/Gooko-darwin-arm64.aar`,
  aarSha256: SHA,
  aarSize: 900,
  delta: { manifestPath: `${BASE}/d.json`, manifestSha256: SHA, manifestSize: 10, packPath: `${BASE}/d.pack`, packSize: 20, blockSize: 4 },
  ...extra,
});

test("the public manifest: every file an https address, all of a group or none of it", () => {
  const ok = parsePublicRelease(release(7));
  assert.equal(ok?.zipPath, `${BASE}/Gooko-darwin-arm64.zip`);
  assert.deepEqual(ok?.localizedNotes, { "zh-CN": "修复" });
  assert.equal(ok?.delta?.packSize, 20);
  // Paths, plain http and credentials in the address are not for the public feed.
  for (const zipPath of ["/desktop/Gooko-darwin-arm64.zip", "http://example.com/a.zip", "https://me:pw@example.com/a.zip"]) {
    assert.equal(parsePublicRelease(release(7, { zipPath })), undefined, zipPath);
  }
  assert.equal(parsePublicRelease(release(7, { dmgPath: "/desktop/Gooko.dmg" })), undefined);
  assert.equal(parsePublicRelease(release(7, { aarSha256: undefined })), undefined);
  assert.equal(parsePublicRelease(release(7, { delta: { ...release(7).delta, packPath: "/desktop/d.pack" } })), undefined);
  assert.equal(parsePublicRelease(release(7, { build: 0 })), undefined);
  assert.equal(parsePublicRelease(release(7, { sha256: "nope" })), undefined);
  const { aarPath: _a, aarSha256: _b, aarSize: _c, delta: _d, dmgPath: _e, ...bare } = release(7);
  assert.ok(parsePublicRelease(bare), "only the zip is required");
});

test("the notes are kept whole up to a release's limit, 4000 characters each", () => {
  const long = "a".repeat(4000);
  const parsed = parsePublicRelease(release(7, { notes: long, localizedNotes: { "zh-CN": `${"中".repeat(4000)}多` } }));
  assert.equal(parsed?.notes, long);
  assert.equal(parsed?.localizedNotes?.["zh-CN"], "中".repeat(4000));
});

test("the feed's address: the environment, else the app's package.json; https only", () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-feed-url-"));
  try {
    assert.equal(releaseFeedUrl(dir, {}), undefined);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ gookoReleaseFeed: "https://example.com/latest.json" }));
    assert.equal(releaseFeedUrl(dir, {}), "https://example.com/latest.json");
    assert.equal(releaseFeedUrl(dir, { GOOKO_RELEASE_FEED: "" }), undefined, "an empty variable turns it off");
    assert.equal(releaseFeedUrl(dir, { GOOKO_RELEASE_FEED: "https://mirror.example/latest.json" }), "https://mirror.example/latest.json");
    assert.equal(releaseFeedUrl(dir, { GOOKO_RELEASE_FEED: "http://example.com/latest.json" }), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reading the feed: nothing published is no release, anything else wrong is an error", async () => {
  const answer = (status: number, body: unknown) => async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  const url = "https://example.com/latest.json";
  assert.equal(await fetchPublicRelease({ url, fetch: answer(404, "Not Found") }), undefined);
  assert.equal((await fetchPublicRelease({ url, fetch: answer(200, release(7)) }))?.build, 7);
  await assert.rejects(fetchPublicRelease({ url, fetch: answer(500, "") }), /500/);
  await assert.rejects(fetchPublicRelease({ url, fetch: answer(200, { version: "x" }) }), /not a release/);
  await assert.rejects(fetchPublicRelease({ url, fetch: answer(200, "<html>") }));
});

test("the updater offers the public release for this Mac, asks the host for the proxy first, and says when the feed fails", {
  skip: process.platform !== "darwin",
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-updater-public-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "0.2.0", gookoBuild: 5, gookoReleaseFeed: "https://example.com/latest.json" }));
  const saved = process.env.GOOKO_RELEASE_FEED;
  delete process.env.GOOKO_RELEASE_FEED;
  try {
    const order: string[] = [];
    let proxy: () => Promise<void> = async () => void order.push("host");
    let feed: () => Promise<Response> = async () => new Response(JSON.stringify(release(7)));
    const fetched: string[] = [];
    const handlers = new Map<string, () => Promise<{ phase: string; release?: { build: number }; error?: string }>>();
    const updater = createDesktopUpdater({
      app: { getAppPath: () => dir, isPackaged: false },
      ipcMain: { handle: (name: string, fn: never) => handlers.set(name, fn) },
      net: {
        fetch: (url: string) => {
          fetched.push(url);
          order.push("feed");
          return feed();
        },
      },
      trusted: () => true,
      refreshProxy: () => proxy(),
      onStateChange: () => undefined,
    });
    const check = () => handlers.get("gooko:checkForUpdate")!();

    let state = await check();
    assert.deepEqual([state.phase, state.release?.build], ["available", 7]);
    assert.deepEqual(fetched, ["https://example.com/latest.json"]);
    // The host first: on the host Mac its answer sets the proxy the feed's request takes.
    assert.deepEqual(order, ["host", "feed"]);
    feed = async () => new Response(JSON.stringify(release(10)));
    assert.equal((await check()).release?.build, 10);

    // Not connected to a host: the public feed answers alone.
    proxy = async () => {
      throw new Error("Not connected");
    };
    state = await check();
    assert.deepEqual([state.phase, state.release?.build, state.error], ["available", 10, undefined]);
    // A feed that cannot be read: said, not "up to date".
    proxy = async () => undefined;
    feed = async () => new Response("", { status: 502 });
    state = await check();
    assert.deepEqual([state.phase, state.error], ["error", "Couldn’t reach the update feed. Check the network and try again."]);
    feed = async () => {
      throw new TypeError("fetch failed");
    };
    state = await check();
    assert.deepEqual([state.phase, state.error], ["error", "Couldn’t reach the update feed. Check the network and try again."]);
    // A build for another kind of Mac is not offered.
    const other = process.arch === "x64" ? "arm64" : "x64";
    feed = async () => new Response(JSON.stringify({ ...release(20), arch: other }));
    assert.deepEqual([(await check()).phase, updater.getState().release], ["idle", undefined]);

    // Nothing published: nothing newer than the running build 5.
    feed = async () => new Response("Not Found", { status: 404 });
    assert.equal((await check()).phase, "idle");
    // The periodic read asks the host first too, then the feed.
    order.length = 0;
    proxy = async () => void order.push("host");
    feed = async () => new Response(JSON.stringify(release(11)));
    await updater.refreshPublic();
    assert.deepEqual(order, ["host", "feed"]);
    assert.equal(updater.getState().release.build, 11);
    // Of two reads of the feed, the one started last decides.
    const slow = Promise.withResolvers<Response>();
    feed = () => slow.promise;
    const first = updater.refreshPublic();
    await new Promise((resolve) => setImmediate(resolve));
    feed = async () => new Response(JSON.stringify(release(15)));
    await updater.refreshPublic();
    slow.resolve(new Response(JSON.stringify(release(14))));
    await first;
    assert.equal(updater.getState().release.build, 15);
  } finally {
    if (saved !== undefined) process.env.GOOKO_RELEASE_FEED = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("update traffic takes the proxy the host names, as scheme://host:port, else the system's", async () => {
  const set: unknown[] = [];
  const fetched: string[] = [];
  const partition = {
    setProxy: async (config: unknown) => void set.push(config),
    fetch: async (url: string) => {
      fetched.push(url);
      return new Response("ok");
    },
  };
  const { net, takeHostProxy } = createUpdateNet({
    app: { whenReady: async () => undefined },
    session: {
      fromPartition: (name: string) => {
        assert.equal(name, "gooko-updates");
        return partition;
      },
    },
  });
  await takeHostProxy({ proxy: "http://192.168.1.2:6152/" });
  await takeHostProxy({ proxy: "http://192.168.1.2:6152" });
  await takeHostProxy({ proxy: null });
  await takeHostProxy(undefined);
  await takeHostProxy({ proxy: "socks5://192.168.1.2:1080" });
  assert.deepEqual(set, [{ mode: "fixed_servers", proxyRules: "http://192.168.1.2:6152", proxyBypassRules: "<local>" }, { mode: "system" }]);
  await net.fetch("https://example.com/latest.json");
  assert.deepEqual(fetched, ["https://example.com/latest.json"]);
});

test("the host tells the desktop app on its own Mac which proxy its traffic takes", async () => {
  const dir = scratch("update-proxy-");
  const store = testStore(join(dir, "app.sqlite"));
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const host = new ConversationHost(home, store, { model: "anthropic/claude-sonnet-4-6" });
  const tls = ensureTlsIdentity(join(dir, "tls"));
  const device = store.registerDevice("Mac");
  const port = 18000 + Math.floor(Math.random() * 20000);
  let proxy: string | undefined = "http://192.168.1.2:6152";
  const localSecret = "s".repeat(64);
  const server = await startServer({ host, store, tls, port, bind: "127.0.0.1", homeRoot: dir, hostProxy: () => proxy, localSecret });
  const open = async (hello: object) => {
    const socket = new WebSocket(`wss://127.0.0.1:${port}`, { rejectUnauthorized: false });
    await new Promise<void>((resolve, reject) => {
      socket.once("message", () => resolve());
      socket.on("open", () => socket.send(JSON.stringify({ t: "hello", platform: "macos", ...hello })));
      socket.on("error", reject);
    });
    return socket;
  };
  // The app on the host's own Mac reads the host's local.json and shows its secret.
  const ws = await open({ token: device.token, localSecret });
  // A Mac that reaches the host through a tunnel ending there also arrives from the host's address; it holds no
  // credential of this host and says so.
  const remote = await open({ token: store.registerDevice("Laptop").token, localSecret: "" });
  // A client on the host that sends no secret at all is not the host's app either.
  const silent = await open({ token: store.registerDevice("No secret").token });
  try {
    const ask = (key: string, socket = ws) =>
      new Promise<unknown>((resolve) => {
        const on = (raw: unknown) => {
          const message = JSON.parse(String(raw)) as ServerMessage;
          if (message.t !== "response" || message.key !== key) return;
          socket.off("message", on);
          resolve(message.result);
        };
        socket.on("message", on);
        socket.send(JSON.stringify({ t: "request", key, method: "update_proxy", params: {} }));
      });
    assert.deepEqual(await ask("r1"), { proxy: "http://192.168.1.2:6152" });
    assert.deepEqual(await ask("r0", remote), { proxy: null }, "the host's proxy is for the app on the host, not for another Mac");
    assert.deepEqual(await ask("r00", silent), { proxy: null });
    proxy = undefined;
    assert.deepEqual(await ask("r2"), { proxy: null }, "direct: said, so an earlier proxy is dropped");
  } finally {
    ws.close();
    remote.close();
    silent.close();
    await server.close();
  }
});

test("the Beta channel's feed sits beside a GitHub Stable feed, and nowhere else", () => {
  assert.equal(
    betaFeedUrl("https://github.com/acme/app/releases/latest/download/latest.json"),
    "https://github.com/acme/app/releases/download/beta/latest.json",
  );
  for (const other of [undefined, "https://example.com/latest.json", "https://github.com/acme/app/releases/download/v1.0.0/latest.json"]) {
    assert.equal(betaFeedUrl(other), undefined, String(other));
  }
});

test("the Beta channel offers the newer of Stable's release and the newest beta; Stable never reads betas", {
  skip: process.platform !== "darwin",
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-updater-beta-"));
  const stableUrl = "https://github.com/acme/app/releases/latest/download/latest.json";
  const betaUrl = "https://github.com/acme/app/releases/download/beta/latest.json";
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "0.2.0", gookoBuild: 5, gookoReleaseFeed: stableUrl }));
  const saved = process.env.GOOKO_RELEASE_FEED;
  delete process.env.GOOKO_RELEASE_FEED;
  try {
    const feeds = new Map<string, () => Response>([
      [stableUrl, () => new Response(JSON.stringify(release(7)))],
      [betaUrl, () => new Response(JSON.stringify(release(8, { version: "0.3.0-beta.1" })))],
    ]);
    const fetched: string[] = [];
    const remembered: string[] = [];
    let kept: "beta" | undefined;
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<DesktopUpdateState | undefined>>();
    const make = () =>
      createDesktopUpdater({
        app: { getAppPath: () => dir, isPackaged: false },
        ipcMain: { handle: (name: string, fn: never) => handlers.set(name, fn) },
        net: {
          fetch: async (url: string) => {
            fetched.push(url);
            return feeds.get(url)?.() ?? new Response("Not Found", { status: 404 });
          },
        },
        trusted: () => true,
        refreshProxy: async () => undefined,
        onStateChange: () => undefined,
        channel: () => kept,
        rememberChannel: (channel: string) => {
          remembered.push(channel);
          kept = channel === "beta" ? "beta" : undefined;
        },
      });
    make();
    const check = () => handlers.get("gooko:checkForUpdate")!({});
    const choose = (channel: unknown) => handlers.get("gooko:setUpdateChannel")!({}, channel);

    // Stable: the beta feed is never asked.
    let state = await check();
    assert.deepEqual([state?.channel, state?.betaOffered, state?.release?.version], ["stable", true, "0.2.0"]);
    assert.deepEqual(fetched, [stableUrl]);
    // Beta: kept, and checked again at once; the newer of the two is offered.
    state = await choose("beta");
    assert.deepEqual([state?.channel, state?.release?.version, state?.release?.build], ["beta", "0.3.0-beta.1", 8]);
    assert.deepEqual(remembered, ["beta"]);
    // A release newer than the newest beta: the release.
    feeds.set(stableUrl, () => new Response(JSON.stringify(release(9, { version: "0.3.0" }))));
    assert.equal((await check())?.release?.version, "0.3.0");
    // No `beta` release yet, or its feed unreachable: Stable's release, no error.
    feeds.delete(betaUrl);
    assert.deepEqual([(await check())?.phase, (await check())?.release?.version], ["available", "0.3.0"]);
    feeds.set(betaUrl, () => new Response("", { status: 502 }));
    assert.deepEqual([(await check())?.phase, (await check())?.release?.version], ["available", "0.3.0"]);
    // Both unreachable: said.
    feeds.set(stableUrl, () => new Response("", { status: 502 }));
    assert.equal((await check())?.phase, "error");
    // Back to Stable, and the choice is kept for the next start.
    feeds.set(stableUrl, () => new Response(JSON.stringify(release(7))));
    feeds.set(betaUrl, () => new Response(JSON.stringify(release(8, { version: "0.3.0-beta.1" }))));
    assert.equal((await choose("stable"))?.release?.version, "0.2.0");
    assert.deepEqual(remembered, ["beta", "stable"]);
    assert.equal(await choose("nightly"), undefined);
    // Started with Beta kept: reads both.
    kept = "beta";
    make();
    fetched.length = 0;
    assert.equal((await check())?.channel, "beta");
    assert.deepEqual(fetched.sort(), [betaUrl, stableUrl]);
  } finally {
    if (saved !== undefined) process.env.GOOKO_RELEASE_FEED = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a feed with no Beta channel beside it cannot be switched to Beta", { skip: process.platform !== "darwin" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-updater-nobeta-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "0.2.0", gookoBuild: 5, gookoReleaseFeed: "https://example.com/latest.json" }));
  const saved = process.env.GOOKO_RELEASE_FEED;
  delete process.env.GOOKO_RELEASE_FEED;
  try {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<DesktopUpdateState | undefined>>();
    const remembered: string[] = [];
    createDesktopUpdater({
      app: { getAppPath: () => dir, isPackaged: false },
      ipcMain: { handle: (name: string, fn: never) => handlers.set(name, fn) },
      net: { fetch: async () => new Response(JSON.stringify(release(7))) },
      trusted: () => true,
      refreshProxy: async () => undefined,
      onStateChange: () => undefined,
      channel: () => "beta",
      rememberChannel: (channel: string) => void remembered.push(channel),
    });
    const state = await handlers.get("gooko:setUpdateChannel")!({}, "beta");
    assert.deepEqual([state?.channel, state?.betaOffered, remembered], ["stable", false, []]);
  } finally {
    if (saved !== undefined) process.env.GOOKO_RELEASE_FEED = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the Beta channel: kept across a restart though read after the updater is made, a switch mid-check checks again, and nothing offered with a feed down is an error", {
  skip: process.platform !== "darwin",
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-updater-beta-races-"));
  const stableUrl = "https://github.com/acme/app/releases/latest/download/latest.json";
  const betaUrl = "https://github.com/acme/app/releases/download/beta/latest.json";
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "0.2.0", gookoBuild: 5, gookoReleaseFeed: stableUrl }));
  const saved = process.env.GOOKO_RELEASE_FEED;
  delete process.env.GOOKO_RELEASE_FEED;
  try {
    const feeds = new Map<string, () => Promise<Response>>([
      [stableUrl, async () => new Response(JSON.stringify(release(7)))],
      [betaUrl, async () => new Response(JSON.stringify(release(8, { version: "0.3.0-beta.1" })))],
    ]);
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<DesktopUpdateState | undefined>>();
    // As the main process does: the window state (and the channel kept in it) is loaded after the updater is made.
    let kept: "beta" | undefined;
    const phases: string[] = [];
    createDesktopUpdater({
      app: { getAppPath: () => dir, isPackaged: false },
      ipcMain: { handle: (name: string, fn: never) => handlers.set(name, fn) },
      net: { fetch: (url: string) => feeds.get(url)?.() ?? Promise.resolve(new Response("Not Found", { status: 404 })) },
      trusted: () => true,
      refreshProxy: async () => undefined,
      onStateChange: (state: DesktopUpdateState) => phases.push(state.phase),
      channel: () => kept,
      rememberChannel: (channel: string) => {
        kept = channel === "beta" ? "beta" : undefined;
      },
    });
    kept = "beta";
    const check = () => handlers.get("gooko:checkForUpdate")!({});
    const choose = (channel: string) => handlers.get("gooko:setUpdateChannel")!({}, channel);
    let state = await check();
    assert.deepEqual([state?.channel, state?.release?.version], ["beta", "0.3.0-beta.1"]);

    // Off Beta while the check reads both feeds: the beta that check finds is not offered; Stable is checked again.
    const slow = Promise.withResolvers<Response>();
    feeds.set(betaUrl, () => slow.promise);
    const checking = check();
    await new Promise((resolve) => setImmediate(resolve));
    phases.length = 0;
    assert.equal((await choose("stable"))?.channel, "stable");
    slow.resolve(new Response(JSON.stringify(release(9, { version: "0.3.0-beta.2" }))));
    state = await checking;
    assert.deepEqual([state?.channel, state?.phase, state?.release?.version, state?.release?.build], ["stable", "available", "0.2.0", 7]);
    // Nothing in between said the old channel's answer.
    assert.deepEqual(
      phases.filter((phase) => phase !== "checking"),
      ["available"],
    );

    // On Beta with no `beta` release yet and Stable down: an error, not "up to date".
    await choose("beta");
    feeds.delete(betaUrl);
    feeds.set(stableUrl, async () => new Response("", { status: 502 }));
    assert.equal((await check())?.phase, "error");
    // Stable offering only what runs and the `beta` feed down: an error too, and the beta found before stays offered.
    feeds.set(stableUrl, async () => new Response(JSON.stringify(release(9, { version: "0.3.0-beta.2" }))));
    feeds.set(betaUrl, async () => new Response(JSON.stringify(release(9, { version: "0.3.0-beta.2" }))));
    assert.equal((await check())?.release?.version, "0.3.0-beta.2");
    feeds.set(stableUrl, async () => new Response(JSON.stringify(release(5))));
    feeds.set(betaUrl, async () => new Response("", { status: 502 }));
    state = await check();
    assert.deepEqual([state?.phase, state?.release?.version], ["error", "0.3.0-beta.2"]);
  } finally {
    if (saved !== undefined) process.env.GOOKO_RELEASE_FEED = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});
