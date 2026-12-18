// The apps the conversation header offers to open a session's folder in, and which of them this Mac has. One table
// serves both: an app is found and launched by the same bundle identifier, through Launch Services, so an app the menu
// lists is one `open -b` can open.

/** An app of the "Open in" menu. `system` apps ship with macOS and are listed without asking. */
interface OpenInApp {
  readonly key: OpenInAppKey;
  readonly name: string;
  readonly bundleId: string;
  readonly system?: boolean;
}

export type OpenInAppKey = "cursor" | "vscode" | "zed" | "terminal";

/** What the window gets for each app it may list, in menu order. */
export interface OpenInAppInfo {
  readonly key: OpenInAppKey;
  readonly name: string;
}

export const OPEN_IN_APPS: readonly OpenInApp[] = [
  { key: "cursor", name: "Cursor", bundleId: "com.todesktop.230313mzl4w4u92" },
  { key: "vscode", name: "VS Code", bundleId: "com.microsoft.VSCode" },
  { key: "zed", name: "Zed", bundleId: "dev.zed.Zed" },
  { key: "terminal", name: "Terminal", bundleId: "com.apple.Terminal", system: true },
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
export function installedAppsArgs(): string[] {
  return ["-l", "JavaScript", "-e", INSTALLED_APPS_SCRIPT, ...OPEN_IN_APPS.filter((app) => !app.system).map((app) => app.bundleId)];
}

/** The table's apps to list, in its order, given what the script printed; `undefined` when it could not run. */
export function listedOpenInApps(printed: string | undefined): OpenInAppInfo[] {
  const found = new Set((printed ?? "").split("\n").map((line) => line.trim()));
  return OPEN_IN_APPS.filter((app) => app.system || found.has(app.bundleId)).map(({ key, name }) => ({ key, name }));
}

/** How long an answer is kept: an app installed while Gooko runs shows up within this. */
export const INSTALLED_APPS_TTL_MS = 30_000;

/**
 * Remembers the last answer for `ttlMs` and runs one lookup at a time. `run` resolves with what the script printed,
 * or `undefined` when it failed; then only the system apps are listed.
 */
export function createOpenInAppsLookup({
  run,
  now = Date.now,
  ttlMs = INSTALLED_APPS_TTL_MS,
}: {
  run: (args: string[]) => Promise<string | undefined>;
  now?: () => number;
  ttlMs?: number;
}): () => Promise<OpenInAppInfo[]> {
  let kept: { at: number; apps: OpenInAppInfo[] } | undefined;
  let pending: Promise<OpenInAppInfo[]> | undefined;
  return () => {
    if (kept && now() - kept.at < ttlMs) return Promise.resolve(kept.apps);
    pending ??= run(installedAppsArgs())
      .catch(() => undefined)
      .then((printed) => {
        const apps = listedOpenInApps(printed);
        kept = { at: now(), apps };
        pending = undefined;
        return apps;
      });
    return pending;
  };
}
