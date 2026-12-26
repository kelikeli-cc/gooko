// Builds Gooko.app (macOS, this Mac's architecture) into out/: the renderer bundle, Electron's bundled main process,
// its runtime dependencies (ws, htmlparser2, ipaddr.js and transitive deps), and the embedded `Contents/Helpers/Gooko Server.app`:
// the native supervisor that gives launchd-managed server processes Gooko's own macOS TCC identity and icon, with the
// server itself, a Node binary and Pi's search tools inside (scripts/server-bundle.mjs), and the licenses of all of it
// in Contents/Resources (scripts/third-party-notices.mjs).
//   pnpm --filter @gooko/desktop package
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FuseV1Options, FuseVersion, flipFuses } from "@electron/fuses";
import { packager } from "@electron/packager";
import { buildElectron, ELECTRON_MAIN_DEPS } from "./build-electron.mjs";
import { notarizeAndStapleApp, resolveNotaryAuthArgs, resolveSignIdentity, signAppBundle } from "./codesign.mjs";
import { desktopReleaseId } from "./release-id.mjs";
import { bundleServer } from "./server-bundle.mjs";
import { stageRuntimeDependencies } from "./stage-dependencies.mjs";
import { bundledComponents, installedPackages, NOTICES_FILE, renderNotices, vendoredMaterial, WITHOUT_LICENSE_FILE } from "./third-party-notices.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
/** Bundle identifiers and the launchd label: one source for the app, its helper, launchd.sh and the updater. */
const identity = JSON.parse(readFileSync(join(root, "electron", "identity.json"), "utf8"));
const { version, build: gookoBuild } = desktopReleaseId(pkg);
/**
 * The oldest macOS the app says it runs on: the app's and its helper's Info.plist, the helper's launcher (clang would
 * otherwise target the macOS it is built on) and the icon catalog. The bundled Node needs 13.5, Electron 12.
 */
const MIN_MACOS = "15.0";
const stage = join(root, "out", ".stage");
const iconBundle = join(root, "build", "Gooko.icon");
const iconOut = join(root, "out", ".icon");
const launcherSrc = join(root, "scripts", "gooko-server-launcher.c");
const macAppsSrc = join(root, "scripts", "gooko-mac-apps.swift");
const shortcutsSrc = join(root, "scripts", "shortcuts.applescript");
const entitlementsPath = join(root, "build", "entitlements.mac.plist");

/**
 * Builds Gooko.app/Contents/Helpers/Gooko Server.app with a compiled Mach-O supervisor, the program that reaches
 * Reminders, Calendar and Shortcuts for the server, and Gooko's icon.
 */
