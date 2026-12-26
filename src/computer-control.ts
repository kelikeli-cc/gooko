// Managed CuaDriver controller for the host Mac (Scheme B, after Cindy's computer-use guardrails; no Cindy code, see NOTICE):
// - Persistent host-owned stdio MCP client talking to `cua-driver mcp` (Pi's MCP client, src/mcp-stdio.ts).
// - Progressive disclosure (`computer_list_tools` / `computer_call`), exclusive per-conversation lease,
//   `HOTKEY_BLOCKED`, `USER_INPUT_ACTIVE` human-yield, `SnapshotTracker` (stale token + secure-field refusal),
//   combined `observe: { include_screenshot? }`, and macOS TCC / AXError -25211 recovery diagnostics.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { DriverResult } from "./browser-control.ts";
import {
  extractBatchObservation,
  extractHotkeyKeys,
  inspectRunScript,
  inspectRunSteps,
  keepScriptLog,
  type NormalizedStep,
  parseHealthReport,
  parseUpdateCheck,
  scriptWaitMs,
} from "./computer-batch.ts";
import { classifyDriverError, readDriverOutcome } from "./computer-errors.ts";
import { isBlockedHotkey } from "./computer-hotkeys.ts";
import { CuaSessions, SESSION_TOOLS } from "./computer-sessions.ts";
import { type ReadScope, SnapshotTracker, withElements } from "./computer-snapshots.ts";
import { type CuaDaemonKeeper, driverPermissions } from "./cua-daemon.ts";
import type { CuaSetup, DriverPermissions } from "./cua-setup.ts";
import { HostActivity } from "./host-activity.ts";
import type { LeaseInfo, LeaseManager } from "./lease.ts";
import { type McpCallResponse, type McpToolSchema, StdioMcpClient } from "./mcp-stdio.ts";
import { type CuaInstallState, olderThanTested, TESTED_CUA_DRIVER, whereToSetUpCuaDriver } from "./shared/cua-driver.ts";

const MACOS_CUA_CANDIDATES = ["/Applications/CuaDriver.app/Contents/MacOS/cua-driver", "/opt/homebrew/bin/cua-driver", "/usr/local/bin/cua-driver"];
/** Where the driver's Linux installer puts it (cua.ai/docs/cua-driver), before PATH. */
const linuxCuaCandidates = (env: NodeJS.ProcessEnv) => [join(env.HOME || homedir(), ".local", "bin", "cua-driver"), "/usr/local/bin/cua-driver"];

const HUMAN_YIELD_MS = 3_000;
/** How long an action waits for someone at the keyboard or mouse to stop, then for the computer to be free. */
const HUMAN_WAIT_MS = 20_000;
const QUEUE_WAIT_MS = 90_000;

/** What the computer needs to know about the people sharing this Mac (src/gooko.ts). */
export interface ComputerPeople {
  /** How the conversation holding the computer is named to a conversation waiting for it. */
  holderLabel(holder: string, waiting: string): string;
  /** Before an action whose result may show the screen: hide other people's managed Chrome. */
  beforeCapture(conversationId: string): Promise<void>;
  /** Process ids of other people's managed Chrome: never acted on for this conversation. */
  foreignPids(conversationId: string): Promise<ReadonlySet<number>>;
  /** Whether the conversation's turn is still running (it still wants the computer after waiting). */
  running(conversationId: string): boolean;
  /** The name on the conversation's cursor: whose it is and which conversation. */
  sessionLabel(conversationId: string): string;
}

const NO_PEOPLE: ComputerPeople = {
  holderLabel: (holder) => `conversation ${holder}`,
  beforeCapture: async () => undefined,
  foreignPids: async () => new Set(),
  running: () => true,
  sessionLabel: (id) => id,
};
/** The driver's browser tools: a person's browser is theirs alone, reached through the browser tool (src/browser-control.ts). */
const BROWSER_ONLY = (tool: string) => tool.startsWith("browser_") || tool === "get_browser_state" || tool === "page";
/** Deprecated upstream and to be removed: `get_window_state` reads the same tree. */
const RETIRED_TOOLS = new Set(["get_accessibility_tree"]);
const MAX_TEXT_CHARS = 24_000;

export const MUTATING_COMPUTER_TOOLS = new Set([
  "click",
  "double_click",
  "right_click",
  "drag",
  "type_text",
  "set_value",
  "press_key",
  "hotkey",
  "scroll",
  "zoom",
]);

/** Actions that disturb foreground focus / cursor when a human is actively using the Mac. */
const FOREGROUND_INPUT_TOOLS = new Set(["click", "double_click", "right_click", "drag", "type_text", "press_key", "hotkey", "scroll", "zoom"]);

/** Parses fallback plain-text `check_permissions` output per line so one denied permission does not poison the other. */
export function parsePermissionText(text: string): { accessibility?: boolean; screenRecording?: boolean } {
  let accessibility: boolean | undefined;
  let screenRecording: boolean | undefined;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().toLowerCase();
    if (!line) continue;
    const isDenied = /\b(false|not granted|denied|missing|disabled)\b/.test(line);
    const isGranted = /\b(true|granted|authorized|enabled|ok)\b/.test(line);
    if (line.includes("accessibility")) {
      if (isDenied) accessibility = false;
      else if (isGranted) accessibility = true;
    }
    if (line.includes("screen")) {
      if (isDenied) screenRecording = false;
      else if (isGranted) screenRecording = true;
    }
  }
  return { accessibility, screenRecording };
}

let cuaBinCache: { pathEnv: string; override: string | undefined; bin: string | undefined; at: number } | undefined;

