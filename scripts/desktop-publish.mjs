// One-command signed macOS Desktop builder & release publisher (iOS releases go to TestFlight: scripts/ios-release.mjs).
// Builds & signs Gooko.app once on the dev Mac ("Gooko Local Signing"), notarizes it and staples its ticket, makes
// Gooko.dmg for first-time installs from that stapled app and notarizes and staples the DMG too (so the app a person
// copies out of the DMG carries its own ticket and opens offline), then makes the
// update archives (.zip, .aar, delta .pack) from the stapled app, writes latest.json (with SHA-256), and uploads
// binaries BEFORE latest.json so Macs never see a manifest before its artifact is ready.
//
// Usage:
//   pnpm desktop:publish --bump --install-local --notes "What changed" --notes-zh "改了什么"
//   pnpm desktop:publish --bump --install-local --sync-host <ssh alias> --notes "…" --notes-zh "…"
//   pnpm desktop:publish --skip-build --github --notes "…" --notes-zh "…"   # go on from a run that broke off: what
//                                                                            # is done (DMG, notarization, stapling)
//                                                                            # is not redone
// Notes in both languages are required (scripts/release-notes.mjs).
//   pnpm desktop:publish --github --notes "…" --notes-zh "…"   # a public release on GitHub (needs notarization)
//   pnpm desktop:publish --dry-run
// --github publishes to the repository of the app's release feed (`gookoReleaseFeed` in apps/desktop/package.json),
// where every Gooko.app reads it (apps/desktop/electron/public-release.ts): one release per build, tagged
// v<version>-<build>, its files uploaded before its latest.json, and made the latest only then. --install-local puts the
// build in this Mac's /Applications; --sync-host <ssh alias> in that Mac's.
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { isDeveloperIdSigned, isStapled, notarizeAndStapleApp, notarizeAndStapleDmg, resolveNotaryAuthArgs } from "../apps/desktop/scripts/codesign.mjs";
import { readNotesArg, releaseNotes } from "./release-notes.mjs";

const require = createRequire(import.meta.url);
const { buildDeltaPack } = require("../apps/desktop/electron/delta-update.ts");
const { validateAaEntries, validateZipEntries } = require("../apps/desktop/electron/updater-stage.ts");

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DESKTOP_ROOT = join(ROOT, "apps/desktop");
const DESKTOP_PKG_PATH = join(DESKTOP_ROOT, "package.json");
const OUT_DIR = join(DESKTOP_ROOT, "out");
const ARCH = process.arch === "x64" ? "x64" : "arm64";
const APP_DIR = join(OUT_DIR, `Gooko-darwin-${ARCH}`);
const APP_BUNDLE = join(APP_DIR, "Gooko.app");
const DMG_PATH = join(OUT_DIR, "Gooko.dmg");
const ZIP_NAME = `Gooko-darwin-${ARCH}.zip`;
const ZIP_PATH = join(OUT_DIR, ZIP_NAME);
const AAR_NAME = `Gooko-darwin-${ARCH}.aar`;
const AAR_PATH = join(OUT_DIR, AAR_NAME);
const DELTA_MANIFEST_NAME = `Gooko-darwin-${ARCH}.delta.json`;
const DELTA_MANIFEST_PATH = join(OUT_DIR, DELTA_MANIFEST_NAME);
const DELTA_PACK_NAME = `Gooko-darwin-${ARCH}.pack`;
const DELTA_PACK_PATH = join(OUT_DIR, DELTA_PACK_NAME);
const STAGE_DIR = join(OUT_DIR, "desktop-feed");

function parseArgs(argv) {
  const opts = {
    bump: false,
    notes: null,
    notesZh: null,
    skipBuild: false,
    dryRun: false,
    installLocal: false,
    syncHost: "",
    github: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const taken = readNotesArg(argv, i, opts);
    if (taken) i += taken - 1;
    else if (arg === "--bump") opts.bump = true;
    else if (arg === "--skip-build") opts.skipBuild = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--install-local") opts.installLocal = true;
    else if (arg === "--sync-host") {
      opts.syncHost = argv[++i] ?? "";
      if (!opts.syncHost || opts.syncHost.startsWith("--")) throw new Error("--sync-host needs the ssh alias of the Mac to install on");
    } else if (arg === "--github") opts.github = true;
    else throw new Error(`unknown option: ${arg}`);
  }
  return opts;
}

function readDesktopPkg() {
  const pkg = JSON.parse(readFileSync(DESKTOP_PKG_PATH, "utf8"));
  const build = Number.isInteger(pkg.gookoBuild) && pkg.gookoBuild >= 1 ? pkg.gookoBuild : 1;
  return { version: String(pkg.version), build, feed: typeof pkg.gookoReleaseFeed === "string" ? pkg.gookoReleaseFeed : "" };
}

