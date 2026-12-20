// This Mac's clock settings in the window, and clock times written with them in the interface language: "15:05" or
// "3:05 PM", "下午3:05". The main process reads the settings (electron/system-clock.ts); the window asks for them before
// it first draws and again when it comes to the front, so a change in System Settings shows without a restart.
import { useMemo, useSyncExternalStore } from "react";
import { useRegionLocale } from "./i18n.ts";
import { formatClock, formatClockValue, localeClock, type SystemClock } from "./systemClock.ts";

// A window without the main process (the scroll lab, a test) keeps what its locale says.
let current: SystemClock = localeClock(typeof navigator === "undefined" ? "en" : navigator.language);
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const systemClock = (): SystemClock => current;

/** Asks the main process for this Mac's clock settings; tells the window when they changed. */
export async function loadSystemClock(): Promise<void> {
  const next = await window.gooko?.systemClock?.().catch(() => undefined);
  if (!next || (next.hourCycle === current.hourCycle && next.firstDay === current.firstDay)) return;
  current = next;
  for (const listener of listeners) listener();
}

/** The clock for a component: re-renders when the language or this Mac's clock settings change. */
export function useClock() {
  const lang = useRegionLocale();
  const system = useSyncExternalStore(subscribe, systemClock);
  return useMemo(
    () => ({
      ...system,
      time: (at: number | Date) => formatClock(at, lang, system.hourCycle),
      value: (value: string) => formatClockValue(value, lang, system.hourCycle),
    }),
    [lang, system],
  );
}
