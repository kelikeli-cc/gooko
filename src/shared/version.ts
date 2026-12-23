// Which of two releases is newer, one rule for every place that asks: the desktop app's update
// (apps/desktop/electron/updater.ts), the app starting its server's update (apps/desktop/electron/server-install.ts)
// and the server's update from an app (src/update/app-source.ts). The version goes first, so a hotfix 0.1.2 with a
// higher build is still older than 0.2.0; the build only orders releases of the same version.
//
// A version is X.Y.Z. The two betas ever published (0.2.0-beta.1, 0.3.0-beta.1) are still read, as older than their
// release, so that a Mac or a checkout on one updates; nothing makes one any more.

/** A release as a feed or a `release.json` names it. */
export interface Release {
  readonly version: string;
  readonly build: number;
}

const NUMBER = "(0|[1-9]\\d{0,8})";
const VERSION = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-beta\\.${NUMBER})?$`);

/**
 * A version's numbers, compared left to right; undefined when it is not one. The last is a beta's own number, or
 * Infinity for a release: above every beta of it.
 */
export function parseVersion(value: string): readonly number[] | undefined {
  const match = VERSION.exec(value);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? Number.POSITIVE_INFINITY : Number(match[4])] : undefined;
}

const buildOf = (release: Release) => (Number.isInteger(release.build) ? release.build : 0);

/**
 * -1, 0 or 1 as `a` is older than, the same as or newer than `b`: the version first, then the build. Undefined when
 * either version is not one: no update is decided on a version nobody can read.
 */
export function compareReleases(a: Release, b: Release): number | undefined {
  const x = parseVersion(a.version);
  const y = parseVersion(b.version);
  if (!x || !y) return undefined;
  const differs = x.findIndex((part, i) => part !== y[i]);
  return differs < 0 ? Math.sign(buildOf(a) - buildOf(b)) : x[differs]! > y[differs]! ? 1 : -1;
}

/**
 * The release a git tag names: `v1.2.3`, and `v<version>-<build>` of the releases published before the release
 * workflow (`v0.1.1-203`). Undefined for any other name.
 */
export function releaseOfTag(tag: string): Release | undefined {
  const match = /^(?:refs\/tags\/)?v(.+?)(?:-(\d+))?$/.exec(tag);
  return match && parseVersion(match[1]!) ? { version: match[1]!, build: Number(match[2] ?? 0) } : undefined;
}
