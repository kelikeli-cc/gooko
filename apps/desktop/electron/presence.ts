// Tracks OS-level desktop presence (focused / present / away) via Electron powerMonitor and BrowserWindow focus
// so the host routes iOS pushes like Slack: silent while actively at the Mac, immediate on lock/sleep/idle.
import { requestFrame } from "../../../src/shared/request-frame.ts";
import { handleIpc, type IpcRegistrar, type Trusted } from "./ipc-main.ts";

export const IDLE_AWAY_SECONDS = 120;
const POLL_INTERVAL_MS = 15_000;
/**
 * The poll while the Mac is away for idle time alone. A person coming back to a window that was already in front gives
 * no focus event, and until the poll notices, the host takes the Mac for away: the conversation stays unread and the
 * phone keeps its notification. Locked or asleep needs no fast poll: unlocking and waking are events.
 */
export const IDLE_AWAY_POLL_INTERVAL_MS = 2_000;

export type DesktopPresence = "focused" | "present" | "away";

/** What the host is told of this Mac (`client.setState`). */
export interface PresenceState {
  state: DesktopPresence;
  conversationId: string | null;
  canNotify: boolean;
}

/** Electron's `powerMonitor`, as far as presence reads it (a test passes a stand-in). */
export interface PresencePowerMonitor {
  getSystemIdleTime?(): number;
  getSystemIdleState?(idleThreshold: number): string;
  on?(event: string, listener: () => void): unknown;
  off?(event: string, listener: () => void): unknown;
  removeListener?(event: string, listener: () => void): unknown;
}

export interface DesktopPresenceDeps {
  powerMonitor?: PresencePowerMonitor;
  isWindowFocused: () => boolean;
  getActiveConversationId: () => string | undefined;
  canNotify: () => boolean;
  sendState: (payload: PresenceState) => boolean;
  /**
   * The state changed: called after the frame to the host was sent, so the window, which marks the conversation on
   * screen read only while `focused`, never sends a `conversations.markRead` the host would take from a device it thinks is away.
   */
  onPresence?: (state: DesktopPresence) => void;
  idleAwaySeconds?: number;
  pollIntervalMs?: number;
}

/** A window whose focus and visibility presence follows. */
interface PresenceWindowEvents {
  on(event: "focus" | "blur" | "minimize" | "hide" | "show" | "restore", listener: () => void): unknown;
}

/** The window, as far as presence asks whether the person is looking at it. */
interface PresenceWindow {
  isDestroyed?(): boolean;
  isMinimized?(): boolean;
  isFocused?(): boolean;
  isVisible?(): boolean;
}

/**
 * Pure state resolver: distinguishes "focused on Gooko", "present at the Mac using another app", and "away"
 * (screen locked, asleep, or idle >= idleAwaySeconds — e.g. an unattended host Mac mini).
 */
export function resolveDesktopPresence({
  windowFocused,
  screenLocked,
  suspended,
  idleSeconds,
  idleAwaySeconds = IDLE_AWAY_SECONDS,
}: {
  windowFocused: boolean;
  screenLocked: boolean;
  suspended: boolean;
  idleSeconds: number;
  idleAwaySeconds?: number;
}): DesktopPresence {
  if (screenLocked || suspended || idleSeconds >= idleAwaySeconds) return "away";
  return windowFocused ? "focused" : "present";
}