export function findCuaDriverBinary(env: NodeJS.ProcessEnv = process.env, options: { fresh?: boolean } = {}): string | undefined {
  const isDefaultEnv = env === process.env;
  const override = env.GOOKO_CUA_DRIVER_BIN?.trim();
  const pathEnv = env.PATH ?? "";
  if (
    isDefaultEnv &&
    !options.fresh &&
    cuaBinCache &&
    Date.now() - cuaBinCache.at < 10_000 &&
    cuaBinCache.override === override &&
    cuaBinCache.pathEnv === pathEnv &&
    (!cuaBinCache.bin || existsSync(cuaBinCache.bin))
  ) {
    return cuaBinCache.bin;
  }
  let found: string | undefined;
  if (override) {
    // The one it names, or none: not another one that happens to be there.
    if (existsSync(override)) found = override;
  } else {
    for (const candidate of process.platform === "darwin" ? MACOS_CUA_CANDIDATES : linuxCuaCandidates(env)) {
      if (existsSync(candidate)) {
        found = candidate;
        break;
      }
    }
    if (!found) {
      for (const dir of pathEnv.split(":")) {
        if (!dir) continue;
        const candidate = join(dir, "cua-driver");
        if (existsSync(candidate)) {
          found = candidate;
          break;
        }
      }
    }
  }
  if (isDefaultEnv) cuaBinCache = { pathEnv, override, bin: found, at: Date.now() };
  return found;
}

export interface ComputerStatus {
  readonly installed: boolean;
  readonly binaryPath?: string;
  readonly connected: boolean;
  readonly version?: string;
  readonly latestVersion?: string;
  readonly updateAvailable?: boolean;
  readonly healthOverall?: "ok" | "degraded" | "failed";
  readonly healthHints?: readonly string[];
  readonly accessibility?: boolean;
  readonly screenRecording?: boolean;
  readonly permissionsDetail?: string;
  readonly setup?: { readonly granting: boolean; readonly install?: CuaInstallState; readonly addByHand?: boolean; readonly manual?: boolean };
  readonly toolCount: number;
  readonly lease?: LeaseInfo;
  readonly error?: string;
}

export interface ComputerCallResult {
  readonly ok: boolean;
  readonly code?: string;
  readonly reason?: string;
  readonly next_step?: string;
  /** The driver's own code for a failure (`stale_element_token`, `tool_invocation_failed`, …). */
  readonly driver_code?: string;
  readonly error?: string;
  /** What else may be behind this, for the agent. */
  readonly note?: string;
  readonly data?: unknown;
  readonly observation?: {
    readonly ok: boolean;
    readonly data?: unknown;
    readonly screenshotPath?: string;
    readonly error?: string;
  };
  readonly imagePath?: string;
  readonly mimeType?: "image/png" | "image/jpeg";
}

/** Caps agent-facing JSON or text payloads returned by computer_call so huge accessibility trees do not flood context. */
export function boundComputerData(value: unknown, maxChars = MAX_TEXT_CHARS): unknown {
  if (value === undefined) return undefined;
  if (typeof value === "string") {
    return value.length > maxChars ? `${value.slice(0, maxChars)}\n… (truncated)` : value;
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return value;
  }
  if (serialized.length <= maxChars) return value;
  return {
    truncated: true,
    total_chars: serialized.length,
    preview: `${serialized.slice(0, maxChars)}\n… (truncated; narrow query, max_elements, or max_depth)`,
  };
}

function parseMcpContent(
  resp: McpCallResponse,
  evidenceDir: string,
  prefix: string,
): { text?: string; parsed?: unknown; imagePath?: string; mimeType?: "image/png" | "image/jpeg" } {
  const texts: string[] = [];
  let imagePath: string | undefined;
  let mimeType: "image/png" | "image/jpeg" | undefined;
  for (const block of resp.content ?? []) {
    if (block.type === "text" && typeof block.text === "string") {
      texts.push(block.text);
    } else if (block.type === "image" && typeof block.data === "string" && !imagePath) {
      const mt = block.mimeType === "image/jpeg" ? "image/jpeg" : "image/png";
      const ext = mt === "image/jpeg" ? "jpg" : "png";
      mkdirSync(evidenceDir, { recursive: true });
      imagePath = join(evidenceDir, `${prefix}-${Date.now()}-${randomBytes(3).toString("hex")}.${ext}`);
      writeFileSync(imagePath, Buffer.from(block.data, "base64"));
      mimeType = mt;
    }
  }
  const joined = texts.join("\n").trim();
  let parsed: unknown;
  if (joined) {
    try {
      parsed = JSON.parse(joined);
    } catch {
      parsed = joined.length > MAX_TEXT_CHARS ? `${joined.slice(0, MAX_TEXT_CHARS)}\n… (truncated)` : joined;
    }
  }
  return { text: joined, parsed, imagePath, mimeType };
}

const NOT_INSTALLED = `CuaDriver is not installed on the host computer. Your person sets it up ${whereToSetUpCuaDriver(process.platform)}.`;

const NOT_ALLOWED =
  "macOS does not allow CuaDriver to control apps on the host Mac yet. Your person allows it in Gooko's Settings → Browser & computer use (Accessibility and Screen Recording). The browser tool works without it.";

const NOT_RESTARTED =
  "macOS allows CuaDriver to control apps now, but its background process started before that and has to start again. Gooko does that once nobody is using the browser: try again in a minute. If it stays like this, your person restarts the Mac.";

