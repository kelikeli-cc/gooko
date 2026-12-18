// How this Mac writes clock times and starts its week, for the window. Chromium's `Intl` follows the app's language,
// not the region set in System Settings, its "24-hour time" switch or a first day of the week picked there: the
// region is `app.getSystemLocale()`, the other two are the global defaults macOS writes for them.
import type { App, SystemPreferences } from "electron";
import { macClock, type SystemClock } from "../src/systemClock.ts";
import { handleIpc, type IpcRegistrar, type Trusted } from "./ipc-main.ts";

type Defaults = Pick<SystemPreferences, "getUserDefault">;

const read = <T>(get: () => T): T | undefined => {
  try {
    return get();
  } catch {
    return undefined;
  }
};

/** This Mac's clock; elsewhere what the system locale says. */
export function readSystemClock(app: Pick<App, "getSystemLocale">, defaults: Defaults | undefined, platform: NodeJS.Platform = process.platform): SystemClock {
  const locale = read(() => app.getSystemLocale()) || "en";
  if (platform !== "darwin" || !defaults) return macClock({ locale });
  const firstWeekday = read(() => defaults.getUserDefault("AppleFirstWeekday", "dictionary"))?.gregorian;
  return macClock({
    locale,
    force24: read(() => defaults.getUserDefault("AppleICUForce24HourTime", "boolean")) === true,
    force12: read(() => defaults.getUserDefault("AppleICUForce12HourTime", "boolean")) === true,
    firstWeekday: typeof firstWeekday === "number" ? firstWeekday : undefined,
  });
}

export function registerSystemClockIpc({
  ipcMain,
  trusted,
  app,
  systemPreferences,
}: {
  ipcMain: Pick<IpcRegistrar, "handle">;
  trusted: Trusted;
  app: Pick<App, "getSystemLocale">;
  systemPreferences?: Defaults;
}) {
  return handleIpc(ipcMain, {
    "gooko:systemClock": (event) => (trusted(event) ? readSystemClock(app, systemPreferences) : undefined),
  });
}
