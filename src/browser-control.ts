// A person's managed browser, run by cua-driver (cua.ai/docs/cua-driver/guides/browsers): a driver-owned isolated
// Chrome on the person's own named profile (logins kept across runs), driven over CDP in the background without
// raising it. One cua-driver session per person (`browser:<userId>`) owns it. The driver ends a session after five
// idle minutes and kills the browser with it, so while the browser is in use a cheap ping keeps the session alive
// (KEEPALIVE_MS after the last call or sign-in). Conversations of the person take it in turn (lease `browser:<userId>`).
//
// When a call fails, the cheapest step that can fix it comes first: bind the window again while the browser runs
// (pages stay), start it again in the same session once it is gone (one launch per call at most), and end the session
// only when something else holds the profile. An action the driver may have done is never sent twice.
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { collectDownloads, folderNames } from "./browser-download.ts";
import { alive, cuaProfileDir, exists, hasDedicatedBrowser, markProfileExitedCleanly } from "./browser-profile.ts";
import {
  BINDING_CODES,
  BROWSER_TOOLS,
  DRIVER_TOOL,
  GONE_CODES,
  NOT_OURS_CODES,
  NOT_READY_CODES,
  PAGE_BOUND,
  POINTER_ACTIONS,
  PROFILE_HELD,
  READS,
  TAB_OPENERS,
  TOOLS,
} from "./browser-tools.ts";
import { validateBrowserUrl } from "./browser-urls.ts";
import { ClientError, clientError } from "./client-errors.ts";
import type { LeaseInfo, LeaseManager, ResourceName } from "./lease.ts";

// Where they were before the split: the doctor and the tests import them from here.
export { BROWSER_TOOLS, cuaProfileDir, hasDedicatedBrowser, markProfileExitedCleanly };

const execFileAsync = promisify(execFile);

/** cua-driver gives a download 30 s; its own answer (and its cleanup of a partial file) comes before this. */
const DOWNLOAD_WAIT_MS = 45_000;

/** How long after the last browser call (or sign-in window) the browser is kept running; a setting may feed it later. */
const KEEPALIVE_MS = 30 * 60_000;
/** The driver ends a session idle for 300 s; a ping well inside that keeps it. */
const PING_EVERY_MS = 120_000;
/** How long a browser that just started may take to show a window the driver can bind. */
const BIND_WAIT_MS = 15_000;

/** A cua-driver call in a session (src/computer-control.ts driverCall). */
export interface DriverResult {
  readonly ok: boolean;
  readonly code?: string;
  /** The driver refused before doing anything (src/computer-errors.ts readDriverOutcome). */
  readonly refused?: boolean;
  /** The driver's `Next:` hint. */
  readonly hint?: string;
  readonly text: string;
  readonly data?: unknown;
  readonly imagePath?: string;
  readonly mimeType?: "image/png" | "image/jpeg";
}

export interface BrowserDriver {
  installed(): boolean;
  call(sessionKey: string, tool: string, args: Record<string, unknown>, evidenceDir: string, timeoutMs?: number): Promise<DriverResult>;
  end(sessionKey: string): Promise<void>;
}

export interface BrowserStatus {
  readonly available: boolean;
  /** A browser the driver can use is on the host (`available` also wants the driver). */
  readonly chrome: boolean;
  readonly running: boolean;
  readonly profileDir: string;
  readonly tabCount: number;
  readonly lease?: LeaseInfo;
  readonly error?: string;
}

interface TabView {
  readonly tab: string;
  readonly title?: string;
  readonly url?: string;
}

export interface BrowserCallResult {
  readonly ok: boolean;
  readonly code?: string;
  readonly error?: string;
  readonly data?: unknown;
  readonly imagePath?: string;
  readonly mimeType?: "image/png" | "image/jpeg";
  /** The action opened a tab or switched to another one: following calls use it. */
  readonly new_tab?: TabView & { readonly opened: boolean };
  /** The browser had to be started again during this call: what was open before is gone. */
  readonly restarted?: { readonly previous_urls: readonly string[] };
  readonly note?: string;
}

interface Tab {
  readonly tab_id: string;
  readonly title?: string;
  readonly url?: string;
  readonly active?: boolean | null;
}

interface Bound {
  readonly pid: number;
  readonly windowId: number;
  readonly targetId: string;
  readonly tabs: readonly Tab[];
  /** The tab in front: the driver's `active`, or Gooko's best guess when it says null. */
  readonly activeIndex: number;
}

/** A tab id as the agent has it, and the binding that issued it (still valid while that browser process lives). */
interface TabRef {
  readonly targetId: string;
  readonly tabId: string;
  readonly index: number;
  readonly url?: string;
  readonly title?: string;
}

/** One tool call: at most one launch, and whether the browser had to be started again. */
interface CallState {
  launched: boolean;
  restartedFrom?: readonly string[];
}

interface ListedWindow {
  readonly window_id?: number;
  readonly layer?: number;
  readonly is_on_screen?: boolean;
  readonly title?: string;
  readonly z_index?: number | null;
  readonly bounds?: { readonly width?: number; readonly height?: number };
}