/** `owner/repo` of a GitHub "latest release" asset address: the repository the app reads its releases from. */
function githubRepoOf(feed) {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases\/latest\/download\/latest\.json$/.exec(feed);
  if (!match) throw new Error(`--github: gookoReleaseFeed is not a GitHub release address: ${feed || "(none)"}`);
  return match[1];
}

function bumpDesktopBuild() {
  const raw = readFileSync(DESKTOP_PKG_PATH, "utf8");
  const { version, build } = readDesktopPkg();
  const nextBuild = build + 1;
  const next = raw.replace(/^(\s*"gookoBuild":\s*)\d+/m, `$1${nextBuild}`);
  if (next === raw) throw new Error(`could not update "gookoBuild" in ${DESKTOP_PKG_PATH}`);
  writeFileSync(DESKTOP_PKG_PATH, next, "utf8");
  console.log(`bumped desktop build: ${version} (${build} -> ${nextBuild})`);
  return { version, build: nextBuild };
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

const opts = parseArgs(process.argv.slice(2));
const notes = releaseNotes(opts);
if (!opts.dryRun && !opts.github && !opts.installLocal && !opts.syncHost) {
  console.error("error: name where the build goes: --github, --install-local and/or --sync-host <ssh alias> (or use --dry-run).");
  process.exit(1);
}
const githubRepo = opts.github ? githubRepoOf(readDesktopPkg().feed) : "";
// The release's tag points at this commit, which must be on GitHub already; checked before the long build.
const githubTarget = opts.github ? execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim() : "";
if (opts.github && !opts.dryRun) {
  if (execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: ROOT, encoding: "utf8" }).trim()) {
    throw new Error("--github: commit your changes first: a public release is built from a commit");
  }
  if (!execFileSync("git", ["branch", "-r", "--contains", githubTarget], { cwd: ROOT, encoding: "utf8" }).trim()) {
    throw new Error(`--github: push ${githubTarget.slice(0, 9)} first: the release is tagged on that commit`);
  }
}
if (opts.github && opts.bump) {
  // The release is tagged on the pushed commit: the bumped build has to be that commit.
  throw new Error("--github cannot be combined with --bump: bump, commit and push the build first");
}
if (opts.bump && opts.skipBuild) {
  throw new Error("--bump cannot be combined with --skip-build (built bundle would not match bumped build number)");
}
const { version, build } = opts.bump ? bumpDesktopBuild() : readDesktopPkg();

const run = promisify(execFile);
const timed = async (label, work) => {
  const start = Date.now();
  await work();
  // "Ready after": the delta pack holds this thread, so a process that ends meanwhile is seen when it lets go.
  console.log(`    ${label}: ready after ${((Date.now() - start) / 1000).toFixed(1)} s`);
};

if (!opts.skipBuild) {
  // package.mjs signs and verifies the bundle; the DMG is made below, beside the update archives.
  execFileSync(process.execPath, [join(DESKTOP_ROOT, "scripts/package.mjs")], { cwd: DESKTOP_ROOT, stdio: "inherit" });
}

if (!existsSync(APP_BUNDLE)) throw new Error(`missing signed app bundle at ${APP_BUNDLE}`);

