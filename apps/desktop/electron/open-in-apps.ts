// The apps the conversation header offers to open a session's folder in, and which of them this Mac has. One table
// serves both: an app is found and launched by the same bundle identifier, through Launch Services, so an app the menu
// lists is one `open -b` can open.

/** An app of the "Open in" menu. `system` apps ship with macOS and are listed without asking. */
interface OpenInApp {
  readonly key: OpenInAppKey;
  readonly name: string;
  readonly bundleId: string;
  /** An editor or IDE opens the folder as a project; a terminal opens a shell in it. The window picks its icon by it. */
  readonly kind: OpenInAppKind;
  readonly system?: boolean;
}

export type OpenInAppKind = "editor" | "terminal";

export type OpenInAppKey =
  | "cursor"
  | "vscode"
  | "vscode-insiders"
  | "windsurf"
  | "zed"
  | "sublime-text"
  | "nova"
  | "xcode"
  | "intellij-idea"
  | "intellij-idea-ce"
  | "webstorm"
  | "pycharm"
  | "pycharm-ce"
  | "goland"
  | "rustrover"
  | "android-studio"
  | "iterm2"
  | "ghostty"
  | "warp"
  | "kitty"
  | "wezterm"
  | "alacritty"
  | "terminal";

/** What the window gets for each app it may list, in menu order. */
export interface OpenInAppInfo {
  readonly key: OpenInAppKey;
  readonly name: string;
  readonly kind: OpenInAppKind;
}

/** Editors first, then terminals; Terminal, which every Mac has, last. */
export const OPEN_IN_APPS: readonly OpenInApp[] = [
  { key: "cursor", name: "Cursor", bundleId: "com.todesktop.230313mzl4w4u92", kind: "editor" },
  { key: "vscode", name: "VS Code", bundleId: "com.microsoft.VSCode", kind: "editor" },
  { key: "vscode-insiders", name: "VS Code Insiders", bundleId: "com.microsoft.VSCodeInsiders", kind: "editor" },
  { key: "windsurf", name: "Windsurf", bundleId: "com.exafunction.windsurf", kind: "editor" },
  { key: "zed", name: "Zed", bundleId: "dev.zed.Zed", kind: "editor" },
  { key: "sublime-text", name: "Sublime Text", bundleId: "com.sublimetext.4", kind: "editor" },
  { key: "nova", name: "Nova", bundleId: "com.panic.Nova", kind: "editor" },
  { key: "xcode", name: "Xcode", bundleId: "com.apple.dt.Xcode", kind: "editor" },
  { key: "intellij-idea", name: "IntelliJ IDEA", bundleId: "com.jetbrains.intellij", kind: "editor" },
  { key: "intellij-idea-ce", name: "IntelliJ IDEA CE", bundleId: "com.jetbrains.intellij.ce", kind: "editor" },
  { key: "webstorm", name: "WebStorm", bundleId: "com.jetbrains.WebStorm", kind: "editor" },
  { key: "pycharm", name: "PyCharm", bundleId: "com.jetbrains.pycharm", kind: "editor" },
  { key: "pycharm-ce", name: "PyCharm CE", bundleId: "com.jetbrains.pycharm.ce", kind: "editor" },
  { key: "goland", name: "GoLand", bundleId: "com.jetbrains.goland", kind: "editor" },
  { key: "rustrover", name: "RustRover", bundleId: "com.jetbrains.rustrover", kind: "editor" },
  { key: "android-studio", name: "Android Studio", bundleId: "com.google.android.studio", kind: "editor" },
  { key: "iterm2", name: "iTerm2", bundleId: "com.googlecode.iterm2", kind: "terminal" },
  { key: "ghostty", name: "Ghostty", bundleId: "com.mitchellh.ghostty", kind: "terminal" },
  { key: "warp", name: "Warp", bundleId: "dev.warp.Warp-Stable", kind: "terminal" },
  { key: "kitty", name: "kitty", bundleId: "net.kovidgoyal.kitty", kind: "terminal" },
  { key: "wezterm", name: "WezTerm", bundleId: "com.github.wez.wezterm", kind: "terminal" },
  { key: "alacritty", name: "Alacritty", bundleId: "org.alacritty", kind: "terminal" },
  { key: "terminal", name: "Terminal", bundleId: "com.apple.Terminal", kind: "terminal", system: true },
];

/** The bundle identifier `gooko:openInApp` launches for a key from the window, if the key is one of the table's. */
export function openInAppBundleId(key: unknown): string | undefined {
  return OPEN_IN_APPS.find((app) => app.key === key)?.bundleId;
}

/**
 * Asks Launch Services, through AppKit's `NSWorkspace.URLForApplicationWithBundleIdentifier`, which of the bundle
 * identifiers given as arguments name an app on this Mac, and prints those, one per line. It reads the Launch Services
 * database only: nothing is launched, and Spotlight plays no part.
 */
export const INSTALLED_APPS_SCRIPT = `function run(argv) {
  ObjC.import("AppKit");
  var workspace = $.NSWorkspace.sharedWorkspace;
  return argv.filter(function (id) {
    var url = workspace.URLForApplicationWithBundleIdentifier(id);
    return url && !url.isNil();
  }).join("\\n");
}`;

/** The arguments of `/usr/bin/osascript` that run `INSTALLED_APPS_SCRIPT` for the apps that are looked up. */
export function installedAppsArgs(bundleIds = OPEN_IN_APPS.filter((app) => !app.system).map((app) => app.bundleId)): string[] {
  return ["-l", "JavaScript", "-e", INSTALLED_APPS_SCRIPT, ...bundleIds];
}

/** The bundle identifiers the script printed, one per line; none when it could not run. */
export function printedBundleIds(printed: string | undefined): Set<string> {
  return new Set((printed ?? "").split("\n").map((line) => line.trim()));
}

/** The table's apps to list, in its order, given what the script printed; `undefined` when it could not run. */
export function listedOpenInApps(printed: string | undefined): OpenInAppInfo[] {
  const found = printedBundleIds(printed);
  return OPEN_IN_APPS.filter((app) => app.system || found.has(app.bundleId)).map(({ key, name, kind }) => ({ key, name, kind }));
}

/** How long an answer is kept: an app installed while Gooko runs shows up within this. */
export const INSTALLED_APPS_TTL_MS = 30_000;

interface LookupDeps {
  /** Resolves with what the script printed, or `undefined` when it failed. */
  run: (args: string[]) => Promise<string | undefined>;
  now?: () => number;
  ttlMs?: number;
}

/** Remembers the last answer for `ttlMs` and runs one lookup at a time. */
export function createInstalledAppsLookup<T>({
  run,
  now = Date.now,
  ttlMs = INSTALLED_APPS_TTL_MS,
  args,
  list,
}: LookupDeps & { args: () => string[]; list: (printed: string | undefined) => T[] }): () => Promise<T[]> {
  let kept: { at: number; apps: T[] } | undefined;
  let pending: Promise<T[]> | undefined;
  return () => {
    if (kept && now() - kept.at < ttlMs) return Promise.resolve(kept.apps);
    pending ??= run(args())
      .catch(() => undefined)
      .then((printed) => {
        const apps = list(printed);
        kept = { at: now(), apps };
        pending = undefined;
        return apps;
      });
    return pending;
  };
}

/** The apps of the "Open in" menu; a failed lookup lists the system apps only. */
export function createOpenInAppsLookup(deps: LookupDeps): () => Promise<OpenInAppInfo[]> {
  return createInstalledAppsLookup({ ...deps, args: () => installedAppsArgs(), list: listedOpenInApps });
}
