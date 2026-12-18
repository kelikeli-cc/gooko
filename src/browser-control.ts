// A person's managed browser, run by cua-driver (cua.ai/docs/cua-driver/guides/browsers): a driver-owned isolated
// Chrome on the person's own named profile (logins kept across runs), driven over CDP in the background without
// raising it. One cua-driver session per person (`browser:<userId>`) owns it; it ends with that session (idle five
// minutes), and the next call starts it again on the same profile. Conversations of the person take it in turn
// (lease `browser:<userId>`).
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { writeFileAtomic } from "./atomic-write.ts";
import { collectDownloads, folderNames } from "./browser-download.ts";
import { validateBrowserUrl } from "./browser-urls.ts";
import { clientError } from "./client-errors.ts";
import type { LeaseInfo, LeaseManager, ResourceName } from "./lease.ts";

const execFileAsync = promisify(execFile);

export interface BrowserToolDef {
  readonly name: string;
  readonly description: string;
  readonly mutating?: boolean;
  readonly params: Readonly<Record<string, string>>;
}

const TAB = { tab: "string (optional tab id from tabs; default: the active tab)" };

export const BROWSER_TOOLS: readonly BrowserToolDef[] = [
  { name: "tabs", description: "List the browser's tabs (tab id, title, url, active).", params: {} },
  {
    name: "open",
    description: "Navigate a tab to an http(s) URL; `snapshot: true` reads the page in the same call.",
    mutating: true,
    params: { url: "string (required, http/https)", snapshot: "boolean", ...TAB },
  },
  {
    name: "snapshot",
    description:
      "Read the page as a semantic outline with action refs (`p1:7`) for click/type/pointer/select and content refs; refs die on the next snapshot or navigation. Narrow with `query` or `scope_ref`; follow `continuation` for more. `screenshot: true` adds an image.",
    params: { query: "string", scope_ref: "string", continuation: "string", screenshot: "boolean", ...TAB },
  },
  {
    name: "screenshot",
    description: "A screenshot of the tab, returned as an image (long edge at most 1366 px). `clip` shows only that region of the viewport, at full detail.",
    params: { clip: "{ x, y, width, height } (optional, viewport CSS pixels from the top-left)", ...TAB },
  },
  {
    name: "click",
    description:
      'Click an action ref from the latest snapshot (trusted input by default, in the background). Pass input_route: "dom_event" when a custom dropdown, tab, or portal overlay fails with browser_input_trust_unavailable.',
    mutating: true,
    params: { ref: "string (required)", input_route: '"trusted" | "dom_event"', ...TAB },
  },
  {
    name: "type",
    description: "Type into an editable ref; `replace: true` sets the field instead of appending. A trailing newline presses Enter on a single-line input.",
    mutating: true,
    params: { ref: "string (required)", text: "string (required)", replace: "boolean", mode: '"insert_text" | "keystrokes"', ...TAB },
  },
  {
    name: "pointer",
    description: "hover, right_click, double_click, scroll (delta_x/delta_y) or drag (destination_ref) on a ref.",
    mutating: true,
    params: {
      action: '"hover" | "right_click" | "double_click" | "scroll" | "drag" (required)',
      ref: "string",
      delta_x: "number",
      delta_y: "number",
      destination_ref: "string",
      ...TAB,
    },
  },
  {
    name: "select",
    description: "Choose an option of a <select> ref by value or label.",
    mutating: true,
    params: { ref: "string (required)", value: "string", label: "string", ...TAB },
  },
  {
    name: "dialog",
    description: "inspect a JavaScript dialog, then accept or dismiss it by dialog_id.",
    mutating: true,
    params: { action: '"inspect" | "accept" | "dismiss" (required)', dialog_id: "string", prompt_text: "string", ...TAB },
  },
  {
    name: "upload",
    description: "Set files (absolute paths) on an upload ref.",
    mutating: true,
    params: { ref: "string (required)", files: "string[] (required)", ...TAB },
  },
  {
    name: "download",
    description: "Download what a ref links to into this conversation's folder; returns the saved file's path.",
    mutating: true,
    params: { ref: "string (required)", ...TAB },
  },
  {
    name: "motion",
    description: "Set prefers-reduced-motion media emulation on a tab (`reduce` is applied automatically on attach; pass `default` to test animations).",
    mutating: true,
    params: { mode: '"reduce" | "default" (required)', ...TAB },
  },
  { name: "release_lease", description: "Release this conversation's browser lease early when done.", params: {} },
];

