// Persists and validates BrowserWindow geometry, theme choice, this Mac's notification choices and the desktop release
// skipped in the update banner across restarts.
// Pure helpers (`parseWindowState`, `resolveWindowBounds`) are decoupled from Electron so unit tests run directly in Node.
import fs from "node:fs";
import path from "node:path";

export const DEFAULT_WIDTH = 1280;
export const DEFAULT_HEIGHT = 840;
export const MIN_WIDTH = 880;
export const MIN_HEIGHT = 560;
const THEMES: ReadonlySet<string> = new Set(["system", "light", "dark"]);

export type ThemeChoice = "system" | "light" | "dark";

/** What `window-state.json` keeps: the window's frame, and this Mac's choices (appearance, language, notifications). */
export interface WindowState {
  width?: number;
  height?: number;
  x?: number;
  y?: number;
  maximized?: boolean;
  theme?: ThemeChoice;
  language?: string;
  notifications?: boolean;
  /** The desktop release ("version-build") the person skipped: not offered again until a newer one. */
  dismissedUpdate?: string;
  /** What the page kept under its old `file://` address is copied to the new one (page-storage.ts). */
  pageStorageMoved?: boolean;
  /** Whether the person's agents may work on this computer, for the pairing it was chosen for; `on: false` until the server knows. */
  machine?: { readonly deviceId: string; readonly on: boolean };
}

/** A display's usable area, or a window's frame. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** An attached display (Electron's `Display`), or just its work area. */
type DisplayLike = { readonly workArea?: Rect | null } | Rect | null | undefined;

const isTheme = (value: unknown): value is ThemeChoice => typeof value === "string" && THEMES.has(value);
const LANG_TAG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
/** A release key as the updater writes it: a semver version, "-", the build number. */
const RELEASE_KEY = /^[0-9A-Za-z.+-]{1,80}-\d{1,9}$/;

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function parseWindowState(input: unknown): WindowState {
  if (!input || typeof input !== "object") return {};
  const raw: Readonly<Record<string, unknown>> = { ...input };
  const width = finiteNumber(raw.width);
  const height = finiteNumber(raw.height);
  const x = finiteNumber(raw.x);
  const y = finiteNumber(raw.y);
  const maximized = typeof raw.maximized === "boolean" ? raw.maximized : undefined;
  const theme = isTheme(raw.theme) ? raw.theme : undefined;
  const language = typeof raw.language === "string" && LANG_TAG.test(raw.language) ? raw.language : undefined;
  const notifications = typeof raw.notifications === "boolean" ? raw.notifications : undefined;
  const dismissedUpdate = typeof raw.dismissedUpdate === "string" && RELEASE_KEY.test(raw.dismissedUpdate) ? raw.dismissedUpdate : undefined;
  const machine = raw.machine && typeof raw.machine === "object" ? (raw.machine as Record<string, unknown>) : {};
  return {
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(x !== undefined ? { x } : {}),
    ...(y !== undefined ? { y } : {}),
    ...(maximized !== undefined ? { maximized } : {}),
    ...(theme !== undefined ? { theme } : {}),
    ...(language !== undefined ? { language } : {}),
    ...(notifications !== undefined ? { notifications } : {}),
    ...(dismissedUpdate !== undefined ? { dismissedUpdate } : {}),
    ...(raw.pageStorageMoved === true ? { pageStorageMoved: true } : {}),
    ...(typeof machine.deviceId === "string" && typeof machine.on === "boolean" ? { machine: { deviceId: machine.deviceId, on: machine.on } } : {}),
  };
}

function overlapArea(a: Rect, b: Rect): { width: number; height: number } {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return { width: Math.max(0, w), height: Math.max(0, h) };
}

/** A display's work area, or what was given when it has none of its own. */
const areaOf = (display: DisplayLike): Partial<Rect> | null | undefined =>
  display && "workArea" in display && display.workArea != null ? display.workArea : (display as Partial<Rect> | null | undefined);

const isUsableArea = (area: Partial<Rect> | null | undefined): area is Rect =>
  Boolean(area) && Number.isFinite(area?.x) && Number.isFinite(area?.y) && (area?.width ?? 0) > 0 && (area?.height ?? 0) > 0;

/**
 * Resolves safe initial BrowserWindow bounds against current displays.
 * Falls back to centered defaults when no saved coordinates overlap an attached display's workArea.
 */
