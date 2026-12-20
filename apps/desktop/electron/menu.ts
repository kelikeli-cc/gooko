// The application menu: a pure template from what the app is (packaged or not, its language, the platform, whether it
// has an update feed), so a test can read it without Electron; `createAppMenu` sets it, and again when the window's
// language changes.
//
// Shortcuts the window already handles stay the window's (App.tsx's keydown handler): ⌘, is shown on Settings… but not
// registered, so the renderer keeps its guards (no settings over an open dialog) and its toggle back out of settings.
// Reload, Force Reload and the developer tools exist only in a development run: a packaged app has no menu item and
// so no shortcut that opens them.
import type { App, Menu, MenuItemConstructorOptions, Shell } from "electron";
import type { MenuSettingsSection } from "./ipc-contract.ts";
import { sayIn, type TextArgs, type TextKey } from "./main-text.ts";
import { whenLoaded } from "./own-page.ts";

export interface AppMenuInput {
  readonly appName: string;
  readonly platform: NodeJS.Platform;
  /** `app.isPackaged`: a release build has no reload and no developer tools. */
  readonly isPackaged: boolean;
  /** The window's language tag (main-text.ts). */
  readonly language: string;
  /** Whether the updater has a feed to ask: without one there is nothing to check. */
  readonly canCheckForUpdates: boolean;
  /** The project's pages, from the release feed (`repositoryLinks`); a menu without them has no links in Help. */
  readonly links: RepositoryLinks;
}

export interface AppMenuActions {
  openSettings(): void;
  checkForUpdates(): void;
  openExternal(url: string): void;
}

export interface RepositoryLinks {
  readonly repository?: string;
  readonly issues?: string;
}

/**
 * The repository and its issue tracker, read off the release feed's URL (`gookoReleaseFeed` in the app's package.json,
 * or `GOOKO_RELEASE_FEED`): `https://github.com/<owner>/<repo>/releases/…`. Any other feed names no repository.
 */
export function repositoryLinks(feedUrl: string | undefined): RepositoryLinks {
  if (!feedUrl) return {};
  let url: URL;
  try {
    url = new URL(feedUrl);
  } catch {
    return {};
  }
  if (url.protocol !== "https:" || url.hostname !== "github.com") return {};
  const [owner, repo, kind] = url.pathname.split("/").filter(Boolean);
  const name = /^[A-Za-z0-9_.-]+$/;
  if (!owner || !repo || kind !== "releases" || !name.test(owner) || !name.test(repo)) return {};
  const repository = `https://github.com/${owner}/${repo}`;
  return { repository, issues: `${repository}/issues` };
}

