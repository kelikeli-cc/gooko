// The cua-driver release Gooko is developed and tested against, and the one command that installs it or updates to
// it. The doctor, the computer tool's answers and the desktop app's settings give this same command: Homebrew's cask
// lags behind, and the installer without a version takes the newest release, which Gooko has not been tested on.

/** Older drivers have known problems this release works around or cannot fix. */
export const TESTED_CUA_DRIVER = "0.78.0";

/**
 * cua.ai's installer pinned to the tested release, then the driver's own guide through the two permissions; run again,
 * it updates and keeps them. Without `NO_CONNECT` the installer also adds itself to the person's Claude Code, Codex and
 * Cursor, which nobody asked Gooko for. Fetched first, so a failed download ends it instead of running an empty script.
 */
export const CUA_DRIVER_INSTALL = `installer="$(curl -fsSL https://cua.ai/driver/install.sh)" && CUA_DRIVER_RS_VERSION=${TESTED_CUA_DRIVER} CUA_DRIVER_NO_CONNECT=1 CUA_DRIVER_NO_TEST=1 /bin/bash -c "$installer" && /Applications/CuaDriver.app/Contents/MacOS/cua-driver permissions grant`;

/**
 * Whether `version` is an older release than the tested one (dotted numbers; anything after them, such as `-beta`, is
 * not compared). A newer release than the tested one is not offered as an update: Gooko has not been tested on it.
 */
export function olderThanTested(version: string): boolean {
  const parts = (v: string) => (/^\d+(?:\.\d+)*/.exec(v)?.[0] ?? "").split(".").map(Number);
  const [x, y] = [parts(version), parts(TESTED_CUA_DRIVER)];
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d < 0;
  }
  return false;
}