/** Coordinates desktop presence detection and pushes deduplicated `client.setState` frames to the host. */
export function createDesktopPresenceTracker(deps: DesktopPresenceDeps) {
  const idleAwaySeconds = deps.idleAwaySeconds ?? IDLE_AWAY_SECONDS;
  const pollIntervalMs = deps.pollIntervalMs ?? POLL_INTERVAL_MS;
  let screenLocked = false;
  let suspended = false;
  let lastKey = "";
  let told: DesktopPresence | undefined;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let pollEveryMs = 0;
  /** Away only because nobody has touched the Mac for a while (not locked, not asleep): the person may return any time. */
  let idleAway = false;
  let started = false;

  const snapshot = (): PresenceState => {
    let idleSeconds = 0;
    let osLocked = false;
    try {
      const raw = deps.powerMonitor?.getSystemIdleTime?.();
      if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) idleSeconds = raw;
      if (deps.powerMonitor?.getSystemIdleState?.(idleAwaySeconds) === "locked") osLocked = true;
    } catch {}
    const windowFocused = Boolean(deps.isWindowFocused());
    const state = resolveDesktopPresence({ windowFocused, screenLocked: screenLocked || osLocked, suspended, idleSeconds, idleAwaySeconds });
    idleAway = state === "away" && !screenLocked && !osLocked && !suspended;
    const conversationId = state === "focused" ? (deps.getActiveConversationId() ?? null) : null;
    const canNotify = Boolean(deps.canNotify());
    return { state, conversationId, canNotify };
  };

  const sync = (force = false) => {
    const next = snapshot();
    const key = `${next.state}|${next.conversationId ?? ""}|${next.canNotify ? 1 : 0}`;
    let sent = false;
    if (force || key !== lastKey) {
      sent = deps.sendState(next);
      if (sent) lastKey = key;
    }
    // Told even when no frame could go (no connection): the next `hello` carries the state, before any `conversations.markRead`.
    if (next.state !== told) {
      told = next.state;
      deps.onPresence?.(next.state);
    }
    poll();
    return sent;
  };

  /** Keeps the poll at the pace the state wants: fast while idle away, slow otherwise. */
  function poll(): void {
    const every = idleAway ? IDLE_AWAY_POLL_INTERVAL_MS : pollIntervalMs;
    if (!started || (pollTimer !== undefined && every === pollEveryMs)) return;
    if (pollTimer !== undefined) clearInterval(pollTimer);
    pollEveryMs = every;
    pollTimer = setInterval(() => sync(), every);
    pollTimer.unref?.();
  }

  /** The state as the window should see it: brought up to date (and sent to the host) first. */
  const current = (): DesktopPresence => {
    sync();
    return told ?? snapshot().state;
  };

  const onLock = () => {
    screenLocked = true;
    sync();
  };
  const onUnlock = () => {
    screenLocked = false;
    sync();
  };
  const onSuspend = () => {
    suspended = true;
    sync();
  };
  const onResume = () => {
    suspended = false;
    sync();
  };

  const start = () => {
    if (started) return;
    started = true;
    deps.powerMonitor?.on?.("lock-screen", onLock);
    deps.powerMonitor?.on?.("unlock-screen", onUnlock);
    deps.powerMonitor?.on?.("suspend", onSuspend);
    deps.powerMonitor?.on?.("resume", onResume);
    poll();
  };

  const stop = () => {
    if (!started) return;
    started = false;
    if (pollTimer !== undefined) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
    const off = (event: string, fn: () => void) => {
      if (typeof deps.powerMonitor?.off === "function") deps.powerMonitor.off(event, fn);
      else deps.powerMonitor?.removeListener?.(event, fn);
    };
    off("lock-screen", onLock);
    off("unlock-screen", onUnlock);
    off("suspend", onSuspend);
    off("resume", onResume);
  };

  const reset = () => {
    lastKey = "";
  };

  /** Wires window focus/blur/minimize/hide/show/restore listeners to keep presence synced with minimal boilerplate. */
  const attachWindow = (browserWindow: PresenceWindowEvents, onFocusChange?: (focused: boolean) => void) => {
    browserWindow.on("focus", () => {
      onFocusChange?.(true);
      sync();
    });
    browserWindow.on("blur", () => {
      onFocusChange?.(false);
      sync();
    });
    browserWindow.on("minimize", () => sync());
    browserWindow.on("hide", () => sync());
    browserWindow.on("show", () => sync());
    browserWindow.on("restore", () => sync());
  };

  return { start, stop, sync, reset, snapshot, current, attachWindow };
}

/** Sends a `client.setState` request frame over an Electron `Connection` if authenticated. */
export function sendPresenceRequest(connection: { send(message: object): unknown } | null | undefined, params: PresenceState): boolean {
  return Boolean(connection?.send(requestFrame(`presence-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, "client.setState", params)));
}

/** Convenience wrapper wiring Electron main globals into `createDesktopPresenceTracker`. */
export function createMainPresenceTracker(
  powerMonitor: PresencePowerMonitor | undefined,
  getWindow: () => PresenceWindow | null | undefined,
  subscribedConversations: Iterable<string>,
  notifications: { enabled(): boolean },
  getConnection: () => { send(message: object): unknown } | null | undefined,
  onPresence?: (state: DesktopPresence) => void,
) {
  return createDesktopPresenceTracker({
    powerMonitor,
    isWindowFocused: () => {
      const win = getWindow();
      return Boolean(
        win && !win.isDestroyed?.() && !win.isMinimized?.() && win.isFocused?.() && (typeof win.isVisible === "function" ? win.isVisible() : true),
      );
    },
    getActiveConversationId: () => {
      let last: string | undefined;
      for (const id of subscribedConversations) last = id;
      return last;
    },
    canNotify: () => notifications.enabled(),
    sendState: (params) => sendPresenceRequest(getConnection(), params),
    onPresence,
  });
}

/** The window asks for the presence now (`gooko:presence`); changes reach it through `onPresence`. */
export function registerPresenceIpc({
  ipcMain,
  trusted,
  presence,
}: {
  ipcMain: Pick<IpcRegistrar, "handle">;
  trusted: Trusted;
  presence: { current(): DesktopPresence };
}) {
  return handleIpc(ipcMain, {
    "gooko:presence": (event) => (trusted(event) ? presence.current() : undefined),
  });
}
