// Read-only local Gooko server inspection, 0600 local-credential lookup, and local ComputerName lookup (Electron main process only).
// Server inspection never spawns child processes or restarts launchd; never exposes the local secret to the renderer.
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import identity from "./identity.json" with { type: "json" };

/** What `local.json` gives the app on the server's own Mac. Never send `secret` to the renderer. */
export interface LocalCredential {
  port: number;
  fp: string;
  secret: string;
}

/** The local server as the Onboarding UI may see it. */
export interface LocalInspection {
  running: boolean;
  launchdInstalled: boolean;
  hasCredential: boolean;
  port: number;
  waitingMount: string | undefined;
  recentLog: string | undefined;
}

export function serverDir(): string {
  const root = process.env.GOOKO_HOME || path.join(os.homedir(), ".gooko");
  return path.join(root, "server");
}

export function plistFor(label: string): string {
  return path.join(os.homedir(), "Library", "LaunchAgents", `${label}.plist`);
}

export function plistPath(): string {
  return plistFor(identity.launchdLabel);
}

/** Reads `~/.gooko/server/local.json` for main-process use only. Never send `secret` to the renderer. */
export function readLocalCredential(): LocalCredential | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(serverDir(), "local.json"), "utf8"));
    if (
      raw?.v === 1 &&
      Number.isInteger(raw.port) &&
      raw.port > 0 &&
      raw.port <= 65535 &&
      typeof raw.fp === "string" &&
      typeof raw.secret === "string" &&
      raw.secret.length >= 16
    ) {
      return { port: raw.port, fp: raw.fp, secret: raw.secret };
    }
  } catch {
    // missing or unreadable
  }
  return undefined;
}

/**
 * The local secret for a `hello`, when this Mac runs the server a pairing is pinned to (`fp`): the credential names
 * that certificate. Read each time, since a restarted server has a new secret. Main process only.
 */
export function localSecretFor(fp: string): string | undefined {
  const cred = readLocalCredential();
  return cred && cred.fp === fp ? cred.secret : undefined;
}

/** Whether the server with this certificate is this person's on this Mac, also while it is not running (`local.json` goes with it). */
function livesHere(fp: string): boolean {
  try {
    return new X509Certificate(fs.readFileSync(path.join(serverDir(), "tls", "cert.pem"))).fingerprint256 === fp;
  } catch {
    return false;
  }
}

/**
 * Whether the server paired with is this computer's own: its certificate is here, and it did not say otherwise (it alone
 * knows of a connection forwarded to it). That it says so is not enough, as this opens the Mac's files and apps to what
 * it sends. The one answer there is: the window gets it with every status (`gooko:status`) and works out none itself.
 */
export function createServerPlace() {
  let fp: string | undefined;
  let last: boolean | undefined;
  return {
    /** Paired with the server of this certificate, or (undefined) with none any more. */
    paired(next: string | undefined): void {
      fp = next;
      last = undefined;
    },
    said(isLocal: boolean | undefined): void {
      last = isLocal ?? last;
    },
    isHere: (): boolean => fp !== undefined && last !== false && livesHere(fp),
  };
}

/** Verifies the local server is listening via a raw TLS handshake only (no WebSocket upgrade, no server authTimer). */
export function probeLocalTls(port: number, expectedFp: string, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    const socket = tls.connect({ host: "127.0.0.1", port, rejectUnauthorized: false, minVersion: "TLSv1.3" }, () => {
      const cert = socket.getPeerCertificate();
      finish(Boolean(cert?.fingerprint256) && cert.fingerprint256 === expectedFp);
    });
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.on("error", () => finish(false));
    socket.on("close", () => finish(false));
  });
}

/** Reads only the tail of gooko.log (up to `maxBytes`) so a large log file never blocks startup. */
export function readRecentLog(maxLines = 15, maxBytes = 8192): string {
  let fd: number | undefined;
  try {
    const file = path.join(serverDir(), "logs", "gooko.log");
    fd = fs.openSync(file, "r");
    const { size } = fs.fstatSync(fd);
    if (size === 0) return "";
    const len = Math.min(size, maxBytes);
    const buf = Buffer.allocUnsafe(len);
    const n = fs.readSync(fd, buf, 0, len, size - len);
    const text = buf.subarray(0, n).toString("utf8");
    const lines = text.trimEnd().split(/\r?\n/);
    // Drop a potentially split first line if we started reading mid-file.
    if (size > len && lines.length > 1) lines.shift();
    return lines.slice(-maxLines).join("\n");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

/** Safe, read-only local status for the Onboarding UI. */
export async function inspectLocal(): Promise<LocalInspection> {
  const launchdInstalled = fs.existsSync(plistPath());
  const cred = readLocalCredential();
  const port = cred?.port ?? (Number(process.env.GOOKO_PORT) || 4801);
  const running = cred ? await probeLocalTls(cred.port, cred.fp) : false;
  let waitingMount: string | undefined;
  let recentLog = "";
  if (!running && launchdInstalled) {
    recentLog = readRecentLog(15);
    // Only report waiting for a disk mount when the very last non-empty log line says `waiting for <mount>`.
    const lastLine = recentLog
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1);
    const match = lastLine ? /^waiting for ([^\r\n]+)$/.exec(lastLine) : null;
    const mount = match?.[1];
    if (mount !== undefined) waitingMount = mount.trim();
  }
  return {
    running,
    launchdInstalled,
    hasCredential: Boolean(cred),
    port,
    waitingMount,
    recentLog: recentLog || undefined,
  };
}

/**
 * Prefers macOS ComputerName (e.g. "Alice's MacBook Pro") over raw DHCP/mDNS hostnames when pairing. GOOKO_DEVICE_NAME
 * names a second window profile on the same Mac (the screenshot tool's) so the devices list can tell them apart.
 */
export function localDeviceName(): string {
  const named = process.env.GOOKO_DEVICE_NAME?.trim();
  if (named) return named;
  if (process.platform === "darwin") {
    try {
      const name = execFileSync("scutil", ["--get", "ComputerName"], { encoding: "utf8", timeout: 1000 }).trim();
      if (name) return name;
    } catch {
      // Fall back to cleaned hostname.
    }
  }
  return os.hostname().replace(/\.(?:local|lan|home\.arpa|home|localdomain|internal)$/i, "");
}
