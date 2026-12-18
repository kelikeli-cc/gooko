// Builds apps/desktop/out/Gooko.dmg from the signed Gooko.app bundle (packaging Gooko.app first if missing or --build is passed).
// With GOOKO_NOTARIZE=1 and a Developer ID: the app is notarized and stapled first (unless it is already), so the copy
// in the DMG carries its own ticket, then the DMG is notarized and stapled.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isStapled, notarizeAndStapleApp, notarizeAndStapleDmg, resolveNotaryAuthArgs, resolveSignIdentity, signDmg } from "./codesign.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "out");
const appBundle = join(outDir, `Gooko-darwin-${process.arch}`, "Gooko.app");
const stageDir = join(outDir, ".dmg-stage");
const dmgPath = join(outDir, "Gooko.dmg");

if (!existsSync(appBundle) || process.argv.includes("--build")) {
  execFileSync(process.execPath, [join(root, "scripts", "package.mjs")], { cwd: root, stdio: "inherit" });
}

const sign = resolveSignIdentity();
let notaryAuth = null;
if (sign.isDeveloperId && process.env.GOOKO_NOTARIZE === "1") {
  notaryAuth = resolveNotaryAuthArgs();
  if (!notaryAuth) throw new Error("GOOKO_NOTARIZE=1 requested, but no Apple notarization credentials are configured");
  if (!isStapled(appBundle)) notarizeAndStapleApp(appBundle, notaryAuth);
}

rmSync(stageDir, { recursive: true, force: true });
rmSync(dmgPath, { force: true });
mkdirSync(stageDir, { recursive: true });
try {
  execFileSync("ditto", [appBundle, join(stageDir, "Gooko.app")], { stdio: "inherit" });
  symlinkSync("/Applications", join(stageDir, "Applications"));
  // ULFO (LZFSE): about 10 s where ULMO (LZMA) took 80, for a DMG some 30% larger; it only serves first installs.
  const dmgFormat = process.env.GOOKO_DMG_FORMAT || "ULFO";
  execFileSync("hdiutil", ["create", "-volname", "Gooko", "-srcfolder", stageDir, "-ov", "-format", dmgFormat, dmgPath], { stdio: "inherit" });
} finally {
  rmSync(stageDir, { recursive: true, force: true });
}

signDmg(dmgPath, sign);
if (notaryAuth) notarizeAndStapleDmg(dmgPath, notaryAuth);

const mb = (statSync(dmgPath).size / (1024 * 1024)).toFixed(1);
console.log(`built ${dmgPath} (${mb} MB)`);