/** A driver refusal while binding, with its code. */
class BindError extends ClientError {
  readonly driverCode: string | undefined;
  constructor(code: string | undefined, text: string) {
    super(`Couldn’t connect to the browser: ${text.slice(0, 300)}`, `无法连接到浏览器：${text.slice(0, 300)}`);
    this.driverCode = code ?? (/no CDP target correlates/.test(text) ? "browser_wrong_target_refused" : undefined);
  }
}

/** It came to the front; only which window has the focus could not be read, which takes the Accessibility permission. */
function broughtUnverified({ code, data }: DriverResult): boolean {
  if (code !== "bring_to_front_exact_window_unverified") return false;
  const seen = data as
    | {
        process_activated?: boolean;
        exact_window_effect?: { front_in_process_on_display?: boolean };
        observed?: { focused_window_id?: number | null };
      }
    | undefined;
  return seen?.process_activated === true && seen.exact_window_effect?.front_in_process_on_display === true && seen.observed?.focused_window_id === null;
}

/** A running browser that lists no window at all. */
class WindowlessError extends Error {}

/**
 * The browser's windows from `list_windows({ pid })`, likeliest real browser window first.
 * macOS Chrome often reports hidden/untitled layer-0 helper windows before its real browser window.
 */
export function rankBrowserWindows(windows: readonly ListedWindow[] | undefined): number[] {
  if (!Array.isArray(windows)) return [];
  const candidates = windows.filter((w): w is ListedWindow & { readonly window_id: number } => typeof w?.window_id === "number");
  const score = (w: ListedWindow) => {
    const ordinaryLayer = w.layer === undefined || w.layer === 0 ? 1 : 0;
    const onScreen = w.is_on_screen === true ? 2 : w.is_on_screen === false ? 0 : 1;
    const hasTitle = typeof w.title === "string" && w.title.trim().length > 0 ? 1 : 0;
    const hasZ = typeof w.z_index === "number" ? 1 : 0;
    const area = Math.max(0, w.bounds?.width ?? 0) * Math.max(0, w.bounds?.height ?? 0);
    return { ordinaryLayer, onScreen, hasTitle, hasZ, z: w.z_index ?? Number.MAX_SAFE_INTEGER, area };
  };
  return [...candidates]
    .sort((a, b) => {
      const sa = score(a);
      const sb = score(b);
      return (
        sb.ordinaryLayer - sa.ordinaryLayer || sb.onScreen - sa.onScreen || sb.hasTitle - sa.hasTitle || sb.hasZ - sa.hasZ || sa.z - sb.z || sb.area - sa.area
      );
    })
    .map((w) => w.window_id);
}

/** The primary visible browser window from `list_windows({ pid })`. */
export function pickBrowserWindow(windows: readonly ListedWindow[] | undefined): number | undefined {
  return rankBrowserWindows(windows)[0];
}

export interface BrowserOptions {
  /** A password dialog of the system is on screen while the browser cannot start: its person is told (src/gooko/browsers.ts). */
  readonly onSystemDialog?: (conversationId: string) => void;
  /** Whether one is on screen now (tests). */
  readonly systemDialogOpen?: () => Promise<boolean>;
  /** Tests: the keepalive's window and period, and how long a new browser may take to show a bindable window. */
  readonly keepAliveMs?: number;
  readonly pingEveryMs?: number;
  readonly bindWaitMs?: number;
  /** Tests: where the profile is, instead of the driver's own place for it. */
  readonly profileDir?: string;
}

export class BrowserController {
  readonly #profile: string;
  readonly #session: string;
  readonly #driver: BrowserDriver;
  readonly #leases: LeaseManager;
  readonly #resource: ResourceName;
  readonly #options: BrowserOptions;
  #bound: Bound | undefined;
  #binding: Promise<Bound> | undefined;
  #pidsCache: { readonly at: number; readonly pids: number[] } | undefined;
  readonly #reducedMotionTabs = new Set<string>();
  /** Tab ids handed out for the browser process `#tabsPid`, whichever binding issued them. */
  readonly #tabRefs = new Map<string, TabRef>();
  #tabsPid: number | undefined;
  /** The tab a call without `tab` acts on. */
  #defaultTab: string | undefined;
  /** The tabs last seen, kept after the browser goes away: what to tell the agent was open. */
  #lastTabs: readonly Tab[] = [];
  /** A browser was bound since this controller started or was stopped: a new launch is a restart. */
  #hadBrowser = false;
  #inFlight = 0;
  #keepUntil = 0;
  #keepTimer: NodeJS.Timeout | undefined;
  #lastDir = tmpdir();

  /** `userId`'s browser: profile and lease named after them, driven through `driver`. */
  constructor(userId: string, driver: BrowserDriver, leases: LeaseManager, options: BrowserOptions = {}) {
    this.#profile = userId;
    this.#session = `browser:${userId}`;
    this.#driver = driver;
    this.#leases = leases;
    this.#resource = `browser:${userId}`;
    this.#options = options;
  }

  get profileDir(): string {
    return this.#options.profileDir ?? cuaProfileDir(this.#profile);
  }

