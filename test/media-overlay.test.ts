import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { registerMediaOverlay } from "../apps/desktop/src/components/mediaOverlay.ts";
import { isPrimaryModifier } from "../apps/desktop/src/keys.ts";

const require = createRequire(import.meta.url);
const { createMediaOverlayController, HUNG_DISMISS_MS } = require("../apps/desktop/electron/media-overlay.ts");

function createFakeWindow() {
  const winListeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const wcListeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const visibilityCalls: boolean[] = [];
  const positionCalls: Array<{ x: number; y: number }> = [];
  const sent: string[] = [];
  let destroyed = false;
  let crashed = false;
  let fullScreen = false;

  const win = {
    isDestroyed: () => destroyed,
    isFullScreen: () => fullScreen,
    setWindowButtonVisibility: (visible: boolean) => visibilityCalls.push(visible),
    setWindowButtonPosition: (pos: { x: number; y: number } | null) => {
      if (pos) positionCalls.push(pos);
    },
    on: (event: string, fn: (...args: unknown[]) => void) => {
      winListeners.set(event, [...(winListeners.get(event) ?? []), fn]);
    },
    emit: (event: string, ...args: unknown[]) => {
      for (const fn of winListeners.get(event) ?? []) fn(...args);
    },
    webContents: {
      isCrashed: () => crashed,
      send: (channel: string) => sent.push(channel),
      on: (event: string, fn: (...args: unknown[]) => void) => {
        wcListeners.set(event, [...(wcListeners.get(event) ?? []), fn]);
      },
      emit: (event: string, ...args: unknown[]) => {
        for (const fn of wcListeners.get(event) ?? []) fn(...args);
      },
    },
    setFullScreen: (next: boolean) => {
      fullScreen = next;
    },
    setDestroyed: (next: boolean) => {
      destroyed = next;
    },
    setCrashed: (next: boolean) => {
      crashed = next;
    },
    visibilityCalls,
    positionCalls,
    sent,
  };
  return win;
}

test("media overlay hides macOS traffic lights while open, restores position on close, and respects fullscreen & navigation", () => {
  const ipcHandlers = new Map<string, (event: unknown, depth: unknown) => void>();
  const win = createFakeWindow();
  const pos = { x: 18, y: 25 };
  const ctrl = createMediaOverlayController({
    ipcMain: { on: (ch: string, fn: (event: unknown, depth: unknown) => void) => ipcHandlers.set(ch, fn) },
    trusted: (e: { ok?: boolean }) => Boolean(e?.ok),
    getWindow: () => win,
    isQuitting: () => false,
    trafficLightPosition: pos,
    platform: "darwin",
  });
  ctrl.attach(win);

  const emitOverlay = (event: { ok?: boolean }, depth: number | boolean) => ipcHandlers.get("gooko:mediaOverlay")?.(event, depth);

  // Untrusted senders are ignored.
  emitOverlay({ ok: false }, 1);
  assert.equal(ctrl.isOpen(), false);
  assert.deepEqual(win.visibilityCalls, []);

  // Trusted open hides traffic lights; close restores them and re-applies custom trafficLightPosition.
  emitOverlay({ ok: true }, 1);
  assert.equal(ctrl.isOpen(), true);
  assert.deepEqual(win.visibilityCalls, [false]);
  assert.deepEqual(win.positionCalls, []);

  emitOverlay({ ok: true }, 0);
  assert.equal(ctrl.isOpen(), false);
  assert.deepEqual(win.visibilityCalls, [false, true]);
  assert.deepEqual(win.positionCalls, [pos]);

  // Fullscreen: entering restores traffic lights, closing while fullscreen restores without hiding, leaving re-syncs.
  win.setFullScreen(true);
  emitOverlay({ ok: true }, 1);
  assert.deepEqual(win.visibilityCalls, [false, true]);
  win.setFullScreen(false);
  win.emit("leave-full-screen");
  assert.deepEqual(win.visibilityCalls, [false, true, false]);
  win.emit("enter-full-screen");
  assert.deepEqual(win.visibilityCalls, [false, true, false, true]);
  win.emit("leave-full-screen");
  assert.deepEqual(win.visibilityCalls, [false, true, false, true, false]);

  // In-place hash changes and subframe navigations must NOT reset the overlay; main-frame navigation does.
  win.webContents.emit("did-start-navigation", { isInPlace: true, isMainFrame: true });
  assert.equal(ctrl.isOpen(), true);
  win.webContents.emit("did-start-navigation", { isInPlace: false, isMainFrame: false });
  assert.equal(ctrl.isOpen(), true);
  win.webContents.emit("did-start-navigation", { isInPlace: false, isMainFrame: true });
  assert.equal(ctrl.isOpen(), false);
  assert.deepEqual(win.visibilityCalls, [false, true, false, true, false, true]);

  // render-process-gone also self-heals traffic lights.
  emitOverlay({ ok: true }, 1);
  win.webContents.emit("render-process-gone");
  assert.equal(ctrl.isOpen(), false);
  assert.equal(win.visibilityCalls.at(-1), true);
});

