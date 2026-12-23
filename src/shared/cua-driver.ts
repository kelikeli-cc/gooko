// The cua-driver release Gooko is developed and tested against, and the one command that installs it or updates to
// it. The doctor, the computer tool's answers and the desktop app's settings give this same command: Homebrew's cask
// lags behind, and the installer without a version takes the newest release, which Gooko has not been tested on.

/** Older drivers have known problems this release works around or cannot fix. */
export const TESTED_CUA_DRIVER = "0.78.0";

/** Why an install ended: no download, no right to write to /Applications, or anything else (a wrong file, no space). */
export type CuaInstallFailure = "download" | "permission" | "other";
export type CuaInstallState =
  | { readonly phase: "downloading"; readonly percent: number }
  | { readonly phase: "installing" }
  | { readonly phase: "failed"; readonly reason: CuaInstallFailure };

/** That release's archive as GitHub serves it, and who signed the app in it (src/cua-setup.ts checks all of it). */
export const CUA_DRIVER_RELEASE = {
  url: `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${TESTED_CUA_DRIVER}/cua-driver-rs-${TESTED_CUA_DRIVER}-darwin-universal.tar.gz`,
  size: 74_268_522,
  sha256: "546c5d851bb98229ad40180dc990d00951d51564fa1e5c45d88b89d1216a8248",
  appPath: `cua-driver-rs-${TESTED_CUA_DRIVER}-darwin-universal/CuaDriver.app`,
  bundleId: "com.trycua.driver",
  teamId: "YCK386LBJ7",
};

/**
 * cua.ai's installer pinned to the tested release, then the driver's own guide through the two permissions; run again,
 * it updates and keeps them. Without `NO_CONNECT` the installer also adds itself to the person's Claude Code, Codex and
 * Cursor, which nobody asked Gooko for. Fetched first, so a failed download ends it instead of running an empty script.
 */
export const CUA_DRIVER_INSTALL = `installer="$(curl -fsSL https://cua.ai/driver/install.sh)" && CUA_DRIVER_RS_VERSION=${TESTED_CUA_DRIVER} CUA_DRIVER_NO_CONNECT=1 CUA_DRIVER_NO_TEST=1 /bin/bash -c "$installer" && /Applications/CuaDriver.app/Contents/MacOS/cua-driver permissions grant`;

/** Its own guide, for a machine that is no Mac: Gooko does not install it there. */
export const CUA_DRIVER_DOCS = "https://cua.ai/docs/cua-driver";

/** Where a person sets it up, to end a sentence an agent reads. */
export const whereToSetUpCuaDriver = (platform: string): string =>
  platform === "darwin"
    ? "in Gooko's Settings → Browser & computer use (one install and two macOS permissions)"
    : `on the computer Gooko runs on, which needs a desktop session for it (${CUA_DRIVER_DOCS})`;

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