const TOOLS = new Map(BROWSER_TOOLS.map((t) => [t.name, t]));

/** cua-driver gives a download 30 s; its own answer (and its cleanup of a partial file) comes before this. */
const DOWNLOAD_WAIT_MS = 45_000;

/** The agent's tool names over cua-driver's typed browser tools. */
const DRIVER_TOOL: Readonly<Record<string, string>> = {
  click: "browser_click",
  type: "browser_type",
  pointer: "browser_pointer",
  select: "browser_select",
  dialog: "browser_dialog",
  upload: "browser_set_input_files",
  motion: "browser_motion_policy",
};

/** A cua-driver call in a session (src/computer-control.ts driverCall). */
export interface DriverResult {
  readonly ok: boolean;
  readonly code?: string;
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
  readonly running: boolean;
  readonly profileDir: string;
  readonly tabCount: number;
  readonly lease?: LeaseInfo;
  readonly error?: string;
}

export interface BrowserCallResult {
  readonly ok: boolean;
  readonly code?: string;
  readonly error?: string;
  readonly data?: unknown;
  readonly imagePath?: string;
  readonly mimeType?: "image/png" | "image/jpeg";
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
  tabs: Tab[];
}

interface ListedWindow {
  readonly window_id?: number;
  readonly layer?: number;
  readonly is_on_screen?: boolean;
  readonly title?: string;
  readonly z_index?: number | null;
  readonly bounds?: { readonly width?: number; readonly height?: number };
}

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

/**
 * Marks a profile Chrome is not running on as closed cleanly. A profile left "Crashed" (the browser was killed) opens
 * a "Restore pages?" bubble window on launch, which the driver may pick instead of the browser's own window.
 */
export function markProfileExitedCleanly(profileDir: string): void {
  const path = join(profileDir, "Default", "Preferences");
  try {
    const prefs = JSON.parse(readFileSync(path, "utf8")) as { profile?: Record<string, unknown> };
    if (!prefs.profile || typeof prefs.profile !== "object") return;
    if (prefs.profile.exit_type === "Normal" && prefs.profile.exited_cleanly !== false) return;
    prefs.profile.exit_type = "Normal";
    prefs.profile.exited_cleanly = true;
    writeFileAtomic(path, JSON.stringify(prefs));
  } catch {
    // No profile yet, or Preferences Chrome itself will rewrite: nothing to fix.
  }
}

/** Where cua-driver keeps a named isolated profile. */
/** The Chrome the dedicated browser runs. */
export const CHROME_APP = "/Applications/Google Chrome.app";

export const cuaProfileDir = (name: string) => join(homedir(), "Library", "Application Support", "CuaDriver", "BrowserProfiles", name);

/** A binding the driver no longer honours: start over (prepare, bind) once. */
const STALE =
  /not a live binding|browser_binding_stale|browser_requires_setup|browser_endpoint_owner_mismatch|session_ended|browser_wrong_target_refused|browser_tab/;

export interface BrowserOptions {
  /** A password dialog of the system holds the browser: its person is told (once in a while, src/gooko/browsers.ts). */
  readonly onSystemDialog?: (conversationId: string) => void;
  /** Whether one is on screen now (tests). */
  readonly systemDialogOpen?: () => Promise<boolean>;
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
    return cuaProfileDir(this.#profile);
  }

