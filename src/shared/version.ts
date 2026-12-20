// Which of two releases is newer, one rule for every place that asks: the desktop app's update
// (apps/desktop/electron/updater.ts), the app starting its server's update (apps/desktop/electron/server-install.ts)
// and the server's update from an app (src/update/app-source.ts). The version goes first, by SemVer 2.0 precedence: a
// prerelease comes before its release (0.2.0-beta.1 < 0.2.0-beta.2 < 0.2.0), so a hotfix 0.1.2 with a higher build is
// still older than 0.2.0-beta.1. The build only orders releases of the same version.

/** A release as a feed or a `release.json` names it. */
export interface Release {
  readonly version: string;
  readonly build: number;
}

interface Version {
  readonly core: readonly [bigint, bigint, bigint];
  /** Prerelease identifiers (`beta.1` → ["beta", 1n]); none for a release. */
  readonly pre: readonly (string | bigint)[];
}

// SemVer 2.0's grammar: numbers without leading zeros, prerelease identifiers numeric (likewise) or with a non-digit.
const NUMBER = "(0|[1-9]\\d*)";
const IDENTIFIER = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
const SEMVER = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-(${IDENTIFIER}(?:\\.${IDENTIFIER})*))?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`);

/** `X.Y.Z`, with an optional prerelease and build metadata (ignored, as SemVer says); undefined when it is not that. */
export function parseVersion(value: string): Version | undefined {
  const match = SEMVER.exec(String(value ?? "").trim());
  if (!match) return undefined;
  // Numbers as bigint: a long one (a timestamp) keeps every digit.
  const pre = match[4] ? match[4].split(".").map((part) => (/^\d+$/.test(part) ? BigInt(part) : part)) : [];
  return { core: [BigInt(match[1]!), BigInt(match[2]!), BigInt(match[3]!)], pre };
}

const sign = (n: number | bigint) => (n > 0 ? 1 : n < 0 ? -1 : 0);

/** SemVer precedence of two parsed versions: -1, 0 or 1. */
function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i += 1) if (a.core[i] !== b.core[i]) return sign(a.core[i]! - b.core[i]!);
  // A release is newer than any of its prereleases.
  if (!a.pre.length || !b.pre.length) return sign(b.pre.length - a.pre.length);
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i += 1) {
    const x = a.pre[i];
    const y = b.pre[i];
    // A longer set of identifiers is newer when all before are equal.
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    if (x === y) continue;
    // Numbers sort numerically and before words; words by ASCII.
    if (typeof x === "bigint" && typeof y === "bigint") return sign(x - y);
    if (typeof x === "bigint") return -1;
    if (typeof y === "bigint") return 1;
    return x < y ? -1 : 1;
  }
  return 0;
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
  return compareVersions(x, y) || sign(buildOf(a) - buildOf(b));
}

/**
 * The release a git tag names: `v1.2.3`, `v1.2.3-beta.4`, and `v<version>-<build>` of the releases published before
 * the release workflow (`v0.1.1-203`, whose number is its build, not a prerelease). Undefined for any other name.
 */
export function releaseOfTag(tag: string): Release | undefined {
  const name = tag.replace(/^refs\/tags\//, "");
  const published = /^v(\d+\.\d+\.\d+)-(\d+)$/.exec(name);
  if (published && parseVersion(published[1]!)) return { version: published[1]!, build: Number(published[2]) };
  const release = /^v(\d+\.\d+\.\d+(?:-beta\.\d+)?)$/.exec(name);
  return release && parseVersion(release[1]!) ? { version: release[1]!, build: 0 } : undefined;
}
