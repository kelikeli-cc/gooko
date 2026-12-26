// Setting cua-driver up on the Mac Gooko runs on, for the person who clicked for it (Settings → Browser & computer
// use): the pinned release is downloaded, checked and put into /Applications without Terminal, and the two macOS
// permissions are asked for one after the other. Only the person can allow those.
import { type ExecFileOptions, execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { fileSha256 } from "./sha256.ts";
import { CUA_DRIVER_RELEASE, type CuaInstallFailure, type CuaInstallState, olderThanTested } from "./shared/cua-driver.ts";

const execFileAsync = promisify(execFile);

export interface DriverPermissions {
  readonly accessibility: boolean;
  readonly screenRecording: boolean;
}

class InstallError extends Error {
  readonly reason: CuaInstallFailure;
  constructor(reason: CuaInstallFailure, message: string) {
    super(message);
    this.reason = reason;
  }
}

type Run = (file: string, args: readonly string[], options?: ExecFileOptions) => Promise<unknown>;

export interface InstallOptions {
  /** The proxy for what the server sends itself; none: as this process connects. */
  readonly proxy?: string | undefined;
  readonly onState?: (state: CuaInstallState) => void;
  readonly signal?: AbortSignal;
  /** Tests: another release, folder and commands. */
  readonly release?: typeof CUA_DRIVER_RELEASE;
  readonly applications?: string;
  readonly run?: Run;
}

/** Signed by the driver's maker, under the identifier the permissions are kept for. */
export const driverRequirement = ({ bundleId, teamId }: Pick<typeof CUA_DRIVER_RELEASE, "bundleId" | "teamId">) =>
  `identifier "${bundleId}" and anchor apple generic and certificate leaf[subject.OU] = "${teamId}"`;

/**
 * Puts the pinned CuaDriver.app into /Applications. Nothing of the archive runs before its size, SHA-256 and signature
 * are right, and the app appears there whole or not at all. One that is there already is left alone.
 */
export async function installCuaDriver(options: InstallOptions = {}): Promise<void> {
  const { proxy, onState, signal, release = CUA_DRIVER_RELEASE, applications = "/Applications" } = options;
  const run: Run = options.run ?? ((file, args, extra) => execFileAsync(file, [...args], { ...extra, ...(signal ? { signal } : {}) }));
  const target = join(applications, "CuaDriver.app");
  // Only asked for when no driver was found: what is there has none in it, and is not Gooko's to throw away.
  if (existsSync(target)) throw new InstallError("other", `${target} is there without a driver in it`);
  const work = mkdtempSync(join(tmpdir(), "gooko-cua-install-"));
  const beside = join(applications, `.CuaDriver-${randomBytes(4).toString("hex")}.app`);
  const archive = join(work, "driver.tar.gz");
  const percent = () => {
    try {
      return Math.min(99, Math.floor((statSync(archive).size / release.size) * 100));
    } catch {
      return 0;
    }
  };
  onState?.({ phase: "downloading", percent: 0 });
  const progress = setInterval(() => onState?.({ phase: "downloading", percent: percent() }), 500);
  try {
    // The proxy goes in curl's environment, not its arguments: a password in it would show in `ps`. `-q`: a ~/.curlrc
    // may name another one.
    const env = proxy ? { ...process.env, https_proxy: proxy, HTTPS_PROXY: proxy, ALL_PROXY: "", all_proxy: "", NO_PROXY: "", no_proxy: "" } : process.env;
    const limits = ["--connect-timeout", "20", "--speed-limit", "1024", "--speed-time", "60", "--max-filesize", String(release.size)];
    await run("/usr/bin/curl", ["-q", "-fsSL", "--proto", "=https", "--proto-redir", "=https", "--retry", "2", ...limits, "-o", archive, release.url], {
      env,
    }).catch((error: unknown) => {
      // 23: curl could not write the file (a full disk).
      throw new InstallError((error as { code?: unknown }).code === 23 ? "other" : "download", `curl: ${String(error).slice(0, 300)}`);
    });
    clearInterval(progress);
    onState?.({ phase: "installing" });
    if (statSync(archive).size !== release.size || (await fileSha256(archive)) !== release.sha256) throw new InstallError("other", "not the pinned archive");
    await run("/usr/bin/tar", ["-xzf", archive, "-C", work]);
    const app = join(work, release.appPath);
    await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", "-R", `=${driverRequirement(release)}`, app]);
    // Copied beside its place first: the rename is then on one volume, and nobody sees half an app.
    await run("/usr/bin/ditto", [app, beside]).catch((error: unknown) => {
      const denied = /permission denied|not permitted/i.test(String((error as { stderr?: unknown }).stderr ?? error));
      throw new InstallError(denied ? "permission" : "other", `ditto: ${String(error).slice(0, 300)}`);
    });
    signal?.throwIfAborted();
    if (!existsSync(target)) renameSync(beside, target);
  } finally {
    clearInterval(progress);
    rmSync(work, { recursive: true, force: true });
    rmSync(beside, { recursive: true, force: true });
  }
}

/** The app `bin` is in when it can be asked the way below; an older driver may take that for something else. */
async function askableApp(bin: string): Promise<string | undefined> {
  try {
    const app = /^(.+\.app)\/Contents\/MacOS\//.exec(realpathSync(bin))?.[1];
    if (!app) return undefined;
    const { stdout } = await execFileAsync("/usr/bin/plutil", ["-extract", "CFBundleShortVersionString", "raw", join(app, "Contents", "Info.plist")]);
    return olderThanTested(stdout.trim()) ? undefined : app;
  } catch {
    return undefined;
  }
}

/** Whether Gooko can have macOS ask for this driver's permissions. */
export const canAskDriverApp = async (bin: string): Promise<boolean> => (await askableApp(bin)) !== undefined;

/** From macOS 27.3 on, Accessibility is System & App Protection Override: macOS asks nothing, the person adds the app. */
export const hasProtectionOverride = (version: string): boolean => {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return major > 27 || (major === 27 && minor >= 3);
};

let addedByHand: Promise<boolean> | undefined;
export const driverAddedByHand = (): Promise<boolean> =>
  (addedByHand ??= execFileAsync("/usr/bin/sw_vers", ["-productVersion"]).then(
    ({ stdout }) => hasProtectionOverride(stdout.trim()),
    () => false,
  ));

/**
 * The permissions as macOS has them now, asked by a new process of the app: a daemon started without them keeps saying
 * no, since macOS answers a process what it found at its start. With `prompt` macOS shows its dialog for the next one
 * missing (one at a time: it drops the second of two). The driver's own `permissions grant` asks the daemon, so beside
 * a running one it would wait for ever and never come to the second permission.
 */
export async function askDriverApp(bin: string, prompt = false): Promise<DriverPermissions | undefined> {
  const app = await askableApp(bin);
  if (!app) return undefined;
  // The driver writes its answer only to a file of this name in the person's own temporary folder.
  const result = join(tmpdir(), `cua-driver-permissions-gooko-${randomBytes(6).toString("hex")}.json`);
  try {
    writeFileSync(result, "", { mode: 0o600, flag: "wx" });
    const env = ["--env", "CUA_DRIVER_RS_TELEMETRY_ENABLED=0", "--env", `TMPDIR=${tmpdir()}`];
    const args = ["-n", "-W", "-g", ...env, app, "--args", "__permissions-host-request", "--result-file", result];
    await execFileAsync("/usr/bin/open", prompt ? args : [...args, "--status-only"], { timeout: 20_000 });
    const answer = (JSON.parse(readFileSync(result, "utf8")) as { structuredContent?: Record<string, unknown> }).structuredContent;
    if (typeof answer?.accessibility !== "boolean" || typeof answer.screen_recording !== "boolean") return undefined;
    return { accessibility: answer.accessibility, screenRecording: answer.screen_recording };
  } catch {
    return undefined;
  } finally {
    rmSync(result, { force: true });
  }
}

export interface CuaSetupDeps {
  readonly install: (options: InstallOptions) => Promise<void>;
  readonly ask: (bin: string, prompt?: boolean) => Promise<DriverPermissions | undefined>;
  readonly canAsk?: (bin: string) => Promise<boolean>;
  readonly addedByHand?: () => Promise<boolean>;
  readonly proxy: () => string | undefined;
  /** How long the person has for the permissions, and how often macOS is asked meanwhile. */
  readonly grantMs?: number;
  readonly everyMs?: number;
}

/** One install and one round of permissions at a time, whoever asks and however often. */
export class CuaSetup {
  readonly #deps: CuaSetupDeps;
  #state: CuaInstallState | undefined;
  #installing: Promise<boolean> | undefined;
  #granting: Promise<DriverPermissions | undefined> | undefined;
  /** What macOS said last while it is being asked: a look at the page starts no app beside that one. */
  #seen: DriverPermissions | undefined;
  #looking: Promise<DriverPermissions | undefined> | undefined;
  readonly #stop = new AbortController();

  constructor(deps: CuaSetupDeps) {
    this.#deps = deps;
  }

  /** The install running now or the last one's failure. */
  get state(): CuaInstallState | undefined {
    return this.#state;
  }

  get granting(): boolean {
    return this.#granting !== undefined;
  }

  /** True once the driver is in place. */
  install(): Promise<boolean> {
    this.#installing ??= this.#deps
      .install({ proxy: this.#deps.proxy(), signal: this.#stop.signal, onState: (state) => (this.#state = state) })
      .then(
        () => {
          this.#state = undefined;
          return true;
        },
        (error: unknown) => {
          this.#state = { phase: "failed", reason: error instanceof InstallError ? error.reason : "other" };
          console.error(`${new Date().toISOString()} cua-driver install: ${error instanceof Error ? error.message : String(error)}`);
          return false;
        },
      )
      .finally(() => {
        this.#installing = undefined;
      });
    return this.#installing;
  }

  /** The permissions now; asks for nothing. */
  permissions(bin: string): Promise<DriverPermissions | undefined> {
    if (this.granting) return Promise.resolve(this.#seen);
    this.#looking ??= this.#deps.ask(bin).finally(() => {
      this.#looking = undefined;
    });
    return this.#looking;
  }

  /** Whether `grant` can do anything for this driver. */
  canAsk(bin: string): Promise<boolean> {
    return this.#deps.canAsk?.(bin) ?? Promise.resolve(true);
  }

  /** Whether the person adds the driver to Accessibility themselves, for all apps or for some. */
  addedByHand(): Promise<boolean> {
    return this.#deps.addedByHand?.() ?? Promise.resolve(false);
  }

  /** Has macOS ask for the first one missing, then for the second as soon as the first is allowed. */
  grant(bin: string): Promise<DriverPermissions | undefined> {
    if (this.#granting !== undefined) return this.#granting;
    this.#seen = undefined;
    this.#granting = this.#grant(bin).finally(() => {
      this.#granting = undefined;
    });
    return this.#granting;
  }

  async #grant(bin: string): Promise<DriverPermissions | undefined> {
    const { ask, grantMs = 5 * 60_000, everyMs = 2_000 } = this.#deps;
    const until = Date.now() + grantMs;
    let now = await ask(bin, true);
    this.#seen = now;
    let askedForScreen = now?.accessibility === true;
    while (!(now?.accessibility && now.screenRecording) && Date.now() < until && !this.#stop.signal.aborted) {
      await sleep(everyMs);
      if (this.#stop.signal.aborted) break;
      now = (await ask(bin)) ?? now;
      if (now?.accessibility && !now.screenRecording && !askedForScreen) {
        askedForScreen = true;
        now = (await ask(bin, true)) ?? now;
      }
      this.#seen = now;
    }
    return now;
  }

  stop(): void {
    this.#stop.abort();
  }
}