  status(): BrowserStatus {
    const running = this.#bound !== undefined && alive(this.#bound.pid);
    return {
      available: this.#driver.installed() && existsSync(CHROME_APP),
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
    if (!this.#driver.installed()) return { ok: false, code: "CUA_NOT_INSTALLED", error: "CuaDriver is not installed on the host Mac." };
    let url: string | undefined;
    if (name === "open") {
      const checked = validateBrowserUrl(typeof args.url === "string" ? args.url : "");
      if (!checked.ok) return { ok: false, code: "URL_BLOCKED", error: checked.error };
      url = checked.url;
    }
    if (name === "motion" && args.mode !== "reduce" && args.mode !== "default") {
      return { ok: false, code: "INVALID_ARGS", error: 'motion requires mode: "reduce" | "default".' };
    }
    const lease = this.#leases.acquire(this.#resource, conversationId);
    if (!lease.ok) {
      return { ok: false, code: "RESOURCE_BUSY", error: `The browser is in use by another conversation (retry in ~${Math.ceil(lease.retryAfterMs / 1000)}s).` };
    }
    let result = await this.#run(name, args, url, evidenceDir);
    if (!result.ok && STALE.test(`${result.code ?? ""} ${result.error ?? ""}`)) {
      // The browser closed (the session idled out) or the window changed: end the stale session cleanly before starting over.
      await this.#resetSession();
      result = await this.#run(name, args, url, evidenceDir);
    }
    if (!result.ok && name === "click" && result.code === "browser_input_trust_unavailable" && args.input_route !== "dom_event") {
      return {
        ...result,
        error: `${result.error ?? "browser_input_trust_unavailable"}\nHint: For custom dropdowns, tabs, or portal overlays, retry browser_call click on the same ref with input_route: "dom_event" instead of switching to computer_call.`,
      };
    }
    if (result.code !== "BROWSER_UNAVAILABLE" || !(await (this.#options.systemDialogOpen ?? (() => this.#systemDialogOpen(evidenceDir)))())) return result;
    // Chrome reads its keys from the Keychain as it starts: a password dialog on screen holds it until someone answers.
    this.#options.onSystemDialog?.(conversationId);
    return {
      ok: false,
      code: "SYSTEM_DIALOG_WAITING",
      error:
        "A system password dialog (Keychain) is open on the host Mac and holds the browser. Your person has been notified; try again once they have answered it. Do not try to type the password.",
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
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const bound = await this.#ensure(evidenceDir);
      const front = await this.#call("bring_to_front", { pid: bound.pid, window_id: bound.windowId }, evidenceDir);
      if (front.ok && (front.data as { activated?: boolean } | undefined)?.activated !== false) return this.status();
      // If Chrome is still alive (e.g. a different/new window is now primary), re-pick its window before relaunching.
      if (alive(bound.pid)) {
        const refreshed = await this.#refreshWindow(bound.pid, evidenceDir);
        if (refreshed) {
          const retryFront = await this.#call("bring_to_front", { pid: refreshed.pid, window_id: refreshed.windowId }, evidenceDir);
          if (retryFront.ok && (retryFront.data as { activated?: boolean } | undefined)?.activated !== false) return this.status();
        }
      }
      if (attempt === 1) {
        throw clientError(`Couldn’t bring the browser to the front: ${front.text.slice(0, 300)}`, `无法将浏览器切到前台：${front.text.slice(0, 300)}`);
      }
      await this.#resetSession();
    }
    return this.status();
  }

  /** Ends the browser's session: the driver closes the browser (the profile stays). */
  async stop(): Promise<void> {
    this.#leases.forceRelease(this.#resource);
    await this.#resetSession();
  }

  async #resetSession(): Promise<void> {
    this.#bound = undefined;
    this.#reducedMotionTabs.clear();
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
    if (cached && now - cached.at < 2_000 && cached.pids.every(alive)) return cached.pids;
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

  async #run(name: string, args: Readonly<Record<string, unknown>>, url: string | undefined, evidenceDir: string): Promise<BrowserCallResult> {
    this.#pidsCache = undefined;
    let bound: Bound;
    try {
      bound = await this.#ensure(evidenceDir);
    } catch (error) {
      return { ok: false, code: "BROWSER_UNAVAILABLE", error: error instanceof Error ? error.message : String(error) };
    }
    const tabId = this.#tab(bound, args.tab);
    const target = { target_id: bound.targetId, tab_id: tabId };
    if (tabId && name !== "motion" && name !== "tabs") {
      await this.#applyReducedMotionOnce(bound.targetId, tabId, evidenceDir);
    }
    switch (name) {
      case "tabs": {
        let fresh: Bound;
        try {
          fresh = await this.#bind(bound.pid, bound.windowId, evidenceDir);
        } catch (error) {
          return { ok: false, code: "browser_binding_stale", error: error instanceof Error ? error.message : String(error) };
        }
        return { ok: true, data: { tabs: fresh.tabs.map((t) => ({ tab: t.tab_id, title: t.title, url: t.url, active: t.active === true })) } };
      }
      case "open": {
        const nav = await this.#call("browser_navigate", { ...target, url }, evidenceDir);
        if (!nav.ok || args.snapshot !== true) return result(nav);
        return result(await this.#call("get_browser_state", { ...target, snapshot_format: "semantic_v2" }, evidenceDir));
      }
      case "snapshot":
      case "screenshot": {
        const pick = (key: string) => (typeof args[key] === "string" ? { [key]: args[key] } : {});
        const screenshot = name === "screenshot" || args.screenshot === true;
        const clip = name === "screenshot" && args.clip && typeof args.clip === "object" ? { screenshot_clip: args.clip } : undefined;
        // JPEG at a screen-sized long edge: a Retina tab is twice that, and the model sees no more of it.
        const image = screenshot ? { screenshot_format: "jpeg", screenshot_quality: 85, ...(clip ?? { max_image_dimension: 1366 }) } : {};
        return result(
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
        return result(await this.#call(DRIVER_TOOL[name] ?? name, { ...forwarded, ...target }, evidenceDir));
      }
    }
  }

  /** The person's browser, started on their profile and bound to this session (once at a time). */
  async #ensure(evidenceDir: string): Promise<Bound> {
    if (this.#bound && alive(this.#bound.pid)) return this.#bound;
    this.#binding ??= (async () => {
      this.#reducedMotionTabs.clear();
      const prepare = async () => {
        if ((await this.pids()).length === 0) markProfileExitedCleanly(this.profileDir);
        return await this.#call("browser_prepare", { allow_launch: true, profile: { mode: "isolated_named", name: this.#profile } }, evidenceDir);
      };
      let prepared = await prepare();
      let pid = (prepared.data as { prepared_pid?: number } | undefined)?.prepared_pid;
      // If a leftover Chrome holds this profile's SingletonLock, a fresh launch hands off and exits immediately
      // (`browser process <pid> arguments are unavailable`). End the session / close the orphan and retry once.
      if ((!prepared.ok || !pid) && STALE.test(`${prepared.code ?? ""} ${prepared.text}`)) {
        await this.#driver.end(this.#session);
        const orphanPid = await this.#browserPid();
        if (orphanPid && alive(orphanPid)) {
          try {
            process.kill(orphanPid, "SIGTERM");
          } catch {}
          for (let i = 0; i < 15 && alive(orphanPid); i += 1) await new Promise((r) => setTimeout(r, 100));
        }
        prepared = await prepare();
        pid = (prepared.data as { prepared_pid?: number } | undefined)?.prepared_pid;
      }
      if (!prepared.ok || !pid) {
        throw clientError(`Couldn’t start the browser: ${prepared.text.slice(0, 300)}`, `无法启动浏览器：${prepared.text.slice(0, 300)}`);
      }
      const bound = await this.#refreshWindow(pid, evidenceDir);
      if (!bound) throw clientError("The browser started, but no window opened", "浏览器已启动，但没有打开窗口");
      // Read before it started: its processes are new.
      this.#pidsCache = undefined;
      return bound;
    })().finally(() => {
      this.#binding = undefined;
    });
    return await this.#binding;
  }

  async #refreshWindow(pid: number, evidenceDir: string): Promise<Bound | undefined> {
    const windows = await this.#call("list_windows", { pid }, evidenceDir);
    const ranked = rankBrowserWindows((windows.data as { windows?: ListedWindow[] } | undefined)?.windows);
    for (const [i, windowId] of ranked.entries()) {
      try {
        return await this.#bind(pid, windowId, evidenceDir);
      } catch (error) {
        // A window that is not a tab window (a "Restore pages?" bubble): the driver refuses it, try the next one.
        if (i === ranked.length - 1 || !String(error).includes("browser_wrong_target_refused")) throw error;
      }
    }
    return undefined;
  }

  async #bind(pid: number, windowId: number, evidenceDir: string): Promise<Bound> {
    const bind = await this.#call("get_browser_state", { pid, window_id: windowId }, evidenceDir);
    const data = bind.data as { target_id?: string; tabs?: Tab[] } | undefined;
    if (!bind.ok || !data?.target_id) {
      throw clientError(`Couldn’t connect to the browser: ${bind.text.slice(0, 300)}`, `无法连接到浏览器：${bind.text.slice(0, 300)}`);
    }
    if (this.#bound && this.#bound.targetId !== data.target_id) this.#reducedMotionTabs.clear();
    this.#bound = { pid, windowId, targetId: data.target_id, tabs: data.tabs ?? [] };
    return this.#bound;
  }

  async #applyReducedMotionOnce(targetId: string, tabId: string, evidenceDir: string): Promise<void> {
    const key = `${targetId}:${tabId}`;
    if (this.#reducedMotionTabs.has(key)) return;
    this.#reducedMotionTabs.add(key);
    // Best-effort reduced motion on isolated driver-owned tabs for steadier snapshots and clicks.
    await this.#call("browser_motion_policy", { target_id: targetId, tab_id: tabId, mode: "reduce" }, evidenceDir).catch(() => undefined);
  }

  #tab(bound: Bound, requested: unknown): string | undefined {
    if (typeof requested === "string" && requested) return requested;
    return (bound.tabs.find((t) => t.active === true) ?? bound.tabs[0])?.tab_id;
  }

  /**
   * The file a download saved (src/browser-download.ts), also when the driver did not see it finish: one started in
   * another tab or frame arrives while the driver waits out its own 30 s and refuses. The driver answers before Gooko
   * gives up on it, so a partial file it removes is gone by the time the folder is read.
   */
  async #download(args: Record<string, unknown>, evidenceDir: string): Promise<BrowserCallResult> {
    mkdirSync(evidenceDir, { recursive: true });
    const before = folderNames(evidenceDir);
    const r = await this.#call("browser_download", { ...args, destination_root: evidenceDir }, evidenceDir, DOWNLOAD_WAIT_MS);
    const files = await collectDownloads(evidenceDir, before, r.ok ? 0 : 1_000);
    if (files.length === 0) return result(r);
    const note = r.ok ? {} : { note: "The browser did not confirm the download (it started in another tab or frame), but this file arrived." };
    return { ok: true, data: { status: "completed", files, ...note } };
  }

  #call(tool: string, args: Record<string, unknown>, evidenceDir: string, timeoutMs?: number): Promise<DriverResult> {
    return this.#driver.call(this.#session, tool, args, evidenceDir, timeoutMs);
  }
}

function result(r: DriverResult): BrowserCallResult {
  if (!r.ok) return { ok: false, code: r.code ?? "DRIVER_ERROR", error: r.text.slice(0, 2_000) };
  return { ok: true, data: r.data ?? r.text, ...(r.imagePath ? { imagePath: r.imagePath, mimeType: r.mimeType ?? "image/png" } : {}) };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
