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

/**
 * A macOS locale identifier as a BCP 47 tag with the region formats follow: "en_DE" is "en-DE", and a region set apart
 * from the language ("en_US@rg=dezzzz": English, formats of Germany) replaces the language's own. Undefined when it is
 * not a locale.
 */
export function systemRegionLocale(identifier: string | undefined): string | undefined {
  if (!identifier) return undefined;
  const [base = "", keywords = ""] = identifier.replace(/_/g, "-").split("@");
  const rg = /(?:^|;)\s*rg\s*=\s*([a-z]{2})/i.exec(keywords)?.[1]?.toUpperCase();
  try {
    const locale = new Intl.Locale(base, rg ? { region: rg } : {});
    return new Intl.Locale(locale.language, {
      ...(locale.script ? { script: locale.script } : {}),
      ...(locale.region ? { region: locale.region } : {}),
    }).toString();
  } catch {
    return undefined;
  }
}

/**
 * This Mac's locale for the window. `app.getSystemLocale()` is `[NSLocale currentLocale]` on macOS: the region set in
 * System Settings, the one macOS formats dates and numbers by. Not `getPreferredSystemLanguages()` (the language list,
 * whose region is only a default country code), nor `Intl` in this process (the environment's `LANG`, unset for an app
 * opened from the Finder).
 */
export function readSystemLocale(app: Pick<App, "getSystemLocale">): string | undefined {
  return systemRegionLocale(read(() => app.getSystemLocale()));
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
    "gooko:systemLocale": (event) => (trusted(event) ? readSystemLocale(app) : undefined),
  });
}