test("media overlay handles Cmd+W hung escape hatch, stacked depth transitions, platform chords, and Cmd+Q", () => {
  const ipcHandlers = new Map<string, (event: unknown, depth: unknown) => void>();
  const win = createFakeWindow();
  let quitting = false;
  let now = 1_000;
  const ctrl = createMediaOverlayController({
    ipcMain: { on: (ch: string, fn: (event: unknown, depth: unknown) => void) => ipcHandlers.set(ch, fn) },
    trusted: () => true,
    getWindow: () => win,
    isQuitting: () => quitting,
    platform: "darwin",
    now: () => now,
  });
  ctrl.attach(win);
  const emitOverlay = (depth: number) => ipcHandlers.get("gooko:mediaOverlay")?.({}, depth);

  const pressKey = (input: Record<string, unknown>) => {
    let prevented = false;
    win.webContents.emit("before-input-event", { preventDefault: () => (prevented = true) }, input);
    return prevented;
  };

  // Closed overlay never blocks Cmd+W or window close.
  assert.equal(pressKey({ type: "keyDown", meta: true, key: "w" }), false);
  let closePrevented = false;
  assert.equal(ctrl.handleClose(win, { preventDefault: () => (closePrevented = true) }), false);
  assert.equal(closePrevented, false);

  // Stacked overlays (depth 2 -> 1 -> 0): dismissing top clears pending state so second Cmd+W dismisses next layer.
  emitOverlay(2);
  // Platform-specific chord on darwin: ignores Ctrl+W, Cmd+Shift+W, keyUp; intercepts Cmd+W / Cmd+W uppercase.
  assert.equal(pressKey({ type: "keyDown", control: true, key: "w" }), false);
  assert.equal(pressKey({ type: "keyDown", meta: true, shift: true, key: "W" }), false);
  assert.equal(pressKey({ type: "keyUp", meta: true, key: "w" }), false);
  assert.equal(pressKey({ type: "keyDown", meta: true, key: "W" }), true);
  assert.deepEqual(win.sent, ["gooko:dismissMediaOverlay"]);

  // Auto-repeat Cmd+W is swallowed without re-sending dismiss.
  assert.equal(pressKey({ type: "keyDown", meta: true, key: "w", isAutoRepeat: true }), true);
  assert.deepEqual(win.sent, ["gooko:dismissMediaOverlay"]);

  // Renderer dismisses top overlay (depth 2 -> 1): next Cmd+W immediately sends another dismiss for remaining layer!
  emitOverlay(1);
  assert.equal(pressKey({ type: "keyDown", meta: true, key: "w" }), true);
  assert.deepEqual(win.sent, ["gooko:dismissMediaOverlay", "gooko:dismissMediaOverlay"]);

  // Rapid second close attempt during the exit animation is still absorbed.
  now += 150;
  closePrevented = false;
  assert.equal(ctrl.handleClose(win, { preventDefault: () => (closePrevented = true) }), true);
  assert.equal(closePrevented, true);

  // Hung-renderer escape hatch works directly via Cmd+W (before-input-event) past HUNG_DISMISS_MS.
  now += HUNG_DISMISS_MS;
  assert.equal(pressKey({ type: "keyDown", meta: true, key: "w" }), false);
  assert.equal(ctrl.isOpen(), false);

  // Crashed renderer never blocks close.
  emitOverlay(1);
  win.setCrashed(true);
  closePrevented = false;
  assert.equal(ctrl.handleClose(win, { preventDefault: () => (closePrevented = true) }), false);
  assert.equal(closePrevented, false);
  win.setCrashed(false);

  // Cmd+Q (quitting=true) is never blocked even while an overlay is open.
  emitOverlay(1);
  quitting = true;
  closePrevented = false;
  assert.equal(ctrl.handleClose(win, { preventDefault: () => (closePrevented = true) }), false);
  assert.equal(closePrevented, false);
});