export function resolveWindowBounds(
  saved: unknown,
  displays: readonly DisplayLike[] = [],
  primaryWorkArea?: Rect | null,
): { width: number; height: number; x?: number; y?: number } {
  const safe = parseWindowState(saved);
  let width = Math.max(MIN_WIDTH, Math.round(safe.width ?? DEFAULT_WIDTH));
  let height = Math.max(MIN_HEIGHT, Math.round(safe.height ?? DEFAULT_HEIGHT));

  const areas: Rect[] = Array.isArray(displays) ? displays.map(areaOf).filter(isUsableArea) : [];
  const fallbackArea = primaryWorkArea && primaryWorkArea.width > 0 && primaryWorkArea.height > 0 ? primaryWorkArea : areas[0];

  if (safe.x !== undefined && safe.y !== undefined && areas.length > 0) {
    const rect = { x: Math.round(safe.x), y: Math.round(safe.y), width, height };
    let bestArea: Rect | undefined;
    let bestScore = 0;
    for (const area of areas) {
      const ov = overlapArea(rect, area);
      const minW = Math.min(width, 160);
      const minH = Math.min(height, 80);
      if (ov.width >= minW && ov.height >= minH && rect.y >= area.y - 20) {
        const score = ov.width * ov.height;
        if (score > bestScore) {
          bestScore = score;
          bestArea = area;
        }
      }
    }
    if (bestArea) {
      width = Math.min(width, Math.max(MIN_WIDTH, bestArea.width));
      height = Math.min(height, Math.max(MIN_HEIGHT, bestArea.height));
      if (bestArea.width < MIN_WIDTH) width = bestArea.width;
      if (bestArea.height < MIN_HEIGHT) height = bestArea.height;
      const y = Math.max(bestArea.y, Math.min(rect.y, bestArea.y + bestArea.height - Math.min(height, 80)));
      return { width, height, x: rect.x, y };
    }
  }

  if (fallbackArea) {
    width = Math.min(width, fallbackArea.width);
    height = Math.min(height, fallbackArea.height);
  }
  return { width, height };
}

/**
 * The window state after a geometry change. A zoomed or full-screen window keeps the frame recorded before it grew:
 * on macOS `getNormalBounds()` does not follow a frame the user dragged, it returns the one the window was created with.
 */
export function nextWindowState(state: WindowState, win: { isFullScreen(): boolean; isMaximized(): boolean; getBounds(): Rect }): WindowState {
  if (win.isFullScreen()) return state;
  if (win.isMaximized()) return { ...state, maximized: true };
  const { x, y, width, height } = win.getBounds();
  return { ...state, x, y, width, height, maximized: false };
}

export function loadWindowState(filePath: string): WindowState {
  try {
    const text = fs.readFileSync(filePath, "utf8");
    return parseWindowState(JSON.parse(text));
  } catch {
    return {};
  }
}

export function saveWindowState(filePath: string, state: unknown): void {
  try {
    const clean = parseWindowState(state);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp.${process.pid}.${Date.now().toString(36)}`;
    fs.writeFileSync(tmp, JSON.stringify(clean), { mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch {
    // Never break window close/quit on non-critical UI state persistence failures.
  }
}

const SAVE_AFTER_MS = 400;

/** What `window-state.json` keeps while the app runs, written a moment after it changed (or at once, with `flush`). */
export function createKeptWindowState(
  getFilePath: () => string,
  getWindow: () => (Parameters<typeof nextWindowState>[1] & { isDestroyed(): boolean }) | null | undefined,
) {
  let state: WindowState = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frameMoved = false;
  const flush = () => {
    clearTimeout(timer);
    const win = getWindow();
    if (frameMoved && win && !win.isDestroyed()) state = nextWindowState(state, win);
    frameMoved = false;
    saveWindowState(getFilePath(), state);
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(flush, SAVE_AFTER_MS);
    timer.unref?.();
  };
  return {
    get: () => state,
    load: () => {
      state = loadWindowState(getFilePath());
      return state;
    },
    /** Keeps a choice of this Mac's (theme, notifications, quiet hours) for the next start. */
    remember: (patch: Partial<WindowState>) => {
      state = { ...state, ...patch };
      schedule();
    },
    /** The window's frame is read when it is written: the animated macOS zoom resizes through frames that are not zoomed yet. */
    frameChanged: () => {
      frameMoved = true;
      schedule();
    },
    flush,
  };
}