  status(): BrowserStatus {
    const running = this.#bound !== undefined && alive(this.#bound.pid);
    const chrome = process.platform !== "darwin" || hasDedicatedBrowser();
    return {
      available: this.#driver.installed() && chrome,
      chrome,
      running,
      profileDir: this.profileDir,
      tabCount: running ? (this.#bound?.tabs.length ?? 0) : 0,
      lease: this.#leases.inspect(this.#resource),
    };
  }

  listTools(names?: readonly string[]) {
    if (Array.isArray(names) && names.length > 0) {
      const wanted = new Set(names);
      return { tools: BROWSER_TOOLS.filter((t) => wanted.has(t.name)), missing: names.filter((n) => !TOOLS.has(n)) };
    }
    return {
      tools: BROWSER_TOOLS.map(({ name, description, mutating }) => ({ name, description, ...(mutating ? { mutating: true } : {}) })),
      hint: "Start with snapshot (or open), act on its refs, snapshot again to check. Call browser_list_tools with `names` for parameters.",
    };
  }

  async callTool(conversationId: string, name: string, args: Readonly<Record<string, unknown>>, evidenceDir: string): Promise<BrowserCallResult> {
    if (!TOOLS.has(name)) return { ok: false, code: "UNKNOWN_TOOL", error: `Unknown browser tool "${name}". Call browser_list_tools first.` };
    if (name === "release_lease") return { ok: true, data: { released: this.#leases.release(this.#resource, conversationId) } };
    if (!this.#driver.installed()) return { ok: false, code: "CUA_NOT_INSTALLED", error: "CuaDriver is not installed on the host computer." };
    let url: string | undefined;
    if (name === "open") {
      const checked = validateBrowserUrl(typeof args.url === "string" ? args.url : "");
      if (!checked.ok) return { ok: false, code: "URL_BLOCKED", error: checked.error };
      url = checked.url;
    }
    if (name === "motion" && args.mode !== "reduce" && args.mode !== "default") {
      return { ok: false, code: "INVALID_ARGS", error: 'motion requires mode: "reduce" | "default".' };
    }
    if (name === "pointer" && !(POINTER_ACTIONS as readonly unknown[]).includes(args.action)) {
      const click = args.action === "click" ? " A plain click is the click tool." : "";
      return { ok: false, code: "INVALID_ARGS", error: `pointer requires action: ${POINTER_ACTIONS.map((a) => `"${a}"`).join(" | ")}.${click}` };
    }
    const lease = this.#leases.acquire(this.#resource, conversationId);
    if (!lease.ok) {
      return { ok: false, code: "RESOURCE_BUSY", error: `The browser is in use by another conversation (retry in ~${Math.ceil(lease.retryAfterMs / 1000)}s).` };
    }
    this.#inFlight += 1;
    let result: BrowserCallResult;
    try {
      result = await this.#run(name, args, url, evidenceDir);
    } finally {
      this.#inFlight -= 1;
      this.#keepAlive(evidenceDir);
    }
    if (!result.ok && name === "click" && result.code === "browser_input_trust_unavailable" && args.input_route !== "dom_event") {
      return {
        ...result,
        error: `${result.error ?? "browser_input_trust_unavailable"}\nHint: For custom dropdowns, tabs, or portal overlays, retry browser_call click on the same ref with input_route: "dom_event" instead of switching to computer_call.`,
      };
    }
    if (result.code !== "BROWSER_UNAVAILABLE" || !(await (this.#options.systemDialogOpen ?? (() => this.#systemDialogOpen(evidenceDir)))())) return result;
    // The driver starts no browser while a password dialog of the system is on screen; whose dialog it is is not known.
    this.#options.onSystemDialog?.(conversationId);
    return {
      ok: false,
      code: "SYSTEM_DIALOG_WAITING",
      error: `A system password dialog (a Keychain prompt or similar) is on the host Mac's screen, and the browser cannot start while it is. Your person has been notified; try again once they have answered it. Do not try to type the password.\nThe browser's own error: ${result.error ?? ""}`,
    };
  }

  /**
   * Whether macOS's password dialog (SecurityAgent, this user's) has a window on screen. Only the driver can tell: when
   * it cannot (it is what fails), the browser's own error stands, not a dialog that may be long gone.
   */
  async #systemDialogOpen(evidenceDir: string): Promise<boolean> {
    const { stdout } = await execFileAsync("pgrep", ["-x", "-u", String(process.getuid?.() ?? ""), "SecurityAgent"], { timeout: 2_000 }).catch(() => ({
      stdout: "",
    }));
    for (const pid of stdout
      .split("\n")
      .map(Number)
      .filter((n) => n > 0)) {
      const listed = await this.#call("list_windows", { pid }, evidenceDir).catch(() => undefined);
      if (!listed?.ok) continue;
      const windows = (listed.data as { windows?: { is_on_screen?: boolean }[] } | undefined)?.windows ?? [];
      if (windows.some((w) => w.is_on_screen !== false)) return true;
    }
    return false;
  }

  /** Starts the browser if needed and brings its window to the front, for the person to sign in to sites. */
  async openForLogin(evidenceDir: string): Promise<BrowserStatus> {
    this.#pidsCache = undefined;
    const call: CallState = { launched: false };
    this.#inFlight += 1;
    try {
      let bound = await this.#ensure(evidenceDir, call);
      for (let attempt = 0; ; attempt += 1) {
        const front = await this.#call("bring_to_front", { pid: bound.pid, window_id: bound.windowId }, evidenceDir);
        if (front.ok && (front.data as { activated?: boolean } | undefined)?.activated !== false) return this.status();
        if (broughtUnverified(front)) return this.status();
        if (attempt === 1) {
          throw clientError(`Couldn’t bring the browser to the front: ${front.text.slice(0, 300)}`, `无法将浏览器切到前台：${front.text.slice(0, 300)}`);
        }
        // Another window of it may be its main one now; a browser that went away starts again (once).
        bound = alive(bound.pid) ? await this.#rebind(bound, evidenceDir, call) : await this.#ensure(evidenceDir, call, true);
      }
    } finally {
      this.#inFlight -= 1;
      // The person signs in by hand, maybe for a while: the session must not idle out under them.
      this.#keepAlive(evidenceDir);
    }
  }

  /** Ends the browser's session: the driver closes the browser (the profile stays). */
  async stop(): Promise<void> {
    this.#leases.forceRelease(this.#resource);
    this.#stopKeepAlive();
    this.#bound = undefined;
    this.#hadBrowser = false;
    this.#lastTabs = [];
    this.#forgetTabs();
    this.#pidsCache = undefined;
    await this.#driver.end(this.#session);
  }

  /**
   * Process ids of this browser (short 2s cache avoids spawning `2N × pgrep` on every GUI step). Another person's steps
   * are kept off these ids, so "none" is never cached and a list is reused only while its processes live: a browser
   * that starts or restarts is seen at once.
   */
  async pids(): Promise<number[]> {
    const now = Date.now();
    const cached = this.#pidsCache;
    // Signal 0 only (no ps per process): a browser that just died stays among the ids kept off for 2 s at most.
    if (cached && now - cached.at < 2_000 && cached.pids.every(exists)) return cached.pids;
    let pids: number[];
    try {
      const { stdout } = await execFileAsync("pgrep", ["-f", "--", `--user-data-dir=${this.profileDir}`], { timeout: 2_000 });
      pids = stdout
        .split("\n")
        .map((line) => Number(line.trim()))
        .filter((pid) => pid > 0);
    } catch {
      pids = []; // pgrep exits 1 when nothing matches
    }
    this.#pidsCache = pids.length > 0 ? { at: now, pids } : undefined;
    return pids;
  }

  /** Hides this browser's windows (System Events); always invokes osascript since users can unhide Chrome externally. */
  async hide(): Promise<void> {
    if (process.platform !== "darwin") return;
    // The browser process: the one bound, or (after a restart of Gooko) the one its helpers descend from.
    const pid = this.#bound && alive(this.#bound.pid) ? this.#bound.pid : await this.#browserPid();
    if (!pid) return;
    await execFileAsync("osascript", ["-e", `tell application "System Events" to set visible of (every process whose unix id is ${pid}) to false`], {
      timeout: 3_000,
    }).catch(() => undefined);
  }

  async #browserPid(): Promise<number | undefined> {
    const pids = await this.pids();
    if (pids.length === 0) return undefined;
    const { stdout } = await execFileAsync("ps", ["-o", "pid=,ppid=", "-p", pids.join(",")], { timeout: 2_000 }).catch(() => ({ stdout: "" }));
    const all = new Set(pids);
    return stdout
      .split("\n")
      .map((line) => line.trim().split(/\s+/).map(Number))
      .find(([pid, ppid]) => pid && !all.has(ppid ?? 0))?.[0];
  }

  /** The tool, with the recovery ladder: rebind, or start again in the same session, and the call once more. */
  async #run(name: string, args: Readonly<Record<string, unknown>>, url: string | undefined, evidenceDir: string): Promise<BrowserCallResult> {
    this.#pidsCache = undefined;
    const call: CallState = { launched: false };
    let bound: Bound;
    try {
      bound = await this.#ensure(evidenceDir, call);
    } catch (error) {
      return unavailable(error);
    }
    for (let retried = false; ; retried = true) {
      // Refs and dialogs of the pages before are gone with them.
      if (call.restartedFrom && PAGE_BOUND.has(name)) return this.#restartedRefusal(bound, call);
      const tab = this.#resolveTab(args.tab, call);
      if (!tab) return await this.#unknownTab(String(args.tab), bound, call, evidenceDir);
      const attempt = await this.#perform(name, args, url, bound, tab, evidenceDir);
      if (attempt.result.ok) return this.#withRestart(await this.#afterAction(name, attempt.result, evidenceDir), call);
      const step = retried ? undefined : this.#recovery(name, attempt.failure, bound);
      if (!step) return this.#withRestart(attempt.result, call);
      try {
        bound = step === "relaunch" ? await this.#ensure(evidenceDir, call, true) : await this.#rebind(bound, evidenceDir, call, tab.id);
      } catch (error) {
        return this.#withRestart(unavailable(error), call);
      }
    }
  }

  /** What to do about a failed attempt, or nothing: never an action the driver may have done already. */
  #recovery(name: string, failure: DriverResult | undefined, bound: Bound): "rebind" | "relaunch" | undefined {
    if (!failure) return undefined;
    const code = failure.code ?? "";
    // "… is not a live binding in this session" is the driver's lookup of the target, before it does anything.
    const unbound = /not a live binding/.test(failure.text);
    const refused = failure.refused || /^refused \(/.test(failure.text) || unbound;
    const binding = BINDING_CODES.has(code) || unbound;
    const gone = GONE_CODES.has(code) || !alive(bound.pid);
    const mutating = TOOLS.get(name)?.mutating === true;
    // A timeout or a dropped connection on an action: it may have happened. Said as it is, not replayed.
    if (mutating && !refused) return undefined;
    if (gone) return "relaunch";
    if (binding) return "rebind";
    if (!refused && READS.has(name)) return "rebind";
    return undefined;
  }

  async #perform(
    name: string,
    args: Readonly<Record<string, unknown>>,
    url: string | undefined,
    bound: Bound,
    tab: { readonly id: string | undefined; readonly ref: TabRef | undefined },
    evidenceDir: string,
  ): Promise<{ readonly result: BrowserCallResult; readonly failure?: DriverResult }> {
    const targetId = tab.ref?.targetId ?? bound.targetId;
    const tabId = tab.ref?.tabId;
    const target = { target_id: targetId, tab_id: tabId };
    if (tabId && name !== "motion" && name !== "tabs") {
      await this.#applyReducedMotionOnce(targetId, tabId, evidenceDir);
    }
    const outcome = (r: DriverResult) => ({ result: result(r), ...(r.ok ? {} : { failure: r }) });
    switch (name) {
      case "tabs": {
        let fresh: Bound;
        try {
          fresh = await this.#bind(bound.pid, bound.windowId, evidenceDir);
        } catch (error) {
          const failure: DriverResult = {
            ok: false,
            code: (error instanceof BindError && error.driverCode) || "browser_binding_stale",
            refused: true,
            text: error instanceof Error ? error.message : String(error),
          };
          return { result: { ok: false, code: failure.code, error: failure.text }, failure };
        }
        return { result: { ok: true, data: { tabs: tabList(fresh) } } };
      }
      case "open": {
        const nav = await this.#call("browser_navigate", { ...target, url }, evidenceDir);
        if (!nav.ok || args.snapshot !== true) return outcome(nav);
        return outcome(await this.#call("get_browser_state", { ...target, snapshot_format: "semantic_v2" }, evidenceDir));
      }
      case "snapshot":
      case "screenshot": {
        const pick = (key: string) => (typeof args[key] === "string" ? { [key]: args[key] } : {});
        const screenshot = name === "screenshot" || args.screenshot === true;
        const clip = name === "screenshot" && args.clip && typeof args.clip === "object" ? { screenshot_clip: args.clip } : undefined;
        // JPEG at a screen-sized long edge: a Retina tab is twice that, and the model sees no more of it.
        const image = screenshot ? { screenshot_format: "jpeg", screenshot_quality: 85, ...(clip ?? { max_image_dimension: 1366 }) } : {};
        return outcome(
          await this.#call(
            "get_browser_state",
            {
              ...target,
              snapshot_format: "semantic_v2",
              include_screenshot: screenshot,
              ...image,
              ...pick("query"),
              ...pick("scope_ref"),
              ...pick("continuation"),
            },
            evidenceDir,
          ),
        );
      }
      default: {
        // Only what the tool declares; the target, session and profile are Gooko's.
        const declared = Object.keys(TOOLS.get(name)?.params ?? {}).filter((key) => key !== "tab" && args[key] !== undefined);
        const forwarded = Object.fromEntries(declared.map((key) => [key, args[key]]));
        if (name === "download") return await this.#download({ ...forwarded, ...target }, evidenceDir);
        return outcome(await this.#call(DRIVER_TOOL[name] ?? name, { ...forwarded, ...target }, evidenceDir));
      }
    }
  }

  /**
   * After an action that may open a tab (a `target=_blank` link: the driver calls the click unverifiable and stays on
   * the old tab), a cheap bind shows the tabs as they are now. A new tab, or another one in front, is said and used next.
   */
  async #afterAction(name: string, done: BrowserCallResult, evidenceDir: string): Promise<BrowserCallResult> {
    const before = this.#bound;
    if (!TAB_OPENERS.has(name) || !before || !alive(before.pid)) return done;
    let after: Bound;
    try {
      after = await this.#bind(before.pid, before.windowId, evidenceDir, { keepDefault: true });
    } catch {
      return done;
    }
    const opened = after.tabs.length > before.tabs.length;
    const front = after.tabs[after.activeIndex];
    if (!front || (!opened && after.activeIndex === before.activeIndex)) return done;
    this.#defaultTab = front.tab_id;
    return {
      ...done,
      new_tab: { tab: front.tab_id, title: front.title, url: front.url, opened },
      note: `${opened ? "This opened a new tab" : "Another tab is in front now"}; the next calls without \`tab\` act on it.`,
    };
  }

  /** The person's browser, started on their profile and bound to this session (once at a time). */
  async #ensure(evidenceDir: string, call: CallState, again = false): Promise<Bound> {
    if (!again && this.#bound && alive(this.#bound.pid)) return this.#bound;
    this.#binding ??= this.#start(evidenceDir, call).finally(() => {
      this.#binding = undefined;
    });
    return await this.#binding;
  }

  async #start(evidenceDir: string, call: CallState): Promise<Bound> {
    const previous = this.#hadBrowser ? this.#lastTabs : undefined;
    this.#bound = undefined;
    this.#reducedMotionTabs.clear();
    this.#pidsCache = undefined;
    // A browser on the profile already: this session's (Gooko lost track of it, e.g. it restarted) is bound as it is;
    // one no session owns (left by a driver that restarted) holds the profile, so it is closed first.
    const running = await this.#browserPid();
    if (running !== undefined) {
      const adopted = await this.#adopt(running, evidenceDir).catch(() => undefined);
      if (adopted) return adopted;
      await this.#close(running);
    }
    if (call.launched) {
      throw clientError("The browser was started once in this call already and went away again; try again.", "这次调用已启动过一次浏览器，它又关闭了；请重试");
    }
    call.launched = true;
    let prepared = await this.#prepare(evidenceDir);
    if (!prepared.ok && PROFILE_HELD(prepared.code, prepared.text)) {
      // Something on the profile the driver does not own, which Gooko did not see: end the session (the driver drops
      // what it still counts as its own) and close what is left before the one more try.
      await this.#driver.end(this.#session);
      const left = await this.#browserPid();
      if (left !== undefined) await this.#close(left);
      prepared = await this.#prepare(evidenceDir);
    }
    const pid = (prepared.data as { prepared_pid?: number } | undefined)?.prepared_pid;
    if (!prepared.ok || !pid) {
      throw clientError(`Couldn’t start the browser: ${prepared.text.slice(0, 300)}`, `无法启动浏览器：${prepared.text.slice(0, 300)}`);
    }
    const bound = await this.#waitForWindow(pid, evidenceDir);
    if (previous) call.restartedFrom = previous.map((t) => t.url ?? "").filter((u) => u && u !== "about:blank");
    // Read before it started: its processes are new.
    this.#pidsCache = undefined;
    return bound;
  }

