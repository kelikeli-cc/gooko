// Unified version bumper for the Gooko monorepo (Server, Desktop, and iOS).
// Usage:
//   pnpm version:bump                # show current versions
//   pnpm version:bump build          # increment iOS CURRENT_PROJECT_VERSION only (keep X.Y.Z)
//   pnpm version:bump patch|minor|major|<X.Y.Z>
//                                    # update version in package.json, apps/desktop/package.json,
//                                    # and apps/ios/project.yml (MARKETING_VERSION + build + 1)
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT_PKG = join(ROOT, "package.json");
const DESKTOP_PKG = join(ROOT, "apps/desktop/package.json");
const IOS_PROJECT = join(ROOT, "apps/ios/project.yml");
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/;

function readVersions() {
  const rootPkg = JSON.parse(readFileSync(ROOT_PKG, "utf8"));
  const desktopPkg = JSON.parse(readFileSync(DESKTOP_PKG, "utf8"));
  const iosYml = readFileSync(IOS_PROJECT, "utf8");
  const iosMarketing = iosYml.match(/^\s*MARKETING_VERSION:\s*"?([^"\n]+)"?\s*$/m)?.[1]?.trim();
  const iosBuild = Number(iosYml.match(/^\s*CURRENT_PROJECT_VERSION:\s*"?([^"\n]+)"?\s*$/m)?.[1]?.trim());
  return {
    root: rootPkg.version,
    desktop: desktopPkg.version,
    iosMarketing,
    iosBuild,
    iosYml,
  };
}

function updatePackageVersion(path, version) {
  const raw = readFileSync(path, "utf8");
  const next = raw.replace(/^(\s*"version":\s*)"[^"]+"/m, `$1"${version}"`);
  if (next === raw) throw new Error(`could not update "version" in ${path}`);
  writeFileSync(path, next, "utf8");
}

function updateIosProject(yml, marketingVersion, buildVersion) {
  const next = yml
    .replace(/^(\s*MARKETING_VERSION:\s*)"?[^"\n]+"?/m, `$1"${marketingVersion}"`)
    .replace(/^(\s*CURRENT_PROJECT_VERSION:\s*)"?[^"\n]+"?/m, `$1"${buildVersion}"`);
  if (!next.includes(`MARKETING_VERSION: "${marketingVersion}"`) || !next.includes(`CURRENT_PROJECT_VERSION: "${buildVersion}"`)) {
    throw new Error(`could not update MARKETING_VERSION / CURRENT_PROJECT_VERSION in ${IOS_PROJECT}`);
  }
  writeFileSync(IOS_PROJECT, next, "utf8");
}

function nextSemver(current, target) {
  const match = SEMVER_RE.exec(current);
  if (!match) throw new Error(`current version "${current}" is not valid semver`);
  const [, major, minor, patch] = match.map((v, i) => (i > 0 && i < 4 ? Number(v) : v));
  if (target === "patch") return `${major}.${minor}.${patch + 1}`;
  if (target === "minor") return `${major}.${minor + 1}.0`;
  if (target === "major") return `${major + 1}.0.0`;
  if (SEMVER_RE.test(target)) return target;
  throw new Error(`unsupported target "${target}". Use: build | patch | minor | major | X.Y.Z`);
}

const arg = process.argv[2];
const current = readVersions();

if (!arg || arg === "--show" || arg === "-s") {
  console.log(`server:  ${current.root}`);
  console.log(`desktop: ${current.desktop}`);
  console.log(`ios:     ${current.iosMarketing} (build ${current.iosBuild})`);
  process.exit(0);
}

if (!Number.isInteger(current.iosBuild) || current.iosBuild < 1) {
  throw new Error(`invalid CURRENT_PROJECT_VERSION in ${IOS_PROJECT}`);
}

const nextBuild = current.iosBuild + 1;

if (arg === "build") {
  updateIosProject(current.iosYml, current.root, nextBuild);
  console.log(`bumped iOS build: ${current.root} (${current.iosBuild} -> ${nextBuild})`);
  process.exit(0);
}

const nextVersion = nextSemver(current.root, arg);
updatePackageVersion(ROOT_PKG, nextVersion);
updatePackageVersion(DESKTOP_PKG, nextVersion);
updateIosProject(current.iosYml, nextVersion, nextBuild);
console.log(`bumped monorepo version: ${current.root} (${current.iosBuild}) -> ${nextVersion} (${nextBuild})`);