test("media overlay on non-macOS intercepts Ctrl+W without calling macOS traffic-light APIs", () => {
  const ipcHandlers = new Map<string, (event: unknown, depth: unknown) => void>();
  const win = createFakeWindow();
  const ctrl = createMediaOverlayController({
    ipcMain: { on: (ch: string, fn: (event: unknown, depth: unknown) => void) => ipcHandlers.set(ch, fn) },
    trusted: () => true,
    getWindow: () => win,
    isQuitting: () => false,
    platform: "win32",
  });
  ctrl.attach(win);
  ipcHandlers.get("gooko:mediaOverlay")?.({}, 1);
  assert.deepEqual(win.visibilityCalls, []);
  let metaPrevented = false;
  win.webContents.emit("before-input-event", { preventDefault: () => (metaPrevented = true) }, { type: "keyDown", meta: true, key: "w" });
  assert.equal(metaPrevented, false);
  let ctrlPrevented = false;
  win.webContents.emit("before-input-event", { preventDefault: () => (ctrlPrevented = true) }, { type: "keyDown", control: true, key: "w" });
  assert.equal(ctrlPrevented, true);
  assert.deepEqual(win.sent, ["gooko:dismissMediaOverlay"]);
});

test("registerMediaOverlay manages LIFO dismiss, stack depth IPC, out-of-order release, and idempotent cleanup", () => {
  const depths: number[] = [];
  const listenerBox: { current: (() => void) | null } = { current: null };
  let subscriptions = 0;
  let unsubscriptions = 0;
  const prevWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      gooko: {
        setMediaOverlayOpen: (depth: number) => depths.push(depth),
        onDismissMediaOverlay: (fn: () => void) => {
          subscriptions += 1;
          listenerBox.current = fn;
          return () => {
            unsubscriptions += 1;
            if (listenerBox.current === fn) listenerBox.current = null;
          };
        },
      },
    },
  });
  try {
    const dismissed: string[] = [];
    const releaseA = registerMediaOverlay(() => dismissed.push("A"));
    const releaseB = registerMediaOverlay(() => dismissed.push("B"));
    assert.deepEqual(depths, [1, 2]);
    assert.equal(subscriptions, 1);

    // Dismiss targets topmost overlay (B) first.
    listenerBox.current?.();
    assert.deepEqual(dismissed, ["B"]);

    // Out-of-order release of A drops depth to 1 and keeps listener subscribed for B.
    releaseA();
    releaseA(); // idempotent
    assert.deepEqual(depths, [1, 2, 1]);
    assert.equal(unsubscriptions, 0);

    // Releasing B drops depth to 0 and unsubscribes cleanly.
    releaseB();
    assert.deepEqual(depths, [1, 2, 1, 0]);
    assert.equal(unsubscriptions, 1);
  } finally {
    Object.defineProperty(globalThis, "window", { configurable: true, value: prevWindow });
  }
});

test("app shortcuts take Cmd on macOS, leaving Ctrl+B/F/K/N to text fields, and Ctrl elsewhere", () => {
  const cmd = { metaKey: true, ctrlKey: false };
  const ctrl = { metaKey: false, ctrlKey: true };
  assert.equal(isPrimaryModifier(cmd, true), true);
  assert.equal(isPrimaryModifier(ctrl, true), false);
  assert.equal(isPrimaryModifier(ctrl, false), true);
  assert.equal(isPrimaryModifier(cmd, false), false);
  assert.equal(isPrimaryModifier({ metaKey: true, ctrlKey: true }, true), false);
});