  /** Binds a browser found on the profile, if this session owns it; one whose endpoint it lost is prepared by pid first. */
  async #adopt(pid: number, evidenceDir: string): Promise<Bound | undefined> {
    try {
      return await this.#refreshWindow(pid, evidenceDir);
    } catch (error) {
      if (!(error instanceof BindError) || error.driverCode !== "browser_requires_setup") throw error;
    }
    const prepared = await this.#call("browser_prepare", { pid }, evidenceDir);
    return prepared.ok ? await this.#refreshWindow(pid, evidenceDir) : undefined;
  }

  async #prepare(evidenceDir: string): Promise<DriverResult> {
    if ((await this.pids()).length === 0) markProfileExitedCleanly(this.profileDir);
    return await this.#call("browser_prepare", { allow_launch: true, profile: { mode: "isolated_named", name: this.#profile } }, evidenceDir);
  }

  /** Closes a browser on the profile no session owns: asked to quit, killed if it does not, then marked closed cleanly. */
  async #close(pid: number): Promise<void> {
    const kill = (signal: NodeJS.Signals) => {
      try {
        process.kill(pid, signal);
      } catch {}
    };
    kill("SIGTERM");
    for (let i = 0; i < 50 && alive(pid); i += 1) await sleep(100);
    if (alive(pid)) kill("SIGKILL");
    this.#pidsCache = undefined;
    for (let i = 0; i < 30 && (await this.pids()).length > 0; i += 1) {
      this.#pidsCache = undefined;
      await sleep(100);
    }
    if ((await this.pids()).length === 0) markProfileExitedCleanly(this.profileDir);
  }

  /**
   * A browser that just started shows its window a moment later, and the driver may not correlate it with a page yet:
   * list and bind again with a short backoff, up to BIND_WAIT_MS, before giving up with the driver's last word.
   */
  async #waitForWindow(pid: number, evidenceDir: string, running = false): Promise<Bound> {
    const started = Date.now();
    const limit = this.#options.bindWaitMs ?? BIND_WAIT_MS;
    let last = "no window yet";
    for (let delay = 200; ; delay = Math.min(delay * 2, 2_000)) {
      if (!alive(pid)) throw clientError(`The browser started but quit again (${last})`, `浏览器启动后又退出了（${last}）`);
      try {
        const bound = await this.#refreshWindow(pid, evidenceDir);
        if (bound) return bound;
        // A browser that was running and lists no window, not even a minimized one, had its last window closed: Chrome
        // on macOS keeps running without one, and none comes back by itself.
        if (running) throw new WindowlessError();
        last = "no window yet";
      } catch (error) {
        if (!(error instanceof BindError) || !NOT_READY_CODES.has(error.driverCode ?? "")) throw error;
        last = error.message;
      }
      if (Date.now() - started + delay > limit) break;
      await sleep(delay);
    }
    throw clientError(
      `The browser started, but no window opened that could be connected within ${Math.round(limit / 1000)} s (${last})`,
      `浏览器已启动，但 ${Math.round(limit / 1000)} 秒内没有可连接的窗口（${last}）`,
    );
  }

  /**
   * Binds the running browser again (pages stay). The tab the failed call used is carried over to the new binding
   * when it can be told apart (same url and title, or the same place), so the agent's tab id keeps working. A browser
   * this session does not own any more is closed and started again instead.
   */
  async #rebind(bound: Bound, evidenceDir: string, call: CallState, tabId?: string): Promise<Bound> {
    const old = tabId ? this.#tabRefs.get(tabId) : undefined;
    let fresh: Bound;
    try {
      fresh = await this.#waitForWindow(bound.pid, evidenceDir, true);
    } catch (error) {
      // Gone, not this session's, or without a window: started again (a browser left on the profile is closed first).
      const restart = !alive(bound.pid) || error instanceof WindowlessError || (error instanceof BindError && NOT_OURS_CODES.has(error.driverCode ?? ""));
      if (!restart) throw error;
      return await this.#ensure(evidenceDir, call, true);
    }
    if (tabId && old) {
      const same = (t: Tab) => t.url === old.url && t.title === old.title;
      const matches = fresh.tabs.filter(same);
      const match = matches.length === 1 ? matches[0] : fresh.tabs.length === bound.tabs.length ? fresh.tabs[old.index] : undefined;
      if (match) this.#tabRefs.set(tabId, { ...old, targetId: fresh.targetId, tabId: match.tab_id });
    }
    return fresh;
  }

  async #refreshWindow(pid: number, evidenceDir: string): Promise<Bound | undefined> {
    const windows = await this.#call("list_windows", { pid }, evidenceDir);
    if (!windows.ok) throw new BindError(windows.code, windows.text);
    const ranked = rankBrowserWindows((windows.data as { windows?: ListedWindow[] } | undefined)?.windows);
    let refused: unknown;
    for (const windowId of ranked) {
      try {
        return await this.#bind(pid, windowId, evidenceDir);
      } catch (error) {
        // A window that is not a tab window (a "Restore pages?" bubble): the driver refuses it, try the next one.
        if (!(error instanceof BindError) || !NOT_READY_CODES.has(error.driverCode ?? "")) throw error;
        refused = error;
      }
    }
    if (refused) throw refused;
    return undefined;
  }

  /** Binds a window: a new target and new tab ids each time; the ones handed out before stay valid with their binding. */
  async #bind(pid: number, windowId: number, evidenceDir: string, options: { readonly keepDefault?: boolean } = {}): Promise<Bound> {
    const bind = await this.#call("get_browser_state", { pid, window_id: windowId }, evidenceDir);
    const data = bind.data as { target_id?: string; tabs?: Tab[] } | undefined;
    if (!bind.ok || !data?.target_id) throw new BindError(bind.code, bind.text);
    const previous = this.#bound?.pid === pid ? this.#bound : undefined;
    if (this.#tabsPid !== pid) {
      // Another browser process: tab ids of the one before mean nothing to it.
      this.#forgetTabs();
      this.#tabsPid = pid;
    }
    const tabs = (data.tabs ?? []).filter((t) => typeof t?.tab_id === "string");
    const activeIndex = frontTab(tabs, previous);
    for (const [index, t] of tabs.entries()) this.#tabRefs.set(t.tab_id, { targetId: data.target_id, tabId: t.tab_id, index, url: t.url, title: t.title });
    this.#bound = { pid, windowId, targetId: data.target_id, tabs, activeIndex };
    this.#lastTabs = tabs;
    this.#hadBrowser = true;
    if (!options.keepDefault || !this.#defaultTab || !this.#tabRefs.has(this.#defaultTab)) this.#defaultTab = tabs[activeIndex]?.tab_id;
    return this.#bound;
  }

  #forgetTabs(): void {
    this.#tabRefs.clear();
    this.#tabsPid = undefined;
    this.#defaultTab = undefined;
    this.#reducedMotionTabs.clear();
  }

  /** The tab a call acts on: the one asked for (by any id this browser handed out), else the default one. */
  #resolveTab(requested: unknown, call: CallState): { readonly id: string | undefined; readonly ref: TabRef | undefined } | undefined {
    if (typeof requested === "string" && requested) {
      const ref = this.#tabRefs.get(requested);
      if (ref) return { id: requested, ref };
      // A tab of the browser before it started again: a read or a navigation goes to the new one, with a note.
      if (!call.restartedFrom) return undefined;
    }
    const id = this.#defaultTab;
    return { id, ref: id ? this.#tabRefs.get(id) : undefined };
  }

  async #unknownTab(requested: string, bound: Bound, call: CallState, evidenceDir: string): Promise<BrowserCallResult> {
    let tabs: Bound = bound;
    try {
      tabs = await this.#bind(bound.pid, bound.windowId, evidenceDir, { keepDefault: true });
    } catch {}
    return this.#withRestart(
      {
        ok: false,
        code: "TAB_NOT_FOUND",
        error: `No tab "${requested}" in the browser now: it was closed, or it is from a browser that has since been started again. Use one of these (\`tabs\` lists them again).`,
        data: { tabs: tabList(tabs) },
      },
      call,
    );
  }

  #restartedRefusal(bound: Bound, call: CallState): BrowserCallResult {
    return this.#withRestart(
      {
        ok: false,
        code: "BROWSER_RESTARTED",
        error: "The browser had to be started again, so refs and dialogs from before are gone: open the page (or snapshot it) and act on the new refs.",
        data: { tabs: tabList(bound) },
      },
      call,
    );
  }

  #withRestart(done: BrowserCallResult, call: CallState): BrowserCallResult {
    const urls = call.restartedFrom;
    if (!urls) return done;
    const was = urls.length > 0 ? ` Open before: ${urls.join(", ")}.` : "";
    return {
      ...done,
      restarted: { previous_urls: urls },
      note: [`The browser had closed (idle, or it quit) and was started again; pages open before are gone.${was}`, done.note].filter(Boolean).join(" "),
    };
  }

  /**
   * Keeps the driver's session from idling out (300 s, then it kills the browser) for KEEPALIVE_MS after the last
   * call: `list_windows` on the browser resets its idle clock. Pings never wait for a call, hold the lease, or keep the
   * process alive, and a failed one changes nothing.
   */
  #keepAlive(evidenceDir: string): void {
    if (!this.#bound) return;
    this.#lastDir = evidenceDir;
    this.#keepUntil = Date.now() + (this.#options.keepAliveMs ?? KEEPALIVE_MS);
    if (!this.#keepTimer) this.#schedulePing();
  }

  #schedulePing(): void {
    this.#keepTimer = setTimeout(() => this.#ping(), this.#options.pingEveryMs ?? PING_EVERY_MS);
    this.#keepTimer.unref();
  }

  #ping(): void {
    this.#keepTimer = undefined;
    const bound = this.#bound;
    if (!bound || !alive(bound.pid) || Date.now() >= this.#keepUntil) return;
    // A call in flight keeps the session busy itself.
    if (this.#inFlight === 0 && !this.#binding) {
      void this.#call("list_windows", { pid: bound.pid }, this.#lastDir).catch(() => undefined);
    }
    this.#schedulePing();
  }

  #stopKeepAlive(): void {
    if (this.#keepTimer) clearTimeout(this.#keepTimer);
    this.#keepTimer = undefined;
    this.#keepUntil = 0;
  }

  async #applyReducedMotionOnce(targetId: string, tabId: string, evidenceDir: string): Promise<void> {
    const key = `${targetId}:${tabId}`;
    if (this.#reducedMotionTabs.has(key)) return;
    this.#reducedMotionTabs.add(key);
    // Best-effort reduced motion on isolated driver-owned tabs for steadier snapshots and clicks.
    await this.#call("browser_motion_policy", { target_id: targetId, tab_id: tabId, mode: "reduce" }, evidenceDir).catch(() => undefined);
  }

  /**
   * The file a download saved (src/browser-download.ts), also when the driver did not see it finish: one started in
   * another tab or frame arrives while the driver waits out its own 30 s and refuses. The driver answers before Gooko
   * gives up on it, so a partial file it removes is gone by the time the folder is read.
   */
  async #download(args: Record<string, unknown>, evidenceDir: string): Promise<{ readonly result: BrowserCallResult; readonly failure?: DriverResult }> {
    mkdirSync(evidenceDir, { recursive: true });
    const before = folderNames(evidenceDir);
    const r = await this.#call("browser_download", { ...args, destination_root: evidenceDir }, evidenceDir, DOWNLOAD_WAIT_MS);
    const files = await collectDownloads(evidenceDir, before, r.ok ? 0 : 1_000);
    if (files.length === 0) return { result: result(r), ...(r.ok ? {} : { failure: r }) };
    const note = r.ok ? {} : { note: "The browser did not confirm the download (it started in another tab or frame), but this file arrived." };
    return { result: { ok: true, data: { status: "completed", files, ...note } } };
  }

  #call(tool: string, args: Record<string, unknown>, evidenceDir: string, timeoutMs?: number): Promise<DriverResult> {
    return this.#driver.call(this.#session, tool, args, evidenceDir, timeoutMs);
  }
}

