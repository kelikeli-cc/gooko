// macOS code signing (Developer ID Application with Hardened Runtime, local cert, or ad-hoc) and Apple notarization helpers.
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const LOCAL_CERT_NAME = process.env.GOOKO_LOCAL_CERT_NAME || "Gooko Local Signing";
const DEFAULT_NOTARY_PROFILE = process.env.GOOKO_NOTARY_PROFILE || "gooko-notary";

function isMachO(filePath) {
  let fd;
  try {
    const head = Buffer.alloc(4);
    fd = openSync(filePath, "r");
    if (readSync(fd, head, 0, 4, 0) < 4) return false;
    const magic = head.readUInt32BE(0);
    return magic === 0xcffaedfe || magic === 0xfeedfacf || magic === 0xcafebabe || magic === 0xfeedface || magic === 0xcefaedfe;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function parseIdentityLine(line) {
  const hash = line.match(/\b([0-9A-F]{40})\b/)?.[1];
  const name = line.match(/"([^"]+)"/)?.[1];
  if (!hash || !name) return null;
  return { hash, name };
}

/**
 * Resolves the macOS signing identity in priority order:
 *   1. Explicit `GOOKO_SIGN_IDENTITY` env var
 *   2. Valid `Developer ID Application:` certificate in the login Keychain
 *   3. Local self-signed `"Gooko Local Signing"` certificate (dev fallback)
 *   4. Ad-hoc `"-"`
 */
export function resolveSignIdentity() {
  const explicit = process.env.GOOKO_SIGN_IDENTITY?.trim();
  if (explicit) {
    let isDeveloperId = explicit.includes("Developer ID Application");
    if (!isDeveloperId && /^[0-9A-F]{40}$/i.test(explicit)) {
      try {
        const out = execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
        const line = out.split(/\r?\n/).find((l) => l.toUpperCase().includes(explicit.toUpperCase()));
        if (line?.includes("Developer ID Application:")) isDeveloperId = true;
      } catch {}
    }
    return { identity: explicit, label: explicit, isDeveloperId };
  }

  try {
    const valid = execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const devLine = valid.split(/\r?\n/).find((line) => line.includes('"Developer ID Application:'));
    const dev = devLine ? parseIdentityLine(devLine) : null;
    if (dev) {
      return { identity: dev.hash, label: `${dev.name} (${dev.hash.slice(0, 8)})`, isDeveloperId: true };
    }
  } catch {
    // Keychain unavailable; try local self-signed or fall back to ad-hoc.
  }

  try {
    const all = execFileSync("security", ["find-identity", "-p", "codesigning"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const localLine = all.split(/\r?\n/).find((line) => line.includes(`"${LOCAL_CERT_NAME}"`));
    const local = localLine ? parseIdentityLine(localLine) : null;
    if (local) {
      return { identity: local.hash, label: `${LOCAL_CERT_NAME} (${local.hash.slice(0, 8)})`, isDeveloperId: false };
    }
  } catch {}

  return { identity: "-", label: "ad-hoc (-)", isDeveloperId: false };
}

/** Collects nested Mach-O binaries, frameworks, and helper apps inside `Contents/Frameworks` in inside-out signing order. */
function collectFrameworkSignTargets(appBundle) {
  const frameworksDir = join(appBundle, "Contents", "Frameworks");
  if (!existsSync(frameworksDir)) return { binaries: [], frameworks: [], helperApps: [] };

  const binaries = [];
  const frameworks = [];
  const helperApps = [];

  for (const entry of readdirSync(frameworksDir, { withFileTypes: true })) {
    const full = join(frameworksDir, entry.name);
    if (entry.isDirectory() && entry.name.endsWith(".framework")) {
      const frameworkName = entry.name.replace(/\.framework$/, "");
      // Walk Versions/<ver> for nested Helpers, Libraries, and standalone executables (excluding the framework's main binary).
      const walk = (dir) => {
        for (const child of readdirSync(dir, { withFileTypes: true })) {
          if (child.isSymbolicLink()) continue;
          const p = join(dir, child.name);
          if (child.isDirectory()) {
            walk(p);
          } else if (child.isFile()) {
            if (child.name === frameworkName && basename(dir) === "A") continue;
            if (child.name.endsWith(".dylib") || child.name.endsWith(".so") || child.name.endsWith(".node") || isMachO(p)) {
              binaries.push(p);
            }
          }
        }
      };
      walk(full);
      frameworks.push(full);
    } else if (entry.isDirectory() && entry.name.endsWith(".app")) {
      helperApps.push(full);
    } else if (entry.isFile() && isMachO(full)) {
      binaries.push(full);
    }
  }

  return { binaries, frameworks, helperApps };
}

/** Signs `Gooko.app`, its embedded `Gooko Server.app`, bundled server Mach-Os, and Electron frameworks inside-out. */
export function signAppBundle({ appBundle, helperApp, serverCode, entitlementsPath, sign }) {
  const baseArgs = ["--force", "--sign", sign.identity];
  if (sign.isDeveloperId) {
    baseArgs.push("--options", "runtime", "--timestamp");
    if (entitlementsPath && existsSync(entitlementsPath)) {
      baseArgs.push("--entitlements", entitlementsPath);
    }
  }

  const signOne = (target) => {
    execFileSync("codesign", [...baseArgs, target], { stdio: "inherit" });
  };

  console.log(`signing with ${sign.label}${sign.isDeveloperId ? " (Hardened Runtime + timestamp)" : ""}`);
  // 1. Embedded server Mach-O binaries (node, rg, fd, native addons) and Gooko Server.app.
  for (const file of serverCode) signOne(file);
  signOne(helperApp);

  // 2. Electron frameworks and helper apps inside-out (required by Apple notarization).
  const { binaries, frameworks, helperApps } = collectFrameworkSignTargets(appBundle);
  for (const bin of binaries) signOne(bin);
  for (const fw of frameworks) signOne(fw);
  for (const helper of helperApps) signOne(helper);

  // 3. Outer Gooko.app bundle.
  signOne(appBundle);
  execFileSync("codesign", ["--verify", "--deep", "--strict", "--verbose=2", appBundle], { stdio: "inherit" });
}

/** Returns true when `appBundle` is signed with an Apple `Developer ID Application` certificate. */
export function isDeveloperIdSigned(appBundle) {
  const res = spawnSync("codesign", ["-dv", "--verbose=2", appBundle], { encoding: "utf8" });
  const text = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  return res.status === 0 && text.includes("Authority=Developer ID Application:");
}

/** Resolves `xcrun notarytool` authentication arguments (env API key > Keychain profile), or null if unavailable/skipped. */
export function resolveNotaryAuthArgs() {
  if (process.env.GOOKO_SKIP_NOTARIZE === "1") return null;

  const key = process.env.APPLE_API_KEY?.trim();
  const keyId = process.env.APPLE_API_KEY_ID?.trim();
  const issuer = process.env.APPLE_API_ISSUER?.trim();
  if (key && keyId && issuer) {
    return ["--key", key, "--key-id", keyId, "--issuer", issuer];
  }

  try {
    execFileSync("xcrun", ["notarytool", "history", "--keychain-profile", DEFAULT_NOTARY_PROFILE, "--output-format", "json"], {
      stdio: ["ignore", "ignore", "ignore"],
      timeout: 15_000,
    });
    return ["--keychain-profile", DEFAULT_NOTARY_PROFILE];
  } catch {
    return null;
  }
}

/**
 * Runs a notarytool command that answers in JSON. A dropped connection (an upload cut off on the way to Apple, a
 * timeout while waiting) is tried again rather than failing the release; a verdict from Apple is returned as it is.
 */
function notarytool(args, authArgs, step) {
  const tries = 4;
  for (let attempt = 1; ; attempt += 1) {
    try {
      const raw = execFileSync("xcrun", ["notarytool", ...args, ...authArgs, "--output-format", "json"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "inherit"],
      });
      return JSON.parse(raw);
    } catch (error) {
      try {
        const answer = JSON.parse(error.stdout ?? "");
        if (answer.status) return answer;
      } catch {}
      if (attempt >= tries) throw error;
      console.log(`    ${step} failed (${attempt}/${tries}), trying again in ${attempt * 15} s`);
      execFileSync("sleep", [String(attempt * 15)]);
    }
  }
}

function submitToNotary(artifactPath, authArgs) {
  const { id } = notarytool(["submit", artifactPath], authArgs, "upload");
  if (!id) throw new Error(`notarytool gave no submission id for ${basename(artifactPath)}`);
  // Waiting is a step of its own: a connection lost while Apple checks does not upload the artifact again.
  const parsed = notarytool(["wait", id], authArgs, "waiting for Apple");
  if (parsed.status !== "Accepted") {
    let details = "";
    try {
      details = execFileSync("xcrun", ["notarytool", "log", id, ...authArgs], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch {}
    throw new Error(`Apple notarization failed (status=${parsed.status}, id=${id})\n${details}`);
  }
  console.log(`    notarized ${basename(artifactPath)} (id=${id})`);
}

/** Whether a notarization ticket is stapled to `path` (an app or a DMG). */
export function isStapled(path) {
  return spawnSync("xcrun", ["stapler", "validate", path], { stdio: "ignore" }).status === 0;
}

/** Submits `Gooko.app` (as a temporary ditto zip) to Apple Notarization, then staples and verifies Gatekeeper acceptance. */
export function notarizeAndStapleApp(appBundle, authArgs) {
  const tempZip = join(tmpdir(), `gooko-notarize-${process.pid}.zip`);
  rmSync(tempZip, { force: true });
  try {
    console.log(`==> Notarizing ${basename(appBundle)} with Apple`);
    execFileSync("ditto", ["-c", "-k", "--keepParent", appBundle, tempZip], { stdio: "inherit" });
    submitToNotary(tempZip, authArgs);
    execFileSync("xcrun", ["stapler", "staple", appBundle], { stdio: "inherit" });
    execFileSync("xcrun", ["stapler", "validate", appBundle], { stdio: "inherit" });
    execFileSync("spctl", ["--assess", "--type", "execute", "--verbose=2", appBundle], { stdio: "inherit" });
  } finally {
    rmSync(tempZip, { force: true });
  }
}

/** Signs a `.dmg` with `Developer ID Application` + timestamp, notarizes it, and staples the ticket. */
export function signDmg(dmgPath, sign) {
  if (!sign.isDeveloperId) return;
  execFileSync("codesign", ["--force", "--sign", sign.identity, "--timestamp", dmgPath], { stdio: "inherit" });
  execFileSync("codesign", ["--verify", "--verbose=2", dmgPath], { stdio: "inherit" });
}

export function notarizeAndStapleDmg(dmgPath, authArgs) {
  console.log(`==> Notarizing ${basename(dmgPath)} with Apple`);
  submitToNotary(dmgPath, authArgs);
  execFileSync("xcrun", ["stapler", "staple", dmgPath], { stdio: "inherit" });
  execFileSync("xcrun", ["stapler", "validate", dmgPath], { stdio: "inherit" });
}
