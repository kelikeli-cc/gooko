// The version and build a desktop build carries: apps/desktop/package.json's, the build replaced by the one the release
// workflow planned from its run (GOOKO_BUILD, scripts/desktop-release.mjs). scripts/package.mjs writes them into the
// app and its server, scripts/desktop-publish.mjs into the release.
import { parseVersion } from "../../../src/shared/version.ts";

/** `{ version, build }` from the package (`version`, `gookoBuild`) and the environment's build; throws on a bad one. */
export function desktopReleaseId(pkg, env = process.env) {
  const version = String(pkg.version);
  if (!/^\d+\.\d+\.\d+$/.test(version) || !parseVersion(version)) throw new Error(`apps/desktop/package.json's version is X.Y.Z: ${version}`);
  const override = env.GOOKO_BUILD?.trim();
  if (override && !/^[1-9]\d{0,8}$/.test(override)) throw new Error(`GOOKO_BUILD is not a build number: ${override}`);
  const build = override ? Number(override) : Number.isInteger(pkg.gookoBuild) && pkg.gookoBuild >= 1 ? pkg.gookoBuild : 1;
  return { version, build };
}
