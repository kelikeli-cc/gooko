// The version and build a desktop build carries: apps/desktop/package.json's, or, when the release workflow builds a
// release, the ones it planned from the tag and the run (GOOKO_VERSION and GOOKO_BUILD, scripts/desktop-release.mjs).
// scripts/package.mjs writes them into the app and its server, scripts/desktop-publish.mjs into the release.
import { parseVersion } from "../../../src/shared/version.ts";

/** `{ version, build }` from the package (`version`, `gookoBuild`) and the environment's overrides; throws on a bad one. */
export function desktopReleaseId(pkg, env = process.env) {
  const declared = String(pkg.version);
  if (!/^\d+\.\d+\.\d+$/.test(declared) || !parseVersion(declared)) {
    throw new Error(`apps/desktop/package.json's version is X.Y.Z (a prerelease is named by its tag): ${declared}`);
  }
  const version = env.GOOKO_VERSION?.trim() || declared;
  // A release of the declared X.Y.Z, or that version itself: the tag cannot name a version the commit does not declare.
  if (!parseVersion(version) || version.includes("+") || version.replace(/-.*$/, "") !== declared) {
    throw new Error(`version ${version} is not ${declared} (apps/desktop/package.json) or a prerelease of it`);
  }
  const override = env.GOOKO_BUILD?.trim();
  if (override && !/^[1-9]\d{0,8}$/.test(override)) throw new Error(`GOOKO_BUILD is not a build number: ${override}`);
  const build = override ? Number(override) : Number.isInteger(pkg.gookoBuild) && pkg.gookoBuild >= 1 ? pkg.gookoBuild : 1;
  return { version, build };
}