// Verify the signature (a bundle built earlier, with --skip-build), the non-ad-hoc signing identity and the
// Info.plist version/build before packaging.
if (opts.skipBuild) execFileSync("codesign", ["--verify", "--deep", "--strict", APP_BUNDLE], { stdio: "inherit" });
const drOutput = execFileSync("codesign", ["-d", "-r-", APP_BUNDLE], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
if (/\bcdhash\b/i.test(drOutput) || (!/\bcertificate\s+leaf\b/i.test(drOutput) && !/\banchor\s+apple\s+generic\b/i.test(drOutput))) {
  throw new Error("refusing to publish ad-hoc signed Gooko.app (missing persistent certificate Designated Requirement)");
}
const plistPath = join(APP_BUNDLE, "Contents", "Info.plist");
const bundleVersion = execFileSync("/usr/bin/plutil", ["-extract", "CFBundleShortVersionString", "raw", "-o", "-", plistPath], { encoding: "utf8" }).trim();
const bundleBuild = execFileSync("/usr/bin/plutil", ["-extract", "CFBundleVersion", "raw", "-o", "-", plistPath], { encoding: "utf8" }).trim();
if (bundleVersion !== version || bundleBuild !== String(build)) {
  throw new Error(`bundle Info.plist mismatch: expected ${version} (${build}), got ${bundleVersion} (${bundleBuild})`);
}

// Two uploads to Apple before the update archives, so they hold the stapled app: the app first, then the DMG made from
// it. A DMG's ticket is stapled to the DMG only, so an app put in it unstapled would need Apple's servers on its first
// launch. A step already done (the app stapled, a DMG made from this build since, a ticket stapled) is not done
// again: a run that broke off goes on with --skip-build.
const notaryAuth = !opts.dryRun && isDeveloperIdSigned(APP_BUNDLE) ? resolveNotaryAuthArgs() : null;
if (notaryAuth && !isStapled(APP_BUNDLE)) notarizeAndStapleApp(APP_BUNDLE, notaryAuth);
// Stapling writes the ticket into Contents/CodeResources: a DMG older than that holds the app without it.
const ticketFile = join(APP_BUNDLE, "Contents", "CodeResources");
const appChangedAt = Math.max(statSync(plistPath).mtimeMs, existsSync(ticketFile) ? statSync(ticketFile).mtimeMs : 0);
if (!(existsSync(DMG_PATH) && statSync(DMG_PATH).mtimeMs > appChangedAt)) {
  console.log("==> Creating Gooko.dmg");
  await timed("dmg", () => run(process.execPath, [join(DESKTOP_ROOT, "scripts/dmg.mjs")], { cwd: DESKTOP_ROOT }));
}
if (notaryAuth && !isStapled(DMG_PATH)) notarizeAndStapleDmg(DMG_PATH, notaryAuth);

// The three archives don't depend on each other: the zip and the Apple Archive are other processes, so they run while
// this one builds the delta pack (synchronous, on this thread); the slowest (the zip) sets the time.
console.log(`==> Creating ${ZIP_NAME}, ${AAR_NAME} (LZFSE) and ${DELTA_PACK_NAME} side by side`);
for (const file of [ZIP_PATH, AAR_PATH, DELTA_PACK_PATH, DELTA_MANIFEST_PATH]) rmSync(file, { force: true });
const archives = Promise.all([
  timed("zip", async () => {
    await run("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", APP_BUNDLE, ZIP_PATH]);
    const { stdout } = await run("/usr/bin/zipinfo", ["-1", ZIP_PATH], { maxBuffer: 16 * 1024 * 1024 });
    validateZipEntries(stdout);
  }),
  // LZFSE: about 1 s on all cores where LZMA took 14, for an archive some 40% larger; the delta pack is what
  // updates normally download, this is the fallback.
  timed("aar", async () => {
    await run("/usr/bin/aa", ["archive", "-D", APP_BUNDLE, "-o", AAR_PATH, "-a", "lzfse"]);
    const { stdout } = await run("/usr/bin/aa", ["list", "-i", AAR_PATH], { maxBuffer: 16 * 1024 * 1024 });
    validateAaEntries(stdout);
  }),
]);
// Keep a failure of one from going unhandled while the delta pack is built.
archives.catch(() => undefined);
let deltaMeta;
await timed("delta pack", async () => {
  deltaMeta = buildDeltaPack(APP_BUNDLE, DELTA_PACK_PATH, DELTA_MANIFEST_PATH);
});
await archives;

const zipSize = statSync(ZIP_PATH).size;
const zipSha256 = await sha256File(ZIP_PATH);
const aarSize = statSync(AAR_PATH).size;
const aarSha256 = await sha256File(AAR_PATH);

rmSync(STAGE_DIR, { recursive: true, force: true });
mkdirSync(STAGE_DIR, { recursive: true });
copyFileSync(ZIP_PATH, join(STAGE_DIR, ZIP_NAME));
copyFileSync(AAR_PATH, join(STAGE_DIR, AAR_NAME));
copyFileSync(DELTA_MANIFEST_PATH, join(STAGE_DIR, DELTA_MANIFEST_NAME));
copyFileSync(DELTA_PACK_PATH, join(STAGE_DIR, DELTA_PACK_NAME));
copyFileSync(DMG_PATH, join(STAGE_DIR, "Gooko.dmg"));

console.log(
  `==> Staged desktop release: Gooko ${version} (build ${build}, ${ARCH}), zip ${(zipSize / 1048576).toFixed(1)} MiB, aar ${(aarSize / 1048576).toFixed(1)} MiB, pack ${(deltaMeta.packSize / 1048576).toFixed(1)} MiB (${deltaMeta.uniqueBlocks} blocks), dmg ${(statSync(DMG_PATH).size / 1048576).toFixed(1)} MiB`,
);