export function buildAppMenuTemplate(input: AppMenuInput, actions: AppMenuActions): MenuItemConstructorOptions[] {
  const { appName, platform, isPackaged, language, canCheckForUpdates, links } = input;
  const mac = platform === "darwin";
  const t = <K extends TextKey>(key: K, ...args: TextArgs<K>): string => sayIn(language, key, ...args);
  const separator: MenuItemConstructorOptions = { type: "separator" };

  // The window owns ⌘, (see the head of this file): shown here, not registered.
  const settings: MenuItemConstructorOptions = {
    label: t("menuSettings"),
    accelerator: "CmdOrCtrl+,",
    registerAccelerator: false,
    click: () => actions.openSettings(),
  };
  const updates: MenuItemConstructorOptions[] = canCheckForUpdates ? [{ label: t("menuCheckForUpdates"), click: () => actions.checkForUpdates() }] : [];
  const about: MenuItemConstructorOptions = { role: "about", label: t("menuAbout", appName) };
  const quit: MenuItemConstructorOptions = { role: "quit", label: t("menuQuit", appName) };

  const template: MenuItemConstructorOptions[] = [];
  if (mac) {
    template.push({
      role: "appMenu",
      label: appName,
      submenu: [
        about,
        ...updates,
        separator,
        settings,
        separator,
        { role: "services", label: t("menuServices") },
        separator,
        { role: "hide", label: t("menuHide", appName) },
        { role: "hideOthers", label: t("menuHideOthers") },
        { role: "unhide", label: t("menuShowAll") },
        separator,
        quit,
      ],
    });
  }

  template.push({
    role: "fileMenu",
    label: t("menuFile"),
    submenu: mac ? [{ role: "close", label: t("menuCloseWindow") }] : [settings, ...updates, separator, { role: "close", label: t("menuCloseWindow") }, quit],
  });

  template.push({
    role: "editMenu",
    label: t("menuEdit"),
    submenu: [
      { role: "undo", label: t("menuUndo") },
      { role: "redo", label: t("menuRedo") },
      separator,
      { role: "cut", label: t("menuCut") },
      { role: "copy", label: t("menuCopy") },
      { role: "paste", label: t("menuPaste") },
      ...(mac ? [{ role: "pasteAndMatchStyle", label: t("menuPasteAndMatchStyle") } as const] : []),
      { role: "delete", label: t("menuDelete") },
      { role: "selectAll", label: t("menuSelectAll") },
    ],
  });

  // Development only: Reload drops the window's state, and the developer tools are no end user's.
  const develop: MenuItemConstructorOptions[] = isPackaged
    ? []
    : [
        { role: "reload", label: t("menuReload") },
        { role: "forceReload", label: t("menuForceReload") },
        { role: "toggleDevTools", label: t("menuDevTools") },
        separator,
      ];
  template.push({
    role: "viewMenu",
    label: t("menuView"),
    submenu: [
      ...develop,
      { role: "resetZoom", label: t("menuActualSize") },
      { role: "zoomIn", label: t("menuZoomIn") },
      { role: "zoomOut", label: t("menuZoomOut") },
      separator,
      { role: "togglefullscreen", label: t("menuFullScreen") },
    ],
  });

  template.push({
    role: "windowMenu",
    label: t("menuWindow"),
    submenu: [
      { role: "minimize", label: t("menuMinimize") },
      { role: "zoom", label: t("menuZoom") },
      ...(mac ? [separator, { role: "front", label: t("menuFront") } as const] : []),
    ],
  });

  const help: MenuItemConstructorOptions[] = [];
  const { repository, issues } = links;
  if (repository) help.push({ label: t("menuRepository", appName), click: () => actions.openExternal(repository) });
  if (issues) help.push({ label: t("menuReportIssue"), click: () => actions.openExternal(issues) });
  if (!mac) help.push(...(help.length ? [separator] : []), about);
  if (help.length) template.push({ role: "help", label: t("menuHelp"), submenu: help });

  return template;
}

/** What the main process gives the menu: Electron's `Menu`, and where its commands lead. */
export interface AppMenuDeps {
  Menu: Pick<typeof Menu, "buildFromTemplate" | "setApplicationMenu">;
  app: Pick<App, "name" | "isPackaged" | "isReady">;
  shell: Pick<Shell, "openExternal">;
  /** The window's own update check (updater.ts): the menu starts it, the About section shows how it went. */
  updater: { readonly feedUrl: string | undefined; checkForUpdate(): Promise<unknown> };
  language(): string;
  /** The window brought forward, or a new one; nothing when there is none to show. */
  showWindow(): { isDestroyed(): boolean; readonly webContents: Parameters<typeof whenLoaded>[0]["webContents"] } | null | undefined;
  toRenderer(channel: "gooko:openSettings", section: MenuSettingsSection): void;
}

/** Sets the application menu; `apply` again after the language changed (it does nothing when nothing did). */
export function createAppMenu(deps: AppMenuDeps): { apply(): void } {
  const { Menu, app, shell, updater } = deps;
  let applied: string | undefined;
  const openSettings = (section: MenuSettingsSection) => {
    const shown = deps.showWindow();
    if (shown && !shown.isDestroyed()) whenLoaded(shown, () => deps.toRenderer("gooko:openSettings", section));
  };
  const actions: AppMenuActions = {
    openSettings: () => openSettings("general"),
    checkForUpdates: () => {
      openSettings("about");
      void updater.checkForUpdate();
    },
    openExternal: (url) => void shell.openExternal(url),
  };
  return {
    apply() {
      const language = deps.language();
      if (!app.isReady() || language === applied) return;
      applied = language;
      const input: AppMenuInput = {
        appName: app.name,
        platform: process.platform,
        isPackaged: app.isPackaged,
        language,
        canCheckForUpdates: Boolean(updater.feedUrl),
        links: repositoryLinks(updater.feedUrl),
      };
      Menu.setApplicationMenu(Menu.buildFromTemplate(buildAppMenuTemplate(input, actions)));
    },
  };
}