const CHOSEN_APPS =
  "On this macOS a person can allow CuaDriver for chosen apps only: it then reads nothing of any other app, and macOS may be asking them on the Mac's screen. No other way in works then: not clicks, keys, pictures or opening the app again. If this app showed you nothing so far, stop now and tell your person to allow it (or all apps) for CuaDriver in System Settings → Privacy & Security → System & App Protection Override.";

const SETTING_UP =
  "CuaDriver was just installed and is still being set up. Your person finishes its guide, or grants the permissions in Gooko's Settings → Browser & computer use; then try again.";
/** How long a driver that just appeared may be in its own guide. */
const GUIDE_MS = 10 * 60_000;
const LOOK_AGAIN_MS = 15_000;
/** A daemon that still says no after it was started again is not started again at every look. */
const RESTART_EVERY_MS = 60_000;

const allowed = (p: Partial<DriverPermissions> | undefined) => p?.accessibility === true && p.screenRecording === true;

export interface DriverSetup {
  /** Keeps the driver's daemon Gooko's own (the live install only). */
  readonly daemon?: (Pick<CuaDaemonKeeper, "has" | "ready" | "forget"> & Partial<Pick<CuaDaemonKeeper, "restart">>) | undefined;
  /** Installs the driver and has macOS ask for its permissions, when the owner says so in Settings. */
  readonly app?: Pick<CuaSetup, "install" | "state" | "canAsk" | "addedByHand" | "grant" | "granting" | "permissions" | "stop"> | undefined;
  /** The driver was not there before and is now. */
  readonly installed?: () => void;
}

export class ComputerController {
  readonly #leases: LeaseManager;
  readonly #snapshots = new SnapshotTracker();
  #client: StdioMcpClient | undefined;
  #clientBin: string | undefined;
  #updateCache: { at: number; binaryPath?: string; ok?: boolean; currentVersion?: string; latestVersion?: string; updateAvailable?: boolean } = { at: 0 };
  #updateInFlight = false;
  readonly #recordings = new Map<string, string>();

  readonly #people: ComputerPeople;

  readonly #sessions: CuaSessions;
  readonly #host: HostActivity;

  readonly #setup: DriverSetup;
  /** No driver when last looked. */
  #absent = !this.installed();
  #appearedAt = Number.NEGATIVE_INFINITY;
  #watch: NodeJS.Timeout | undefined;
  #stopped = false;
  /** macOS allowed the driver both permissions when last asked. */
  #allowed = false;
  #restarting: Promise<void> | undefined;
  #restartedAt = Number.NEGATIVE_INFINITY;
  /** Browser calls the driver is at work on. */
  #driverCalls = 0;