/** The tab in front: as the driver says, else a new one at the end, else the one in front before, else the first. */
function frontTab(tabs: readonly Tab[], previous: Bound | undefined): number {
  const active = tabs.findIndex((t) => t.active === true);
  if (active >= 0) return active;
  if (previous && tabs.length > previous.tabs.length) return tabs.length - 1;
  if (previous && previous.activeIndex < tabs.length) return previous.activeIndex;
  return 0;
}

function tabList(bound: Bound) {
  return bound.tabs.map((t, i) => ({ tab: t.tab_id, title: t.title, url: t.url, active: i === bound.activeIndex }));
}

function unavailable(error: unknown): BrowserCallResult {
  return { ok: false, code: "BROWSER_UNAVAILABLE", error: error instanceof Error ? error.message : String(error) };
}

function result(r: DriverResult): BrowserCallResult {
  if (!r.ok) {
    // The driver's code and its next step stay in the text, for the agent to act on.
    const hint = r.hint && !r.text.includes(r.hint) ? `\nNext: ${r.hint}` : "";
    return { ok: false, code: r.code ?? "DRIVER_ERROR", error: `${r.text}${hint}`.slice(0, 2_000) };
  }
  return { ok: true, data: r.data ?? r.text, ...(r.imagePath ? { imagePath: r.imagePath, mimeType: r.mimeType ?? "image/png" } : {}) };
}