function buildEmbeddedServerHelper(appPath, icnsPath, assetsCarPath) {
  const helperApp = join(appPath, "Contents", "Helpers", "Gooko Server.app");
  const helperMacOS = join(helperApp, "Contents", "MacOS");
  const helperRes = join(helperApp, "Contents", "Resources");
  const helperBin = join(helperMacOS, "gooko-server");
  rmSync(helperApp, { recursive: true, force: true });
  mkdirSync(helperMacOS, { recursive: true });
  mkdirSync(helperRes, { recursive: true });

  const arch = process.arch === "x64" ? "x86_64" : process.arch;
  execFileSync("xcrun", ["clang", "-O2", "-Wall", "-Wextra", "-Werror", "-arch", arch, `-mmacosx-version-min=${MIN_MACOS}`, "-o", helperBin, launcherSrc], {
    stdio: "inherit",
  });
  chmodSync(helperBin, 0o755);
  // Run by the server, so macOS takes the usage descriptions below and the launcher's entitlements for it.
  const swiftFlags = ["-O", "-warnings-as-errors", "-swift-version", "5", "-parse-as-library", "-target", `${arch}-apple-macos${MIN_MACOS}`];
  execFileSync("xcrun", ["swiftc", ...swiftFlags, "-o", join(helperMacOS, "gooko-mac-apps"), macAppsSrc], { stdio: "inherit" });
  execFileSync("/usr/bin/osacompile", ["-o", join(helperRes, "Shortcuts.scpt"), shortcutsSrc], { stdio: "inherit" });

  // Its command for a person (`gooko-server`), beside the Node and server it runs.
  cpSync(join(root, "..", "..", "scripts", "gooko-server.sh"), join(helperRes, "gooko-server"));
  chmodSync(join(helperRes, "gooko-server"), 0o755);

  if (icnsPath && existsSync(icnsPath)) cpSync(icnsPath, join(helperRes, "Gooko.icns"));
  if (assetsCarPath && existsSync(assetsCarPath)) cpSync(assetsCarPath, join(helperRes, "Assets.car"));

  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleDisplayName</key><string>Gooko</string>
  <key>CFBundleExecutable</key><string>gooko-server</string>
  <key>CFBundleIconFile</key><string>Gooko.icns</string>
  <key>CFBundleIconName</key><string>Gooko</string>
  <key>CFBundleIdentifier</key><string>${identity.serverAppId}</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>Gooko</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${gookoBuild}</string>
  <key>LSMinimumSystemVersion</key><string>${MIN_MACOS}</string>
  <key>LSUIElement</key><true/>
  <key>NSAppleEventsUsageDescription</key><string>Gooko’s assistants use this to work with other apps on your Mac when a task calls for it.</string>
  <key>NSCalendarsFullAccessUsageDescription</key><string>Gooko’s assistants use this to see, add, change and delete your events.</string>
  <key>NSRemindersFullAccessUsageDescription</key><string>Gooko’s assistants use this to see, add, complete and delete your reminders.</string>
</dict>
</plist>
`;
  writeFileSync(join(helperApp, "Contents", "Info.plist"), plist, "utf8");
  // The language macOS takes them in is the system's; `en` has to be there for it to look at the other.
  mkdirSync(join(helperRes, "en.lproj"));
  writeChineseWords(join(helperRes, "zh-Hans.lproj"), {
    NSAppleEventsUsageDescription: "需要时，Gooko 的助手会操作这台 Mac 上的其他应用。",
    NSCalendarsFullAccessUsageDescription: "需要时，Gooko 的助手会查看、添加、修改和删除你的日程。",
    NSRemindersFullAccessUsageDescription: "需要时，Gooko 的助手会查看、添加、完成和删除你的提醒事项。",
  });
  return helperApp;
}

/** What macOS says when it asks for a permission, for a Mac in Chinese; Info.plist has the English. */
function writeChineseWords(lproj, words) {
  mkdirSync(lproj, { recursive: true });
  const lines = Object.entries(words).map(([key, text]) => `"${key}" = "${text}";\n`);
  writeFileSync(join(lproj, "InfoPlist.strings"), lines.join(""), "utf8");
}

execFileSync("pnpm", ["exec", "vite", "build"], { cwd: root, stdio: "inherit" });
const electronOut = await buildElectron();
rmSync(stage, { recursive: true, force: true });
rmSync(iconOut, { recursive: true, force: true });
mkdirSync(join(stage, "node_modules"), { recursive: true });
mkdirSync(iconOut, { recursive: true });
cpSync(join(root, "dist"), join(stage, "dist"), { recursive: true });
cpSync(electronOut, join(stage, "dist-electron"), { recursive: true });

stageRuntimeDependencies(join(electronOut, "main.cjs"), ELECTRON_MAIN_DEPS, join(stage, "node_modules"));
writeFileSync(
  join(stage, "package.json"),
  JSON.stringify({ name: "gooko", productName: "Gooko", version, gookoBuild, gookoReleaseFeed: pkg.gookoReleaseFeed, main: "dist-electron/main.cjs" }, null, 2),
);

// Compile the Icon Composer bundle (Gooko.icon) into macOS 26+ Liquid Glass Assets.car + legacy Gooko.icns.
let iconFile;
let assetsCarFile;
const extraResource = [];
if (existsSync(iconBundle)) {
  execFileSync(
    "xcrun",
    [
      "actool",
      iconBundle,
      "--compile",
      iconOut,
      "--output-format",
      "human-readable-text",
      "--warnings",
      "--errors",
      "--output-partial-info-plist",
      join(iconOut, "icon-info.plist"),
      "--app-icon",
      "Gooko",
      "--include-all-app-icons",
      "--enable-on-demand-resources",
      "NO",
      "--development-region",
      "en",
      "--target-device",
      "mac",
      "--minimum-deployment-target",
      MIN_MACOS,
      "--platform",
      "macosx",
    ],
    { stdio: "inherit" },
  );
  if (existsSync(join(iconOut, "Gooko.icns"))) iconFile = join(iconOut, "Gooko.icns");
  if (existsSync(join(iconOut, "Assets.car"))) {
    assetsCarFile = join(iconOut, "Assets.car");
    extraResource.push(assetsCarFile);
  }
}

const [app] = await packager({
  dir: stage,
  out: join(root, "out"),
  name: "Gooko",
  appBundleId: identity.appId,
  buildVersion: String(gookoBuild),
  platform: "darwin",
  arch: process.arch,
  electronVersion: pkg.devDependencies.electron,
  icon: iconFile,
  extraResource: extraResource.length ? extraResource : undefined,
  overwrite: true,
  prune: false,
  asar: true,
  // The window talks to the server on the local network (macOS asks once) and handles gooko:// pairing links.
  extendInfo: {
    ...(extraResource.length ? { CFBundleIconName: "Gooko" } : {}),
    NSLocalNetworkUsageDescription: "Gooko needs this to find and connect to the computer running Gooko on your network.",
    LSApplicationCategoryType: "public.app-category.developer-tools",
    LSMinimumSystemVersion: MIN_MACOS,
    CFBundleURLTypes: [
      {
        CFBundleURLName: `${identity.appId}.pair`,
        CFBundleURLSchemes: ["gooko"],
      },
    ],
    NSUserActivityTypes: [identity.handoffActivity],
  },
});

const KEPT_LOCALES = new Set(["en.lproj", "zh_CN.lproj", "zh_TW.lproj"]);

/** Removes unused Electron Chromium `.lproj` locale bundles before code signing (~8.4 MB uncompressed). */
function pruneUnusedLocales(appBundle) {
  const dirs = [
    join(appBundle, "Contents", "Frameworks", "Electron Framework.framework", "Versions", "A", "Resources"),
    join(appBundle, "Contents", "Resources"),
  ];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.endsWith(".lproj") && !KEPT_LOCALES.has(entry.name)) {
        rmSync(join(dir, entry.name), { recursive: true, force: true });
      }
    }
  }
}

const appBundle = join(app, "Gooko.app");
pruneUnusedLocales(appBundle);
writeChineseWords(join(appBundle, "Contents", "Resources", "zh_CN.lproj"), {
  NSLocalNetworkUsageDescription: "Gooko 需要查找并连接同一网络中运行 Gooko 的电脑。",
});
const helperApp = buildEmbeddedServerHelper(appBundle, iconFile, assetsCarFile);
const serverCode = [
  join(helperApp, "Contents", "MacOS", "gooko-mac-apps"),
  ...(await bundleServer({
    repoRoot: join(root, "..", ".."),
    resources: join(helperApp, "Contents", "Resources"),
    release: { version, build: gookoBuild },
    cacheDir: join(root, "out", ".cache"),
  })),
];
rmSync(stage, { recursive: true, force: true });
rmSync(iconOut, { recursive: true, force: true });

/**
 * The licenses of what the app ships, in Contents/Resources: THIRD_PARTY_NOTICES.txt (scripts/third-party-notices.mjs)
 * and Electron's LICENSE and LICENSES.chromium.html, which the packager leaves beside the app.
 */
function writeLicenses(packagerOut, appBundle, helperApp) {
  const resources = join(appBundle, "Contents", "Resources");
  const helperResources = join(helperApp, "Contents", "Resources");
  const repoRoot = join(root, "..", "..");
  const nodeVersion = execFileSync(join(helperResources, "node"), ["--version"], { encoding: "utf8" }).trim();
  const packages = [
    ...installedPackages({ repoRoot, desktopDir: root }),
    ...bundledComponents({ electronDir: packagerOut, electronVersion: pkg.devDependencies.electron, helperResources, nodeVersion }),
    ...vendoredMaterial(repoRoot),
  ];
  const unlisted = [...new Set(packages.filter((p) => p.texts.length === 0 && !WITHOUT_LICENSE_FILE.has(p.name)).map((p) => p.name))];
  if (unlisted.length) console.warn(`third-party notices: no license file in ${unlisted.join(", ")} (scripts/third-party-notices.mjs)`);
  writeFileSync(join(resources, NOTICES_FILE), renderNotices({ product: "Gooko", version: `${version} (${gookoBuild})`, packages }));
  cpSync(join(packagerOut, "LICENSE"), join(resources, "LICENSE.electron.txt"));
  cpSync(join(packagerOut, "LICENSES.chromium.html"), join(resources, "LICENSES.chromium.html"));
}
writeLicenses(app, appBundle, helperApp);

// Lock down Electron runtime fuses and enforce @electron/packager's embedded ASAR integrity digest before signing.
await flipFuses(appBundle, {
  version: FuseVersion.V1,
  resetAdHocDarwinSignature: false,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
});

// Sign inside-out without overriding --identifier so Gooko.app (identity.appId) and Gooko Server.app
// (identity.serverAppId) each keep their own Info.plist CFBundleIdentifier and persistent Designated Requirement.
const sign = resolveSignIdentity();
signAppBundle({ appBundle, helperApp, serverCode, entitlementsPath, sign });
if (sign.isDeveloperId && process.env.GOOKO_NOTARIZE === "1") {
  const notaryAuth = resolveNotaryAuthArgs();
  if (!notaryAuth) throw new Error("GOOKO_NOTARIZE=1 requested, but no Apple notarization credentials are configured");
  notarizeAndStapleApp(appBundle, notaryAuth);
}
console.log(`built ${appBundle}`);