  constructor(leases: LeaseManager, people: ComputerPeople = NO_PEOPLE, host: HostActivity = new HostActivity(), setup: DriverSetup = {}) {
    this.#setup = setup;
    this.#leases = leases;
    this.#people = people;
    this.#host = host;
    this.#sessions = new CuaSessions((id) => people.sessionLabel(id));
    // It may be installed with nobody looking at the settings.
    if (this.#absent && setup.installed) this.#watch = setInterval(() => this.#look(), LOOK_AGAIN_MS).unref();
  }

  /** The driver's path, noticing when it comes and goes. */
  #look(): string | undefined {
    const bin = findCuaDriverBinary(process.env, { fresh: true });
    if (!bin) {
      this.#absent = true;
      this.#allowed = false;
      this.#setup.daemon?.forget();
    } else if (this.#absent) {
      this.#absent = false;
      this.#appearedAt = Date.now();
      clearInterval(this.#watch);
      this.#setup.installed?.();
    }
    return bin;
  }

  /** Puts the driver on this Mac in the background; `status()` says how far it is. */
  install(): void {
    const { app, daemon } = this.#setup;
    if (!app || this.#look()) return;
    void app
      .install()
      .then(async (done) => {
        const bin = done && !this.#stopped ? this.#look() : undefined;
        if (!bin) return;
        // Gooko put it there: no guide of its own is open, and the browser can be used at once.
        this.#appearedAt = Number.NEGATIVE_INFINITY;
        await daemon?.ready(bin);
      })
      .catch((error: unknown) => console.error(`${new Date().toISOString()} cua-driver install: ${String(error)}`));
  }

  /** Has macOS ask the person at this Mac for the permissions that are missing. */
  grant(): void {
    const bin = this.#look();
    const { app } = this.#setup;
    if (!bin || !app) return;
    void app
      .canAsk(bin)
      .then((can) => (can ? app.grant(bin) : undefined))
      .then(() => (this.#stopped ? undefined : this.#permissions(bin)))
      .catch((error: unknown) => console.error(`${new Date().toISOString()} cua-driver permissions: ${String(error)}`));
  }

  /**
   * What macOS allows the driver now, and in `#allowed` whether its daemon can act on it. A daemon that was started
   * before it was allowed does not know: it starts again, though not under a browser another conversation is using.
   */
  async #permissions(bin: string, conversationId?: string): Promise<DriverPermissions | undefined> {
    await this.#restarting;
    const daemon = await driverPermissions(bin);
    this.#allowed = allowed(daemon);
    if (this.#allowed) return daemon;
    const now = await this.#setup.app?.permissions(bin);
    if (!allowed(now)) return now ?? daemon;
    const wait = this.#driverCalls > 0 || this.#leases.browserInUse(conversationId) || Date.now() - this.#restartedAt < RESTART_EVERY_MS;
    if (!wait && !this.#restarting) {
      this.#restartedAt = Date.now();
      this.#restarting = this.#restart(bin).finally(() => {
        this.#restarting = undefined;
      });
    }
    await this.#restarting;
    return now;
  }

  async #restart(bin: string): Promise<void> {
    await this.#setup.daemon?.ready(bin);
    if (!(await this.#setup.daemon?.restart?.(bin))) return;
    const client = this.#client;
    this.#client = undefined;
    await client?.close().catch(() => undefined);
    this.#allowed = allowed(await driverPermissions(bin));
  }

  /** Its daemon is not Gooko's yet and its own guide may be open: a restart would break into it. */
  async #inGuide(bin: string): Promise<{ accessibility?: boolean; screenRecording?: boolean } | undefined> {
    if (!this.#setup.daemon || this.#setup.daemon.has(bin)) return undefined;
    const permissions = await driverPermissions(bin);
    return permissions?.accessibility && permissions.screenRecording ? undefined : (permissions ?? {});
  }

  /** macOS says the driver is allowed although it is so for some apps only: an unreadable window is all there is to see. */
  async #chosenApps(): Promise<{ note?: string }> {
    return (await this.#setup.app?.addedByHand()) ? { note: CHOSEN_APPS } : {};
  }

  /** Why there is no client. */
  #unavailable(): { code: string; error: string } {
    return this.installed() ? { code: "CUA_SETTING_UP", error: SETTING_UP } : { code: "CUA_NOT_INSTALLED", error: NOT_INSTALLED };
  }

  /** Waits (up to QUEUE_WAIT_MS, in turn) for the computer; undefined once it is this conversation's. */
  async #awaitLease(conversationId: string): Promise<ComputerCallResult | undefined> {
    const lease = await this.#leases.acquireInTurn("computer", conversationId, {
      timeoutMs: QUEUE_WAIT_MS,
      wanted: () => this.#people.running(conversationId),
    });
    if (lease.ok) return undefined;
    return {
      ok: false,
      code: "RESOURCE_BUSY",
      error: lease.holder
        ? `The computer is in use by ${this.#people.holderLabel(lease.holder, conversationId)} (free in at most ~${Math.ceil(lease.retryAfterMs / 1000)}s). Do something else meanwhile or try again later.`
        : "Other conversations are waiting for the computer. Try again later.",
    };
  }

  async #getClient(): Promise<StdioMcpClient | undefined> {
    const bin = findCuaDriverBinary();
    if (!bin) return undefined;
    await this.#restarting;
    // A browser needs neither permission, so without them this holds only while the guide may be open.
    if (Date.now() - this.#appearedAt < GUIDE_MS && (await this.#inGuide(bin))) return undefined;
    // Before the connection: the daemon may be replaced by one with Gooko's policy.
    await this.#setup.daemon?.ready(bin);
    if (this.#stopped) return undefined;
    if (this.#client && this.#clientBin === bin) return this.#client;
    void this.#client?.close().catch(() => undefined);
    this.#clientBin = bin;
    this.#client = new StdioMcpClient(bin);
    return this.#client;
  }

  /** Whether cua-driver is installed. */
  installed(): boolean {
    return Boolean(findCuaDriverBinary());
  }

  /**
   * A cua-driver call in `sessionKey`'s session, outside the computer's lease: a person's browser
   * (src/browser-control.ts) runs in a session of its own. A refusal comes back as not ok, with its code.
   */
  async driverCall(sessionKey: string, tool: string, args: Record<string, unknown>, evidenceDir: string, timeoutMs?: number): Promise<DriverResult> {
    const client = await this.#getClient();
    if (!client) {
      const { code, error } = this.#unavailable();
      return { ok: false, code, text: error };
    }
    this.#driverCalls += 1;
    try {
      const resp = await this.#sessions.call(client, sessionKey, tool, args, timeoutMs);
      const parsed = parseMcpContent(resp, evidenceDir, `cua-${tool}`);
      const text = parsed.text ?? "";
      const outcome = readDriverOutcome(resp, text);
      return {
        ok: !outcome.failed,
        ...(outcome.failed ? { refused: outcome.refused } : {}),
        ...(outcome.code ? { code: outcome.code } : {}),
        ...(outcome.hint ? { hint: outcome.hint } : {}),
        text,
        data: resp.structuredContent ?? parsed.parsed,
        ...(parsed.imagePath ? { imagePath: parsed.imagePath, mimeType: parsed.mimeType } : {}),
      };
    } catch (error) {
      return { ok: false, code: "DRIVER_ERROR", text: error instanceof Error ? error.message : String(error) };
    } finally {
      this.#driverCalls -= 1;
    }
  }

  /** Ends `sessionKey`'s session (a person's browser: the driver closes it). */
  endSession(sessionKey: string): Promise<void> {
    return this.#sessions.end(sessionKey);
  }

  releaseConversation(conversationId: string): void {
    this.#recordings.delete(conversationId);
    this.#leases.release("computer", conversationId);
    void this.#sessions.end(conversationId);
    this.#snapshots.clearConversation(conversationId);
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    clearInterval(this.#watch);
    this.#setup.app?.stop();
    this.#recordings.clear();
    this.#leases.forceRelease("computer");
    await this.#client?.close();
    this.#client = undefined;
  }

  async status(options: { connect?: boolean } = {}): Promise<ComputerStatus> {
    const status = await this.#status(options);
    const { app } = this.#setup;
    if (!app) return status;
    const manual = status.binaryPath !== undefined && !(await app.canAsk(status.binaryPath));
    const addByHand = await app.addedByHand();
    return {
      ...status,
      setup: {
        granting: app.granting,
        ...(app.state ? { install: app.state } : {}),
        ...(addByHand ? { addByHand: true } : {}),
        ...(manual ? { manual: true } : {}),
      },
    };
  }

  async #status(options: { connect?: boolean }): Promise<ComputerStatus> {
    const binaryPath = this.#look();
    if (!binaryPath) {
      return {
        installed: false,
        connected: false,
        toolCount: 0,
        lease: this.#leases.inspect("computer"),
      };
    }
    if (options.connect === false && !this.#client?.connected) {
      return {
        installed: true,
        binaryPath,
        connected: false,
        toolCount: 0,
        lease: this.#leases.inspect("computer"),
      };
    }
    // Just looking restarts no daemon before both permissions are there.
    const guide = await this.#inGuide(binaryPath);
    let client = guide ? undefined : await this.#getClient();
    if (!client) return { installed: true, binaryPath, connected: false, toolCount: 0, ...guide, lease: this.#leases.inspect("computer") };
    try {
      const tools = await client.listTools();
      let version: string | undefined;
      let healthOverall: "ok" | "degraded" | "failed" | undefined;
      let healthHints: readonly string[] | undefined;
      let accessibility: boolean | undefined;
      let screenRecording: boolean | undefined;
      let permissionsDetail: string | undefined;

      if (tools.some((t) => t.name === "health_report")) {
        try {
          const res = await client.callTool("health_report", {});
          if (!res.isError) {
            const text = (res.content ?? [])
              .map((b) => b.text ?? "")
              .join("\n")
              .trim();
            const parsed = parseHealthReport(text);
            if (parsed) {
              version = parsed.version;
              healthOverall = parsed.overall;
              accessibility = parsed.accessibility;
              screenRecording = parsed.screenRecording;
              if (parsed.hints.length > 0) healthHints = parsed.hints;
              permissionsDetail = text.slice(0, 400);
            }
          }
        } catch {}
      }

      if ((accessibility === undefined || screenRecording === undefined) && tools.some((t) => t.name === "check_permissions")) {
        try {
          const res = await client.callTool("check_permissions", {});
          if (!res.isError) {
            const text = (res.content ?? [])
              .map((b) => b.text ?? "")
              .join("\n")
              .trim();
            permissionsDetail ??= text.slice(0, 400);
            try {
              const obj = JSON.parse(text) as Record<string, unknown>;
              if (accessibility === undefined && typeof obj.accessibility === "boolean") accessibility = obj.accessibility;
              if (screenRecording === undefined) {
                if (typeof obj.screen_recording === "boolean") screenRecording = obj.screen_recording;
                else if (typeof obj.screenRecording === "boolean") screenRecording = obj.screenRecording;
              }
            } catch {
              const parsedPerm = parsePermissionText(text);
              accessibility ??= parsedPerm.accessibility;
              screenRecording ??= parsedPerm.screenRecording;
            }
          }
        } catch {}
      }

      if (allowed({ accessibility, screenRecording })) this.#allowed = true;
      else if (accessibility !== undefined && screenRecording !== undefined) {
        const now = await this.#permissions(binaryPath);
        ({ accessibility, screenRecording } = now ?? { accessibility, screenRecording });
        // The daemon may have started again, and the connection with it.
        client = (await this.#getClient()) ?? client;
      }

      // Invalidate cached update check whenever the binary path or reported version changes.
      if (this.#updateCache.binaryPath !== binaryPath || (version && this.#updateCache.currentVersion && version !== this.#updateCache.currentVersion)) {
        this.#updateCache = { at: 0, binaryPath };
      }

      const ttl = this.#updateCache.ok ? 30 * 60_000 : 5 * 60_000;
      if (tools.some((t) => t.name === "check_for_update") && !this.#updateInFlight && Date.now() - this.#updateCache.at >= ttl) {
        // Refresh update status in the background so Settings RPCs never stall on GitHub / network timeouts.
        this.#updateInFlight = true;
        const checkedBin = binaryPath;
        void client
          .callTool("check_for_update", {})
          .then((res) => {
            const text = (res.content ?? [])
              .map((b) => b.text ?? "")
              .join("\n")
              .trim();
            const parsed = !res.isError ? parseUpdateCheck(text) : undefined;
            if (parsed) {
              this.#updateCache = {
                at: Date.now(),
                binaryPath: checkedBin,
                ok: true,
                currentVersion: parsed.currentVersion,
                latestVersion: parsed.latestVersion,
                updateAvailable: parsed.updateAvailable,
              };
            } else {
              this.#updateCache = { ...this.#updateCache, at: Date.now(), binaryPath: checkedBin, ok: false };
            }
          })
          .catch(() => {
            this.#updateCache = { ...this.#updateCache, at: Date.now(), binaryPath: checkedBin, ok: false };
          })
          .finally(() => {
            this.#updateInFlight = false;
          });
      }

      const resolvedVersion = version ?? this.#updateCache.currentVersion;
      // The update offered is to the tested release, not the driver's newest (src/shared/cua-driver.ts).
      const updateAvailable = resolvedVersion !== undefined && olderThanTested(resolvedVersion);
      const latestVersion = updateAvailable ? TESTED_CUA_DRIVER : undefined;

      return {
        installed: true,
        binaryPath,
        connected: client.connected,
        version: resolvedVersion,
        latestVersion,
        updateAvailable,
        healthOverall,
        healthHints,
        accessibility,
        screenRecording,
        permissionsDetail,
        toolCount: tools.length,
        lease: this.#leases.inspect("computer"),
      };
    } catch (error) {
      return {
        installed: true,
        binaryPath,
        connected: false,
        toolCount: 0,
        lease: this.#leases.inspect("computer"),
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async listTools(names?: readonly string[]) {
    const client = await this.#getClient();
    if (!client) {
      return {
        ok: false,
        ...this.#unavailable(),
      };
    }
    const tools = (await client.listTools()).filter((t) => !SESSION_TOOLS.has(t.name) && !BROWSER_ONLY(t.name) && !RETIRED_TOOLS.has(t.name));
    const withLocal: McpToolSchema[] = [
      ...tools,
      {
        name: "release_lease",
        description: "Release this conversation's exclusive computer-use lease early when done.",
        inputSchema: { type: "object", properties: {} },
      },
    ];
    if (Array.isArray(names) && names.length > 0) {
      const wanted = new Set(names);
      return {
        ok: true,
        tools: withLocal.filter((t) => wanted.has(t.name)),
        missing: names.filter((n) => !withLocal.some((t) => t.name === n)),
      };
    }
    return {
      ok: true,
      tools: withLocal.map((t) => ({ name: t.name, description: t.description ?? "" })),
      hint: "Call computer_list_tools with `names` to fetch schemas for only the tools you need, then invoke computer_call. Prefer `run_steps` (with native `observe: {}`) for a fixed list of steps, and `run_script` when the flow needs loops, branches or retries (one call instead of a turn per step; read once with `getState()` and act on its rows or tokens rather than finding elements by name each time). Use `agent_display` + `set_window_frame` to work on an off-screen 1:1 virtual display without disturbing the main screen, and `start_recording` (`record_video: true`) / `stop_recording` for visual replay.",
    };
  }

  async callTool(conversationId: string, name: string, rawArgs: Readonly<Record<string, unknown>>, evidenceDir: string): Promise<ComputerCallResult> {
    if (SESSION_TOOLS.has(name)) return { ok: false, code: "NOT_AVAILABLE", error: "Gooko runs this conversation's session itself." };
    if (BROWSER_ONLY(name))
      return { ok: false, code: "USE_BROWSER_TOOL", error: "Web pages go through the browser tool (browser_call), on your person's own browser." };
    if (RETIRED_TOOLS.has(name)) return { ok: false, code: "NOT_AVAILABLE", error: `${name} is retired: read the window with get_window_state.` };
    if (name === "release_lease") {
      const released = this.#leases.release("computer", conversationId);
      return { ok: true, data: { released } };
    }

    let client = await this.#getClient();
    // The daemon runs without them for the browser's sake; what it would do to an app then fails in odd ways.
    if (client && !this.#allowed && this.#setup.app) {
      const permissions = await this.#permissions(findCuaDriverBinary() ?? "", conversationId);
      if (permissions && !this.#allowed) {
        if (allowed(permissions)) return { ok: false, code: "CUA_SETTING_UP", error: NOT_RESTARTED };
        return { ok: false, code: "CUA_UNAVAILABLE", reason: "app_control_not_allowed", next_step: "check_permissions", error: NOT_ALLOWED };
      }
      // The daemon may have started again, and the connection with it.
      client = await this.#getClient();
    }
    if (!client) {
      return {
        ok: false,
        ...this.#unavailable(),
      };
    }

    // 1. Block dangerous session-level hotkeys (lock screen, log out, sleep, shutdown).
    if (name === "hotkey" || name === "press_key") {
      const keys = extractHotkeyKeys(rawArgs);
      if (isBlockedHotkey(keys)) {
        return {
          ok: false,
          code: "HOTKEY_BLOCKED",
          error: `Blocked session-level hotkey (${keys.join("+")}). Lock-screen, logout, sleep, and shutdown chords are never dispatched.`,
        };
      }
    }

    // 2. Validate element token freshness, secure/password fields, foreign windows, and batch substeps before lease.
    const foreignPids = await this.#people.foreignPids(conversationId);
    let batchSteps: readonly NormalizedStep[] = [];
    let batchMutating = false;
    let batchForeground = false;
    if (name === "run_script") {
      const check = inspectRunScript(rawArgs, { foreignPids, secureTokens: this.#snapshots.secureTokens(conversationId) });
      if (!check.ok) return { ok: false, code: check.code, error: check.error };
      // What it does inside is not known here: treat it as foreground input.
      batchMutating = true;
      batchForeground = true;
    } else if (name === "run_steps") {
      const batch = inspectRunSteps(rawArgs, {
        foreignPids,
        sessionTools: SESSION_TOOLS,
        isBrowserOnly: BROWSER_ONLY,
        mutatingTools: MUTATING_COMPUTER_TOOLS,
        foregroundTools: FOREGROUND_INPUT_TOOLS,
        validateMutation: (stepArgs) => this.#snapshots.validateMutation(conversationId, stepArgs),
      });
      if (!batch.ok) return { ok: false, code: batch.code, error: batch.error };
      batchSteps = batch.steps;
      batchMutating = batch.hasMutating;
      batchForeground = batch.needsForegroundWait;
    } else {
      if (MUTATING_COMPUTER_TOOLS.has(name)) {
        const check = this.#snapshots.validateMutation(conversationId, rawArgs);
        if (!check.ok) return { ok: false, code: check.code, error: check.error };
      }
      if (typeof rawArgs.pid === "number" && foreignPids.has(rawArgs.pid)) {
        return { ok: false, code: "FOREIGN_WINDOW", error: "That window belongs to someone else using this computer. Leave it alone." };
      }
    }

    // 3. Someone at the Mac's keyboard or mouse: foreground input waits until they stop (up to HUMAN_WAIT_MS).
    const isBackground = rawArgs.background === true || rawArgs.delivery === "background" || rawArgs.delivery_mode === "background";
    const needsForegroundWait = name === "run_steps" || name === "run_script" ? batchForeground : FOREGROUND_INPUT_TOOLS.has(name) && !isBackground;
    if (needsForegroundWait) {
      const deadline = Date.now() + HUMAN_WAIT_MS;
      while ((await this.#host.personActive(HUMAN_YIELD_MS)) && Date.now() < deadline && this.#people.running(conversationId)) await sleep(1_000);
      if (!this.#people.running(conversationId)) return { ok: false, code: "CANCELLED", error: "The turn was stopped." };
      if (await this.#host.personActive(HUMAN_YIELD_MS)) {
        return {
          ok: false,
          code: "USER_INPUT_ACTIVE",
          error:
            "Someone has been using this computer's keyboard or mouse for the last 20 seconds. Foreground input is paused so as not to fight them; prefer background actions (set_value, agent_display, CLI/files) or retry later.",
        };
      }
    }

    // 4. The computer is one for everyone: wait in turn for the lease, then hide other people's Chrome before anything
    // that may show the screen.
    const busy = await this.#awaitLease(conversationId);
    if (busy) return busy;
    if (name === "run_script") this.#leases.acquire("computer", conversationId, scriptWaitMs(rawArgs));
    await this.#people.beforeCapture(conversationId);

    // Extract optional combined `observe` directive for single-action calls; preserve native `observe` on `run_steps`.
    const nativeObserve = name === "run_steps";
    const observe =
      !nativeObserve && rawArgs.observe && typeof rawArgs.observe === "object" && !Array.isArray(rawArgs.observe)
        ? (rawArgs.observe as { include_screenshot?: boolean; query?: string; max_elements?: number; max_depth?: number })
        : undefined;
    let forwardArgs: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawArgs)) {
      if (nativeObserve || k !== "observe") forwardArgs[k] = v;
    }
    if (name === "get_window_state" && forwardArgs.include_accessibility_tree !== false) {
      forwardArgs = withElements(forwardArgs);
      const since = this.#snapshots.sinceFor(conversationId, forwardArgs.pid, forwardArgs.window_id, forwardArgs.since);
      if (since === undefined) delete forwardArgs.since;
      else forwardArgs.since = since;
    }
    if (name === "run_steps" && forwardArgs.observe === true) forwardArgs.observe = {};
    if (name === "run_steps" && forwardArgs.observe && typeof forwardArgs.observe === "object" && !Array.isArray(forwardArgs.observe)) {
      forwardArgs.observe = withElements(forwardArgs.observe as Record<string, unknown>);
    }

    // Default managed recording output into this conversation's evidence directory so recordings stay tidy and findable.
    let managedRecordingDir: string | undefined;
    if (name === "start_recording") {
      const rawDir = typeof forwardArgs.output_dir === "string" ? forwardArgs.output_dir.trim() : "";
      managedRecordingDir = rawDir ? resolve(evidenceDir, rawDir) : join(evidenceDir, "recordings", `rec-${Date.now()}-${randomBytes(3).toString("hex")}`);
      forwardArgs.output_dir = managedRecordingDir;
    }

    const mutating = MUTATING_COMPUTER_TOOLS.has(name) || batchMutating;
    try {
      if (managedRecordingDir) mkdirSync(managedRecordingDir, { recursive: true });
      // Anything that moves the pointer or types is the agent's input, not a person's (src/host-activity.ts).
      const input = mutating || name === "move_cursor" || batchSteps.some((step) => step.tool === "move_cursor");
      const inputDone = input ? await this.#host.agentInput() : undefined;
      let resp: McpCallResponse;
      try {
        resp = await this.#sessions.call(client, conversationId, name, forwardArgs, name === "run_script" ? scriptWaitMs(forwardArgs) : undefined);
      } finally {
        inputDone?.();
      }
      const parsed = parseMcpContent(resp, evidenceDir, `cua-${name}`);
      const scriptLog = name === "run_script" ? keepScriptLog(evidenceDir, forwardArgs, resp) : undefined;

      // A refusal without `isError` is a failure as well: nothing was done.
      const outcome = readDriverOutcome(resp, parsed.text ?? "");
      if (outcome.failed) {
        const message = parsed.text || `cua-driver ${name} failed`;
        const classified = classifyDriverError(message, outcome.code);
        // The driver's own code and next step, for the agent to act on.
        const hint = outcome.hint && !message.includes(outcome.hint) ? `\nNext: ${outcome.hint}` : "";
        return {
          ok: false,
          code: classified.code,
          reason: classified.reason,
          next_step: classified.nextStep,
          ...(outcome.code ? { driver_code: outcome.code } : {}),
          error: `${classified.message}${outcome.code && !message.includes(outcome.code) ? `\n(driver code: ${outcome.code})` : ""}${hint}`,
          ...(outcome.code === "off_space_or_ax_unresolved" ? await this.#chosenApps() : {}),
          ...(scriptLog ? { data: { log_path: scriptLog } } : {}),
        };
      }

      let resultData: unknown = parsed.parsed ?? { ok: true };
      if (scriptLog) {
        resultData =
          resultData && typeof resultData === "object" && !Array.isArray(resultData)
            ? { log_path: scriptLog, ...(resultData as Record<string, unknown>) }
            : { log_path: scriptLog, result: resultData };
      }
      if (name === "start_recording" && managedRecordingDir) {
        const obj = resultData && typeof resultData === "object" && !Array.isArray(resultData) ? (resultData as Record<string, unknown>) : undefined;
        const actualDir = typeof obj?.output_dir === "string" && obj.output_dir.trim() ? obj.output_dir.trim() : managedRecordingDir;
        this.#recordings.set(conversationId, actualDir);
        resultData = obj ? { output_dir: actualDir, ...obj } : { output_dir: actualDir, result: resultData };
      } else if (name === "stop_recording") {
        const recDir = this.#recordings.get(conversationId);
        this.#recordings.delete(conversationId);
        if (recDir) {
          const videoPath = join(recDir, "recording.mp4");
          const extra = { output_dir: recDir, ...(existsSync(videoPath) ? { video_path: videoPath } : {}) };
          resultData =
            resultData && typeof resultData === "object" && !Array.isArray(resultData)
              ? { ...extra, ...(resultData as Record<string, unknown>) }
              : { ...extra, result: resultData };
        }
      }

      // Track element tokens and secure fields from window observations (including `run_steps` native observe), read from
      // the driver's structured content: its text is a Markdown tree with no token fields.
      const observed = resp.structuredContent ?? parsed.parsed;
      if (name === "get_window_state" && forwardArgs.include_accessibility_tree !== false) {
        const scope: ReadScope = {
          ...(typeof forwardArgs.query === "string" ? { query: forwardArgs.query } : {}),
          ...(typeof forwardArgs.max_elements === "number" ? { max_elements: forwardArgs.max_elements } : {}),
          ...(typeof forwardArgs.max_depth === "number" ? { max_depth: forwardArgs.max_depth } : {}),
        };
        this.#snapshots.recordObservation(conversationId, forwardArgs.pid, forwardArgs.window_id, observed, scope);
      } else if (name === "run_steps") {
        if (batchMutating) {
          const seen = new Set<string>();
          for (const step of batchSteps) {
            if (!MUTATING_COMPUTER_TOOLS.has(step.tool)) continue;
            const key = `${String(step.args.pid ?? "_")}:${String(step.args.window_id ?? "_")}`;
            if (seen.has(key)) continue;
            seen.add(key);
            this.#snapshots.invalidate(conversationId, step.args.pid, step.args.window_id);
          }
        }
        // A screenshot-only observe has no tree: it says nothing of the fields and must not replace the read.
        const treeObserved = forwardArgs.observe && (forwardArgs.observe as Record<string, unknown>).include_accessibility_tree !== false;
        const batchObs = treeObserved ? extractBatchObservation(observed, forwardArgs, batchSteps) : undefined;
        if (batchObs) {
          this.#snapshots.recordObservation(conversationId, batchObs.pid, batchObs.windowId, batchObs.payload);
        }
      } else if (name === "run_script") {
        this.#snapshots.invalidate(conversationId, undefined, undefined);
      } else if (MUTATING_COMPUTER_TOOLS.has(name)) {
        this.#snapshots.invalidate(conversationId, forwardArgs.pid, forwardArgs.window_id);
      }

      // Combined action + observation (Cindy's `observe: {}` pattern): fetch fresh state in the same turn.
      let observation: ComputerCallResult["observation"];
      let finalImage = parsed.imagePath;
      let finalMime = parsed.mimeType;
      if (observe && MUTATING_COMPUTER_TOOLS.has(name) && forwardArgs.pid !== undefined && forwardArgs.window_id !== undefined) {
        const inherited = this.#snapshots.getScope(conversationId, forwardArgs.pid, forwardArgs.window_id);
        const obsArgs: Record<string, unknown> = {
          tree_format: "both",
          pid: forwardArgs.pid,
          window_id: forwardArgs.window_id,
          ...inherited,
          ...(typeof observe.query === "string" ? { query: observe.query } : {}),
          ...(typeof observe.max_elements === "number" ? { max_elements: observe.max_elements } : {}),
          ...(typeof observe.max_depth === "number" ? { max_depth: observe.max_depth } : {}),
          ...(observe.include_screenshot ? { include_screenshot: true } : {}),
        };
        try {
          const obsResp = await this.#sessions.call(client, conversationId, "get_window_state", obsArgs);
          const obsParsed = parseMcpContent(obsResp, evidenceDir, "cua-observe");
          if (readDriverOutcome(obsResp, obsParsed.text ?? "").failed) {
            observation = { ok: false, error: obsParsed.text || "Follow-up get_window_state failed" };
          } else {
            this.#snapshots.recordObservation(conversationId, forwardArgs.pid, forwardArgs.window_id, obsResp.structuredContent ?? obsParsed.parsed, {
              query: typeof obsArgs.query === "string" ? obsArgs.query : undefined,
              max_elements: typeof obsArgs.max_elements === "number" ? obsArgs.max_elements : undefined,
              max_depth: typeof obsArgs.max_depth === "number" ? obsArgs.max_depth : undefined,
            });
            observation = {
              ok: true,
              data: boundComputerData(obsParsed.parsed),
              ...(obsParsed.imagePath ? { screenshotPath: obsParsed.imagePath } : {}),
            };
            if (obsParsed.imagePath) {
              finalImage = obsParsed.imagePath;
              finalMime = obsParsed.mimeType;
            }
          }
        } catch (obsErr) {
          observation = { ok: false, error: obsErr instanceof Error ? obsErr.message : String(obsErr) };
        }
      }

      return {
        ok: true,
        data: boundComputerData(resultData),
        ...(name === "get_window_state" && !forwardArgs.query && /\belements=0\b/.test(parsed.text ?? "") ? await this.#chosenApps() : {}),
        ...(observation ? { observation } : {}),
        ...(finalImage ? { imagePath: finalImage, mimeType: finalMime ?? "image/png" } : {}),
      };
    } catch (error) {
      const classified = classifyDriverError(error instanceof Error ? error.message : String(error));
      return {
        ok: false,
        code: classified.code,
        reason: classified.reason,
        next_step: classified.nextStep,
        error: classified.message,
      };
    }
  }
}