// The public release's manifest, with every file at its GitHub download address.
const GITHUB_DIR = join(STAGE_DIR, "github");
const githubTag = `v${version}-${build}`;
if (opts.github) {
  const asset = (name) => `https://github.com/${githubRepo}/releases/download/${githubTag}/${name}`;
  const githubManifest = {
    version,
    build,
    arch: ARCH,
    platform: "darwin",
    sha256: zipSha256,
    size: zipSize,
    notes: notes.en,
    localizedNotes: { "zh-CN": notes.zh },
    publishedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    zipPath: asset(ZIP_NAME),
    aarPath: asset(AAR_NAME),
    aarSha256,
    aarSize,
    delta: {
      manifestPath: asset(DELTA_MANIFEST_NAME),
      manifestSha256: deltaMeta.manifestSha256,
      manifestSize: deltaMeta.manifestSize,
      packPath: asset(DELTA_PACK_NAME),
      packSize: deltaMeta.packSize,
      blockSize: deltaMeta.blockSize,
    },
    dmgPath: asset("Gooko.dmg"),
  };
  mkdirSync(GITHUB_DIR, { recursive: true });
  writeFileSync(join(GITHUB_DIR, "latest.json"), `${JSON.stringify(githubManifest, null, 2)}\n`, "utf8");
  writeFileSync(join(GITHUB_DIR, "notes.md"), `${notes.en}\n\n---\n\n${notes.zh}\n`, "utf8");
}

if (opts.dryRun) {
  console.log(`    Dry run: staged at ${STAGE_DIR}`);
  if (opts.github) console.log(`    GitHub: ${githubRepo} release ${githubTag} on ${githubTarget.slice(0, 9)}, manifest at ${join(GITHUB_DIR, "latest.json")}`);
  process.exit(0);
}

if (opts.github) {
  // Downloaded by anyone: Gatekeeper opens only a notarized app, and the app's updater installs only a Developer ID one.
  if (!isDeveloperIdSigned(APP_BUNDLE) || !isStapled(DMG_PATH) || !isStapled(APP_BUNDLE)) {
    throw new Error("--github: the app and the DMG must be Developer ID signed, notarized and stapled");
  }
  const gh = (args) => execFileSync("gh", [...args, "--repo", githubRepo], { cwd: ROOT, stdio: "inherit" });
  const files = [ZIP_NAME, AAR_NAME, DELTA_MANIFEST_NAME, DELTA_PACK_NAME, "Gooko.dmg"].map((name) => join(STAGE_DIR, name));
  let state = "";
  try {
    state = execFileSync("gh", ["release", "view", githubTag, "--repo", githubRepo, "--json", "isDraft", "--jq", ".isDraft"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    // Not there yet is the usual answer; anything else (signed out, offline) stops here rather than make a second one.
    if (!/release not found/i.test(String(error?.stderr ?? ""))) throw error;
  }
  if (state === "false") throw new Error(`--github: ${githubTag} is published already; bump the build`);
  console.log(`==> Publishing ${githubTag} to github.com/${githubRepo} (a draft until every file is up)`);
  if (state === "true") gh(["release", "upload", githubTag, ...files, "--clobber"]);
  else {
    gh([
      "release",
      "create",
      githubTag,
      ...files,
      "--draft",
      "--target",
      githubTarget,
      "--title",
      `Gooko ${version} (${build})`,
      "--notes-file",
      join(GITHUB_DIR, "notes.md"),
    ]);
  }
  gh(["release", "upload", githubTag, join(GITHUB_DIR, "latest.json"), "--clobber"]);
  // A draft from a run that broke off gets this run's commit, title and notes too.
  gh([
    "release",
    "edit",
    githubTag,
    "--target",
    githubTarget,
    "--title",
    `Gooko ${version} (${build})`,
    "--notes-file",
    join(GITHUB_DIR, "notes.md"),
    "--draft=false",
    "--latest",
  ]);
}

if (opts.installLocal) {
  console.log("==> Updating local /Applications/Gooko.app");
  try {
    execFileSync("osascript", ["-e", 'tell application "Gooko" to quit'], { stdio: "ignore" });
  } catch {}
  execFileSync("sleep", ["1"]);
  rmSync("/Applications/Gooko.app", { recursive: true, force: true });
  execFileSync("ditto", [APP_BUNDLE, "/Applications/Gooko.app"], { stdio: "inherit" });
  execFileSync("open", ["-a", "/Applications/Gooko.app"], { stdio: "inherit" });
}

if (opts.syncHost) {
  console.log(`==> Syncing signed Gooko.app to ${opts.syncHost}:/Applications/Gooko.app`);
  execFileSync("rsync", ["-a", "--delete", `${APP_BUNDLE}/`, `${opts.syncHost}:/tmp/Gooko.app.new/`], { stdio: "inherit" });
  execFileSync(
    "ssh",
    [
      opts.syncHost,
      `zsh -lc 'codesign --verify --deep --strict /tmp/Gooko.app.new && (osascript -e "tell application \\"Gooko\\" to quit" 2>/dev/null || true); sleep 1; pkill -x Gooko 2>/dev/null || true; rm -rf /Applications/Gooko.app && mv /tmp/Gooko.app.new /Applications/Gooko.app && open -a /Applications/Gooko.app'`,
    ],
    { stdio: "inherit" },
  );
}

console.log(
  opts.github
    ? "==> Desktop release published: every Gooko.app finds it on its next check."
    : "==> Desktop build done (not published: the public feed is --github).",
);
