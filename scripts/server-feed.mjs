// The feed a standalone server updates from (docs/server.md): `server.json`, beside the Linux packages of a release.
// Read by src/update/standalone-source.ts.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** What a release serves. A server on a platform left out would find no update. */
export const SERVER_PLATFORMS = ["linux-x64", "linux-arm64"];

export const serverPackageName = (platform) => `gooko-server-${platform}.tar.gz`;

/**
 * The feed of the packages in `dir` (scripts/server-package.mjs makes them) and every file of theirs to publish.
 * `asset` gives a file's address in the release. Throws unless every platform's package is there and is what its
 * SHA-256 file says, and holds the release the feed names: they were built on other machines, and a server that
 * installed another build than it was told would take the next check for an update again.
 */
export function serverFeed({ dir, version, build, asset }) {
  const files = {};
  const publish = [];
  for (const platform of SERVER_PLATFORMS) {
    const name = serverPackageName(platform);
    const path = join(dir, name);
    if (!existsSync(path) || !existsSync(`${path}.sha256`)) throw new Error(`${name} and its .sha256 are missing in ${dir}`);
    const sha256 = createHash("sha256").update(readFileSync(path)).digest("hex");
    if (readFileSync(`${path}.sha256`, "utf8").split(/\s/)[0] !== sha256) throw new Error(`${name} is not the package its .sha256 names`);
    const inside = JSON.parse(execFileSync("tar", ["-xzOf", path, "gooko-server/server/release.json"], { encoding: "utf8" }));
    if (inside.version !== version || inside.build !== build) throw new Error(`${name} holds ${inside.version}+${inside.build}, not ${version}+${build}`);
    files[platform] = { url: asset(name), size: statSync(path).size, sha256 };
    publish.push(path, `${path}.sha256`);
  }
  return { feed: { version, build, files }, publish };
}
