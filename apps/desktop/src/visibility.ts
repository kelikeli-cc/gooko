// Shared document visibility sync (`data-window-paused`) and visibility-aware 30s relative clock
// so hidden/minimized Electron windows stop polling timers and CSS animations to save battery.

let initialized = false;

function syncPauseAttr(): void {
  if (typeof document === "undefined") return;
  const hidden = document.visibilityState === "hidden";
  if (hidden) document.documentElement.setAttribute("data-window-paused", "");
  else document.documentElement.removeAttribute("data-window-paused");
}

export function initWindowPauseSync(): void {
  if (initialized || typeof document === "undefined") return;
  initialized = true;
  syncPauseAttr();
  document.addEventListener("visibilitychange", syncPauseAttr);
}

let clockTick = 0;
let clockTimer: ReturnType<typeof setInterval> | undefined;
const clockListeners = new Set<() => void>();

function notifyClock(): void {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  clockTick += 1;
  for (const listener of clockListeners) listener();
}

function startClockTimer(): void {
  if (clockTimer !== undefined || clockListeners.size === 0) return;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  clockTimer = setInterval(notifyClock, 30_000);
}

function stopClockTimer(): void {
  if (clockTimer !== undefined) {
    clearInterval(clockTimer);
    clockTimer = undefined;
  }
}

function onClockVisibility(): void {
  if (document.visibilityState === "hidden") {
    stopClockTimer();
  } else {
    notifyClock();
    startClockTimer();
  }
}

export function getRelativeClockTick(): number {
  return clockTick;
}

export function subscribeRelativeClock(listener: () => void): () => void {
  clockListeners.add(listener);
  if (clockListeners.size === 1) {
    startClockTimer();
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onClockVisibility);
  }
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0) {
      stopClockTimer();
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onClockVisibility);
    }
  };
}
