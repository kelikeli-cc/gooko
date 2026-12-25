import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { RendererErrorBoundary } from "../apps/desktop/src/components/RendererErrorBoundary.ts";
import { buildPairingLink } from "../src/pairing.ts";
import { ensureTlsIdentity } from "../src/tls.ts";
import { scratch } from "./helpers.ts";

const require = createRequire(import.meta.url);
const { acquireSingleInstance, blockWebviewAttachment, installPermissionPolicy } = require("../apps/desktop/electron/desktop-policy.ts");
const { createRendererCrashBudget } = require("../apps/desktop/electron/renderer-recovery.ts");
const {
  DEFAULT_HEIGHT,
  DEFAULT_WIDTH,
  MIN_HEIGHT,
  MIN_WIDTH,
  loadWindowState,
  parseWindowState,
  resolveWindowBounds,
  nextWindowState,
  saveWindowState,
} = require("../apps/desktop/electron/window-state.ts");
const { createMessageBatcher } = require("../apps/desktop/electron/ipc-batch.ts");
const { createMainRuntime } = require("../apps/desktop/electron/main-runtime.ts");
const { createOwnPage, refuseFileAddresses, servePage } = require("../apps/desktop/electron/own-page.ts");
const { movePageStorage } = require("../apps/desktop/electron/page-storage.ts");

/** A BrowserWindow for `createMainRuntime`: `event` comes from its own page, `opened()` is the window made last. */
function testWindow() {
  const frame = { url: "" };
  const webContents = Object.assign(new EventEmitter(), { mainFrame: frame, isCrashed: () => false, send() {}, setWindowOpenHandler() {} });
  let win: TestWindow | undefined;
  class TestWindow extends EventEmitter {
    webContents = webContents;
    isDestroyed = () => false;
    isVisible = () => false;
    isMinimized = () => true;
    constructor() {
      super();
      win = this;
    }
    loadURL(url: string) {
      frame.url = url;
    }
  }
  const opened = () => win ?? assert.fail("no window was opened");
  return { TestWindow, opened, event: { sender: webContents, senderFrame: frame } };
}

test("restoring the window after reconnect only resubscribes conversations on the current connection", () => {
  const sent: unknown[] = [];
  const handlers = new Map<string, (event: unknown, message: unknown) => unknown>();
  const { TestWindow, opened, event } = testWindow();
  let connection: TestConnection;
  class TestConnection extends EventEmitter {
    constructor() {
      super();
      connection = this;
    }
    send(message: unknown) {
      sent.push(message);
      return true;
    }
  }
  const electron = {
    app: { isPackaged: true, requestSingleInstanceLock: () => true, on() {}, whenReady: () => new Promise(() => {}), getAppPath: () => "" },
    ipcMain: { handle: (name: string, handler: (event: unknown, message: unknown) => unknown) => handlers.set(name, handler), on() {} },
    net: {},
    nativeTheme: {},
    screen: { getAllDisplays: () => [], getPrimaryDisplay: () => undefined },
    BrowserWindow: TestWindow,
  };
  const { createWindow, connect, launch } = createMainRuntime({
    electron,
    dirname: join(process.cwd(), "apps", "desktop", "electron"),
    transport: { Connection: TestConnection, parseSafePairingLink: () => undefined },
  });
  // As the app starts: this instance holds the lock, and Electron is never ready in this test.
  launch();

  createWindow();
  const win = opened();
  try {
    connect({});
    assert.ok(connection!);
    connection.emit("status", "connected");
    const send = handlers.get("gooko:send");
    assert.ok(send);
    assert.equal(send(event, { t: "subscribe", conversation: "old" }), true);
    connection.emit("status", "offline");
    // The user switches conversations while offline; the renderer cannot send an unsubscribe.
    connection.emit("status", "connecting");
    connection.emit("status", "connected");
    assert.equal(send(event, { t: "subscribe", conversation: "current" }), true);
    connection.emit("message", { t: "live", conversation: "current" });
    sent.length = 0;
    win.emit("restore");
    assert.deepEqual(sent, [{ t: "subscribe", conversation: "current" }]);
  } finally {
    win.emit("closed");
  }
});

