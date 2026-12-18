// Main-process coordinator for full-window media overlays (ImageLightbox & VideoViewer).
// On macOS, hides the main window's traffic lights while an overlay is open (so users never mistake the app's red
// close dot for the image close button) and intercepts Cmd+W / window close to dismiss the overlay instead of Gooko.
import { type IpcRegistrar, onIpc, sendIpcEvent, type Trusted } from "./ipc-main.ts";

export const HUNG_DISMISS_MS = 1_500;

/** A key press as `before-input-event` reports it. */
interface OverlayInput {
  readonly type?: string;
  readonly key?: string;
  readonly meta?: boolean;
  readonly control?: boolean;
  readonly alt?: boolean;
  readonly shift?: boolean;
  readonly isAutoRepeat?: boolean;
}

interface OverlayNavigation {
  readonly isMainFrame?: boolean;
  readonly isInPlace?: boolean;
}

interface OverlayWebContents {
  isCrashed(): boolean;
  send(channel: string, ...args: unknown[]): void;
  on(event: "before-input-event", listener: (event: { preventDefault(): void }, input: OverlayInput) => void): unknown;
  on(event: "did-start-navigation", listener: (details: OverlayNavigation) => void): unknown;
  on(event: "render-process-gone", listener: () => void): unknown;
}

/** The part of the main BrowserWindow the overlay guard uses. */
export interface OverlayWindow {
  isDestroyed(): boolean;
  isFullScreen?(): boolean;
  setWindowButtonVisibility?(visible: boolean): void;
  setWindowButtonPosition?(pos: { x: number; y: number } | null): void;
  on(event: "enter-full-screen" | "leave-full-screen" | "closed", listener: () => void): unknown;
  webContents: OverlayWebContents;
}

export interface MediaOverlayDeps {
  ipcMain: Pick<IpcRegistrar, "on">;
  trusted: Trusted;
  getWindow: () => OverlayWindow | null;
  isQuitting: () => boolean;
  trafficLightPosition?: { x: number; y: number };
  platform?: NodeJS.Platform;
  now?: () => number;
}

/** Normalizes an incoming IPC overlay payload (the stack depth) into a non-negative integer. */
function parseOverlayDepth(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/** Creates the Electron main-process media overlay guard. */
export function createMediaOverlayController({
  ipcMain,
  trusted,
  getWindow,
  isQuitting,
  trafficLightPosition,
  platform = process.platform,
  now = () => Date.now(),
}: MediaOverlayDeps) {
  let overlayDepth = 0;
  let dismissPendingSince = 0;

  const isOpen = () => overlayDepth > 0;

  function syncTrafficLights(target: OverlayWindow | null): void {
    if (platform !== "darwin" || !target || target.isDestroyed()) return;
    if (typeof target.setWindowButtonVisibility !== "function") return;
    const inFullScreen = typeof target.isFullScreen === "function" && target.isFullScreen();
    // Never hide window buttons while in native macOS fullscreen, but always allow restoring them to visible.
    if (isOpen() && inFullScreen) return;
    target.setWindowButtonVisibility(!isOpen());
    // Re-apply custom button position after showing so AppKit does not briefly leave traffic lights at the default inset.
    if (!isOpen() && !inFullScreen && trafficLightPosition && typeof target.setWindowButtonPosition === "function") {
      target.setWindowButtonPosition(trafficLightPosition);
    }
  }

  function reset(target: OverlayWindow | null = getWindow()): void {
    const wasOpen = isOpen();
    overlayDepth = 0;
    dismissPendingSince = 0;
    if (wasOpen) syncTrafficLights(target);
  }

  function requestDismiss(target: OverlayWindow | null): void {
    if (!target || target.isDestroyed() || target.webContents.isCrashed()) {
      reset(target);
      return;
    }
    if (dismissPendingSince === 0) {
      dismissPendingSince = now();
      sendIpcEvent(target.webContents, "gooko:dismissMediaOverlay");
    }
  }

  /**
   * Decides whether a close/Cmd+W attempt should be consumed to dismiss the overlay, or allowed through to close the window.
   * Shared between `before-input-event` and `win.on("close")` so the hung-renderer escape hatch always works.
   */
  function consumeCloseAttempt(target: OverlayWindow, sendIfPending = true): boolean {
    if (isQuitting() || !isOpen()) return false;
    if (target.isDestroyed() || target.webContents.isCrashed()) {
      reset(target);
      return false;
    }
    const ts = now();
    if (dismissPendingSince > 0 && ts - dismissPendingSince >= HUNG_DISMISS_MS) {
      // Escape hatch: if the renderer failed to clear the overlay after a prior dismiss, never trap the window.
      reset(target);
      return false;
    }
    if (sendIfPending) requestDismiss(target);
    return true;
  }

  const ipcChannels = onIpc(ipcMain, {
    "gooko:mediaOverlay": (event, rawDepth) => {
      if (!trusted(event)) return;
      const nextDepth = parseOverlayDepth(rawDepth);
      const wasOpen = isOpen();
      if (nextDepth === overlayDepth) return;
      const decreased = nextDepth < overlayDepth;
      overlayDepth = nextDepth;
      if (decreased || nextDepth === 0) dismissPendingSince = 0;
      if (wasOpen !== isOpen()) syncTrafficLights(getWindow());
    },
  });

  /** Attaches input and lifecycle hooks to a newly created main BrowserWindow. */
  function attach(target: OverlayWindow): void {
    overlayDepth = 0;
    dismissPendingSince = 0;

    target.webContents.on("before-input-event", (event, input) => {
      if (getWindow() !== target || !isOpen() || input?.type !== "keyDown") return;
      const primaryMod = platform === "darwin" ? Boolean(input.meta && !input.control) : Boolean(input.control && !input.meta);
      const isCloseChord = primaryMod && !input.alt && !input.shift && typeof input.key === "string" && input.key.toLowerCase() === "w";
      if (!isCloseChord) return;
      if (consumeCloseAttempt(target, !input.isAutoRepeat)) {
        event.preventDefault();
      }
    });

    target.on("enter-full-screen", () => {
      if (getWindow() !== target || platform !== "darwin" || target.isDestroyed()) return;
      if (typeof target.setWindowButtonVisibility === "function") target.setWindowButtonVisibility(true);
    });
    target.on("leave-full-screen", () => {
      if (getWindow() === target) syncTrafficLights(target);
    });
    target.webContents.on("did-start-navigation", (details) => {
      if (getWindow() !== target) return;
      if (details?.isMainFrame !== false && !details?.isInPlace) reset(target);
    });
    target.webContents.on("render-process-gone", () => {
      if (getWindow() === target) reset(target);
    });
    target.on("closed", () => {
      if (getWindow() !== target) return;
      overlayDepth = 0;
      dismissPendingSince = 0;
    });
  }

  /**
   * Intercepts a window close event while a media overlay is active (unless quitting or renderer is hung).
   * Returns true when the close was consumed and turned into an overlay dismiss.
   */
  function handleClose(target: OverlayWindow, event: { preventDefault(): void }): boolean {
    if (!consumeCloseAttempt(target, true)) return false;
    event.preventDefault();
    return true;
  }

  return {
    attach,
    handleClose,
    reset,
    isOpen,
    depth: () => overlayDepth,
    ipcChannels,
  };
}