test("a pairing link on the clipboard reaches the pairing screen", async () => {
  const handlers = new Map<string, (event: unknown) => unknown>();
  const { TestWindow, opened, event } = testWindow();
  const link = buildPairingLink({ v: 1, urls: ["wss://192.168.1.3:4801"], fp: "AB".repeat(32), code: "ABCD1234" });
  const { createWindow } = createMainRuntime({
    electron: {
      app: { isPackaged: true, on() {}, getAppPath: () => "" },
      // Electron 44 made the clipboard asynchronous.
      clipboard: { readText: async () => link },
      ipcMain: { handle: (name: string, handler: (event: unknown) => unknown) => handlers.set(name, handler), on() {} },
      net: {},
      nativeTheme: {},
      screen: { getAllDisplays: () => [], getPrimaryDisplay: () => undefined },
      BrowserWindow: TestWindow,
    },
    dirname: join(process.cwd(), "apps", "desktop", "electron"),
  });
  createWindow();
  try {
    const found = (await handlers.get("gooko:readPairingClipboard")?.(event)) as { link: string } | undefined;
    assert.equal(found?.link, link);
  } finally {
    opened().emit("closed");
  }
});

test("addresses the host announces in welcome are saved with the pairing, so a restarted app still has them", async () => {
  const userData = mkdtempSync(join(tmpdir(), "gooko-runtime-"));
  const saved: { urls: string[]; token: string }[] = [];
  let connection: TestConnection;
  class TestConnection extends EventEmitter {
    candidateUrls: string[];
    constructor(pairing: { urls: string[] }) {
      super();
      this.candidateUrls = [...pairing.urls];
      connection = this;
    }
    mergeHostUrls(host: { lanAddresses: string[]; publicUrls: string[] }) {
      const announced = [...host.publicUrls, ...host.lanAddresses.map((ip) => `wss://${ip}:4801`)];
      this.candidateUrls = [...new Set([...this.candidateUrls, ...announced])];
    }
    send() {
      return true;
    }
    close() {}
  }
  const electron = {
    app: {
      isPackaged: true,
      requestSingleInstanceLock: () => true,
      on() {},
      whenReady: () => new Promise(() => {}),
      getAppPath: () => "",
      getPath: () => userData,
    },
    ipcMain: { handle() {}, on() {} },
    net: {},
    nativeTheme: {},
    screen: { getAllDisplays: () => [], getPrimaryDisplay: () => undefined },
    BrowserWindow: class extends EventEmitter {},
    safeStorage: {
      encryptStringAsync: async (text: string) => {
        saved.push(JSON.parse(text));
        return Buffer.from(text, "utf8");
      },
      decryptStringAsync: async (data: Buffer) => ({ result: data.toString("utf8"), shouldReEncrypt: false }),
    },
  };
  const { connect, launch } = createMainRuntime({
    electron,
    dirname: join(process.cwd(), "apps", "desktop", "electron"),
    transport: { Connection: TestConnection, parseSafePairingLink: () => undefined },
  });
  launch();
  try {
    const host = {
      historyGeneration: "",
      name: "Host",
      platform: "darwin",
      lanAddresses: ["192.168.1.3", "100.64.0.3"],
      publicUrls: ["wss://gooko.example.com"],
    };
    const welcome = { t: "welcome", conversations: [], projects: [], host, self: { deviceId: "d1", isLocal: false }, onlineDevices: [] };
    connect({ urls: ["wss://192.168.1.3:4801"], fp: "AA", token: "t", deviceId: "d1" });
    connection!.emit("status", "connected");
    connection!.emit("message", welcome);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(saved, [{ urls: ["wss://192.168.1.3:4801", "wss://gooko.example.com", "wss://100.64.0.3:4801"], fp: "AA", token: "t", deviceId: "d1" }]);
    // The same addresses again (a reconnect) write nothing.
    connection!.emit("message", welcome);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(saved.length, 1);
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test("the window is told whether the server is this computer's own: before it answers, through a forwarded port, while it is away", () => {
  const home = mkdtempSync(join(tmpdir(), "gooko-runtime-"));
  const before = process.env.GOOKO_HOME;
  process.env.GOOKO_HOME = home;
  // The server ran here once and is not running now: no `local.json`.
  const { fingerprint } = ensureTlsIdentity(join(home, "server", "tls"));
  const told: unknown[][] = [];
  const webContents = Object.assign(new EventEmitter(), {
    mainFrame: { url: "" },
    isCrashed: () => false,
    send: (channel: string, ...payload: unknown[]) => channel === "gooko:status" && told.push(payload),
    setWindowOpenHandler() {},
  });
  class TestWindow extends EventEmitter {
    webContents = webContents;
    isDestroyed = () => false;
    isVisible = () => false;
    isMinimized = () => true;
    loadURL() {}
  }
  let connection: TestConnection;
  class TestConnection extends EventEmitter {
    candidateUrls: string[] = [];
    constructor() {
      super();
      connection = this;
    }
    mergeHostUrls() {}
    send() {
      return true;
    }
    close() {}
  }
  const { createWindow, connect, launch } = createMainRuntime({
    electron: {
      app: {
        isPackaged: true,
        requestSingleInstanceLock: () => true,
        on() {},
        whenReady: () => new Promise(() => {}),
        getAppPath: () => "",
        getPath: () => home,
      },
      ipcMain: { handle() {}, on() {} },
      net: {},
      nativeTheme: {},
      screen: { getAllDisplays: () => [], getPrimaryDisplay: () => undefined },
      BrowserWindow: TestWindow,
    },
    dirname: join(process.cwd(), "apps", "desktop", "electron"),
    transport: { Connection: TestConnection, parseSafePairingLink: () => undefined },
  });
  const status = (next: string) => {
    connection.emit("status", next);
    return told.at(-1);
  };
  const welcome = (isLocal: boolean) =>
    connection.emit("message", {
      t: "welcome",
      conversations: [],
      projects: [],
      host: { historyGeneration: "", name: "Host", platform: "darwin", lanAddresses: [], publicUrls: [] },
      self: { deviceId: "d1", isLocal },
      onlineDevices: [],
    });
  let win: TestWindow | undefined;
  try {
    launch();
    win = createWindow() as TestWindow | undefined;
    connect({ urls: ["wss://192.168.1.3:4801"], fp: fingerprint, token: "t", deviceId: "d1" });
    assert.deepEqual(told.at(-1), ["connecting", true], "its certificate is here");
    // The server knows better: this connection reached it through something that forwards.
    welcome(false);
    assert.deepEqual(status("connected"), ["connected", false]);
    assert.deepEqual(status("offline"), ["offline", false]);
    // Another computer's server through a port forwarded to this one.
    connect({ urls: ["wss://127.0.0.1:4801"], fp: "AA", token: "t", deviceId: "d2" });
    assert.deepEqual(told.at(-1), ["connecting", false]);
    // Its word alone opens nothing on this Mac.
    welcome(true);
    assert.deepEqual(status("connected"), ["connected", false]);
    connect({ urls: ["wss://192.168.1.3:4801"], fp: fingerprint, token: "t", deviceId: "d1" });
    assert.deepEqual(status("revoked"), ["revoked", false]);
  } finally {
    win?.emit("closed");
    if (before === undefined) delete process.env.GOOKO_HOME;
    else process.env.GOOKO_HOME = before;
    rmSync(home, { recursive: true, force: true });
  }
});

test("only the lock owner receives second-instance launches", () => {
  const calls: string[][] = [];
  const onLaunch = (argv: string[]) => calls.push(argv);
  for (const lockAvailable of [false, true]) {
    let quits = 0;
    const app = Object.assign(new EventEmitter(), {
      requestSingleInstanceLock: () => lockAvailable,
      quit: () => quits++,
    });
    assert.equal(acquireSingleInstance(app, onLaunch), lockAvailable);
    app.emit("second-instance", {}, ["gooko", "gooko://pair#example"]);
    assert.equal(quits, lockAvailable ? 0 : 1);
  }
  assert.deepEqual(calls, [["gooko", "gooko://pair#example"]]);
});

test("all newly created web contents block webview attachment", () => {
  const app = new EventEmitter();
  blockWebviewAttachment(app);
  for (const contents of [new EventEmitter(), new EventEmitter()]) {
    app.emit("web-contents-created", {}, contents);
    let blocked = false;
    contents.emit("will-attach-webview", { preventDefault: () => (blocked = true) });
    assert.equal(blocked, true);
  }
});

test("permission checks and requests allow only sanitized clipboard writes and fullscreen from the trusted main frame", () => {
  const contents = {};
  const url = "gooko-app://app/index.html";
  type Details = { isMainFrame: boolean; requestingUrl?: string };
  type Check = (source: object | null, permission: string, origin: string, details: Details) => boolean;
  type Request = (source: object | null, permission: string, callback: (allowed: boolean) => void, details: Details) => void;
  const handlers: { check?: Check; request?: Request } = {};
  installPermissionPolicy(
    {
      setPermissionCheckHandler: (handler: Check) => (handlers.check = handler),
      setPermissionRequestHandler: (handler: Request) => (handlers.request = handler),
    },
    (source: object | null, requestingUrl: string) => source === contents && requestingUrl === url,
  );
  assert.ok(handlers.check && handlers.request);
  const main = { isMainFrame: true, requestingUrl: url };
  const cases = [
    [contents, "clipboard-sanitized-write", main, true],
    [contents, "fullscreen", main, true],
    [contents, "clipboard-read", main, false],
    [contents, "media", main, false],
    [contents, "notifications", main, false],
    [contents, "unknown", main, false],
    [contents, "clipboard-sanitized-write", { ...main, isMainFrame: false }, false],
    [contents, "clipboard-sanitized-write", { ...main, requestingUrl: "https://example.com" }, false],
    [contents, "clipboard-sanitized-write", { isMainFrame: true }, false],
    [{}, "clipboard-sanitized-write", main, false],
    [null, "clipboard-sanitized-write", main, false],
    [contents, "fullscreen", { ...main, isMainFrame: false }, false],
    [contents, "fullscreen", { ...main, requestingUrl: "https://example.com" }, false],
    [contents, "fullscreen", { isMainFrame: true }, false],
    [{}, "fullscreen", main, false],
    [null, "fullscreen", main, false],
  ] as const;
  for (const [source, permission, details, expected] of cases) {
    assert.equal(handlers.check(source, permission, "gooko-app://app", details), expected);
    const decisions: boolean[] = [];
    handlers.request(source, permission, (allowed) => decisions.push(allowed), details);
    assert.deepEqual(decisions, [expected]);
  }
});

test("a renderer gets two automatic recoveries per 30 seconds or a fresh budget after manual retry", () => {
  let now = 0;
  const budget = createRendererCrashBudget(() => now);
  assert.equal(budget.take(), true);
  now = 10_000;
  assert.equal(budget.take(), true);
  now = 29_999;
  assert.equal(budget.take(), false);
  now = 30_000;
  assert.equal(budget.take(), true);
  assert.equal(budget.take(), false);
  budget.reset();
  assert.equal(budget.take(), true);
});

test("the renderer error boundary replaces its children with the fallback after a render error", () => {
  const boundary = new RendererErrorBoundary({ children: "app", fallback: "recovery" });
  assert.equal(boundary.render(), "app");
  Object.assign(boundary.state, RendererErrorBoundary.getDerivedStateFromError());
  assert.equal(boundary.render(), "recovery");
});

test("window-state persists valid geometry and theme while discarding invalid fields", () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-winstate-"));
  try {
    const file = join(dir, "window-state.json");
    saveWindowState(file, { width: 1440, height: 900, x: 120, y: 64, maximized: true, theme: "dark", extra: "ignored" });
    assert.deepEqual(loadWindowState(file), { width: 1440, height: 900, x: 120, y: 64, maximized: true, theme: "dark" });

    writeFileSync(file, "{not-valid-json");
    assert.deepEqual(loadWindowState(file), {});

    assert.deepEqual(parseWindowState({ width: Number.NaN, theme: "neon", maximized: "yes" }), {});

    // Lost, the page's storage would be moved again at the next start.
    saveWindowState(file, { pageStorageMoved: true });
    assert.deepEqual(loadWindowState(file), { pageStorageMoved: true });

    // This Mac's notification choice comes back after a restart; anything malformed is dropped.
    saveWindowState(file, { theme: "light", notifications: false });
    assert.deepEqual(loadWindowState(file), { theme: "light", notifications: false });
    assert.deepEqual(parseWindowState({ notifications: "no" }), {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveWindowBounds clamps minimums, preserves visible multi-monitor positions, and falls back when a monitor disconnects", () => {
  const primary = { x: 0, y: 25, width: 1728, height: 1092 };
  const external = { x: 1728, y: 0, width: 2560, height: 1415 };

  // Defaults and minimum clamping
  assert.deepEqual(resolveWindowBounds({}, [primary], primary), { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT });
  assert.deepEqual(resolveWindowBounds({ width: 400, height: 300 }, [primary], primary), { width: MIN_WIDTH, height: MIN_HEIGHT });

  // Visible position on attached external display is preserved
  assert.deepEqual(resolveWindowBounds({ width: 1400, height: 920, x: 1900, y: 80 }, [primary, external], primary), {
    width: 1400,
    height: 920,
    x: 1900,
    y: 80,
  });

  // External monitor unplugged: off-screen coordinates are dropped so Electron centers on primary
  assert.deepEqual(resolveWindowBounds({ width: 1400, height: 920, x: 1900, y: 80 }, [primary], primary), {
    width: 1400,
    height: 920,
  });

  // Window whose title bar would be above the menu bar is nudged back down into workArea.y
  assert.deepEqual(resolveWindowBounds({ width: 1200, height: 800, x: 100, y: 10 }, [primary], primary), {
    width: 1200,
    height: 800,
    x: 100,
    y: 25,
  });
});

test("createMessageBatcher batches consecutive live frames, flushes before non-live messages in FIFO order, and clears on reset", async () => {
  const sent: Array<{ kind: "single"; msg: unknown } | { kind: "batch"; msgs: unknown[] }> = [];
  const batcher = createMessageBatcher({
    intervalMs: 12,
    maxBatch: 4,
    sendSingle: (msg: unknown) => sent.push({ kind: "single", msg }),
    sendBatch: (msgs: unknown[]) => sent.push({ kind: "batch", msgs }),
  });

  // Multiple live frames followed by an entry flush the live batch first to preserve strict seq order.
  batcher.push({ t: "live", seq: 1 });
  batcher.push({ t: "live", seq: 2 });
  batcher.push({ t: "entry", seq: 3 });
  assert.deepEqual(sent, [
    {
      kind: "batch",
      msgs: [
        { t: "live", seq: 1 },
        { t: "live", seq: 2 },
      ],
    },
    { kind: "single", msg: { t: "entry", seq: 3 } },
  ]);

  // Single live frame flushes as single after intervalMs (no unnecessary array wrapper).
  sent.length = 0;
  batcher.push({ t: "live", seq: 4 });
  assert.equal(sent.length, 0);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(sent, [{ kind: "single", msg: { t: "live", seq: 4 } }]);

  // Reaching maxBatch flushes immediately without waiting for the timer.
  sent.length = 0;
  batcher.push({ t: "live", seq: 5 });
  batcher.push({ t: "live", seq: 6 });
  batcher.push({ t: "live", seq: 7 });
  batcher.push({ t: "live", seq: 8 });
  assert.deepEqual(sent, [
    {
      kind: "batch",
      msgs: [
        { t: "live", seq: 5 },
        { t: "live", seq: 6 },
        { t: "live", seq: 7 },
        { t: "live", seq: 8 },
      ],
    },
  ]);

  // clear() drops queued frames and cancels pending timers.
  sent.length = 0;
  batcher.push({ t: "live", seq: 9 });
  batcher.push({ t: "live", seq: 10 });
  batcher.clear();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(sent.length, 0);
  assert.equal(batcher.pendingCount(), 0);
});

test("a zoomed or full-screen window keeps the frame the owner chose, whatever getNormalBounds reports", () => {
  const created = { x: 160, y: 116, width: 1280, height: 840 };
  const chosen = { x: 185, y: 131, width: 1050, height: 737 };
  const screenSized = { x: 0, y: 30, width: 1600, height: 1088 };
  // macOS: getNormalBounds() still reports the creation frame after the user drags the window to another size.
  const windowIn = (state: { maximized?: boolean; fullScreen?: boolean }) => ({
    isMaximized: () => Boolean(state.maximized),
    isFullScreen: () => Boolean(state.fullScreen),
    getNormalBounds: () => created,
    getBounds: () => (state.maximized || state.fullScreen ? screenSized : chosen),
  });
  const saved = nextWindowState({ ...created, maximized: false, theme: "dark" }, windowIn({}));
  assert.deepEqual(saved, { ...chosen, maximized: false, theme: "dark" });
  assert.deepEqual(nextWindowState(saved, windowIn({ fullScreen: true })), saved);
  assert.deepEqual(nextWindowState(saved, windowIn({ maximized: true })), { ...saved, maximized: true });
  assert.deepEqual(nextWindowState({ ...saved, maximized: true }, windowIn({})), saved);
});

test("createOwnPage ignores an empty GOOKO_DEV_URL and falls back to the built page", () => {
  const prev = process.env.GOOKO_DEV_URL;
  try {
    process.env.GOOKO_DEV_URL = "";
    const { pageUrl, isOwnPage } = createOwnPage({ isPackaged: false }, "/app/dist-electron");
    assert.equal(isOwnPage(pageUrl), true);
    assert.equal(isOwnPage("gooko-app://app/index.html#chat"), true);
    assert.equal(isOwnPage("gooko-app://app/assets/logo.svg"), false);
    assert.equal(isOwnPage("gooko-app://other/index.html"), false);
    assert.equal(isOwnPage("file:///app/dist/index.html"), false);
  } finally {
    if (prev === undefined) delete process.env.GOOKO_DEV_URL;
    else process.env.GOOKO_DEV_URL = prev;
  }
});

test("the page's scheme answers with the files of the built page and nothing beside them", async () => {
  const app = scratch("page");
  for (const dir of ["dist", "dist/assets", "dist-electron", "dist-other"]) mkdirSync(join(app, dir));
  writeFileSync(join(app, "dist", "index.html"), "page");
  writeFileSync(join(app, "dist", "assets", "my chunk.js"), "code");
  for (const outside of ["package.json", "dist-electron/main.cjs", "dist-other/index.html"]) writeFileSync(join(app, outside), "secret");
  let answer: ((request: { url: string; method: string }) => Promise<Response>) | undefined;
  servePage({ handle: (_scheme: string, handler: typeof answer) => (answer = handler) }, join(app, "dist-electron"));
  const ask = (url: string, method = "GET") => answer!({ url, method });

  const page = await ask("gooko-app://app/index.html#chat");
  assert.deepEqual([page.status, page.headers.get("content-type"), await page.text()], [200, "text/html; charset=utf-8", "page"]);
  const chunk = await ask("gooko-app://app/assets/my%20chunk.js?v=1");
  assert.deepEqual([chunk.status, chunk.headers.get("content-type"), await chunk.text()], [200, "text/javascript; charset=utf-8", "code"]);

  for (const url of [
    "gooko-app://app/../package.json",
    "gooko-app://app/%2e%2e/package.json",
    "gooko-app://app/..%2fpackage.json",
    "gooko-app://app/assets/..%2f..%2fdist-electron/main.cjs",
    "gooko-app://app/..%2fdist-other/index.html",
    `gooko-app://app/${encodeURIComponent(join(app, "package.json"))}`,
    "gooko-app://other/index.html",
    "gooko-app://app/index.html%00.js",
    "gooko-app://app/%E0%A4%A",
    "gooko-app://app/assets",
    "gooko-app://app/",
  ]) {
    const refused = await ask(url);
    assert.deepEqual([refused.status, await refused.text()], [404, "not found"], url);
  }
  assert.equal((await ask("gooko-app://app/index.html", "POST")).status, 404);
});

test("the window reads no file:// address", () => {
  let ask: ((request: { url: string }, answer: (response: { cancel: boolean }) => void) => void) | undefined;
  refuseFileAddresses({ webRequest: { onBeforeRequest: (_filter: unknown, listener: typeof ask) => (ask = listener) } });
  let cancel: boolean | undefined;
  ask!({ url: "file:///Users/me/.ssh/id_ed25519" }, (response) => (cancel = response.cancel));
  assert.equal(cancel, true);
});

/** Electron as `movePageStorage` uses it: contents that keep localStorage and the zoom by address, and run scripts on them. */
function browserWith(sites: Record<string, { storage: Map<string, string>; zoom: number }>, load: () => Promise<void> = async () => {}) {
  let closed = 0;
  class WebContentsView {
    site = { storage: new Map<string, string>(), zoom: 0 };
    webContents = {
      loadURL: async (url: string) => {
        await load();
        this.site = sites[url] ?? assert.fail(`no page at ${url}`);
      },
      executeJavaScript: async (code: string) => {
        const { storage } = this.site;
        const localStorage = Object.defineProperties(Object.fromEntries(storage), {
          getItem: { value: (key: string) => storage.get(key) ?? null },
          setItem: { value: (key: string, value: string) => void storage.set(key, value) },
        });
        return runInNewContext(code, { localStorage });
      },
      getZoomLevel: () => this.site.zoom,
      setZoomLevel: (zoom: number) => {
        this.site.zoom = zoom;
      },
      close: () => {
        closed += 1;
      },
    };
  }
  return { electron: { WebContentsView, session: { webRequest: { onBeforeRequest() {} } } }, closed: () => closed };
}

test("the page's storage and zoom come along to its new address, and what is there already stays", async () => {
  const draft = JSON.stringify({ c1: { text: 'say "hi"\u2028</script> 🙂' } });
  const old = { "gooko.sidebar": "collapsed", "gooko.theme": "dark", "gooko.composerDrafts.v2": draft };
  const from = { storage: new Map(Object.entries(old)), zoom: 1 };
  const to = { storage: new Map([["gooko.theme", "light"]]), zoom: 0 };
  const { electron, closed } = browserWith({ "file:///page": from, "gooko-app://app/page": to });
  assert.equal(await movePageStorage({ ...electron, from: "file:///page", to: "gooko-app://app/page" }), true);
  assert.deepEqual(Object.fromEntries(to.storage), { ...old, "gooko.theme": "light" });
  assert.equal(to.zoom, 1);
  assert.deepEqual(Object.fromEntries(from.storage), old, "the version before still finds everything");
  assert.equal(closed(), 1);
});

test("a storage that cannot be moved is left for the next start, and does not hold the app up", async () => {
  const pages = { from: "file:///page", to: "gooko-app://app/page", giveUpAfterMs: 20 };
  for (const load of [() => Promise.reject(new Error("ERR_FILE_NOT_FOUND")), () => new Promise<void>(() => {})]) {
    const { electron, closed } = browserWith({}, load);
    assert.equal(await movePageStorage({ ...electron, ...pages }), false);
    assert.equal(closed(), 1);
  }
});
