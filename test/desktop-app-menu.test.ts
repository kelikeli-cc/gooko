// The desktop app's application menu (apps/desktop/electron/menu.ts): what a release build offers, what a development
// run adds, and where Settings…, Check for Updates… and Help lead.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type AppMenuInput, buildAppMenuTemplate, createAppMenu, repositoryLinks } from "../apps/desktop/electron/menu.ts";

type MenuItemConstructorOptions = ReturnType<typeof buildAppMenuTemplate>[number];

const FEED = "https://github.com/acme/app/releases/latest/download/latest.json";

function menu(overrides: Partial<AppMenuInput> = {}) {
  const calls: string[] = [];
  const template = buildAppMenuTemplate(
    {
      appName: "Gooko",
      platform: "darwin",
      isPackaged: true,
      language: "en",
      canCheckForUpdates: true,
      links: repositoryLinks(FEED),
      ...overrides,
    },
    {
      openSettings: () => calls.push("settings"),
      checkForUpdates: () => calls.push("updates"),
      openExternal: (url) => calls.push(`open ${url}`),
    },
  );
  return { template, calls };
}

/** Every item, submenus included. */
function items(template: readonly MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return template.flatMap((item) => [item, ...(Array.isArray(item.submenu) ? items(item.submenu) : [])]);
}
const roles = (template: readonly MenuItemConstructorOptions[]) => items(template).flatMap((item) => (item.role ? [item.role] : []));
const byLabel = (template: readonly MenuItemConstructorOptions[], label: string) => items(template).find((item) => item.label === label);
const submenu = (item: MenuItemConstructorOptions | undefined): MenuItemConstructorOptions[] => (Array.isArray(item?.submenu) ? item.submenu : []);
const click = (item: MenuItemConstructorOptions | undefined) => (item?.click as (() => void) | undefined)?.();

test("a packaged app has no reload and no developer tools, by menu item or shortcut", () => {
  const { template } = menu({ isPackaged: true });
  const all = roles(template);
  for (const role of ["reload", "forceReload", "toggleDevTools"] as const) assert.ok(!all.includes(role), role);
  const accelerators = items(template).flatMap((item) => (item.accelerator ? [String(item.accelerator)] : []));
  assert.deepEqual(accelerators, ["CmdOrCtrl+,"]);
  // Electron's default menu is gone: the template names its own top-level menus.
  assert.deepEqual(
    template.map((item) => item.role),
    ["appMenu", "fileMenu", "editMenu", "viewMenu", "windowMenu", "help"],
  );
});

test("a development run keeps Reload, Force Reload and the developer tools", () => {
  const all = roles(menu({ isPackaged: false }).template);
  for (const role of ["reload", "forceReload", "toggleDevTools"] as const) assert.ok(all.includes(role), role);
});

test("the macOS app menu: About, Check for Updates…, Settings…, Services, Hide, Quit", () => {
  const { template, calls } = menu();
  const app = template[0];
  assert.equal(app?.role, "appMenu");
  const sub = submenu(app).filter((item) => item.type !== "separator");
  assert.deepEqual(
    sub.map((item) => item.role ?? item.label),
    ["about", "Check for Updates…", "Settings…", "services", "hide", "hideOthers", "unhide", "quit"],
  );
  const settings = byLabel(template, "Settings…");
  // Shown, but the window's own ⌘, handler keeps the key.
  assert.equal(settings?.accelerator, "CmdOrCtrl+,");
  assert.equal(settings?.registerAccelerator, false);
  click(settings);
  click(byLabel(template, "Check for Updates…"));
  assert.deepEqual(calls, ["settings", "updates"]);
});

test("the standard Edit, View and Window roles; nothing takes ⌘1–9", () => {
  const all = roles(menu().template);
  for (const role of ["undo", "redo", "cut", "copy", "paste", "pasteAndMatchStyle", "selectAll"] as const) assert.ok(all.includes(role), role);
  for (const role of ["resetZoom", "zoomIn", "zoomOut", "togglefullscreen", "minimize", "zoom", "front", "close", "quit", "hide"] as const) {
    assert.ok(all.includes(role), role);
  }
  const accelerators = items(menu({ isPackaged: false }).template).flatMap((item) => (item.accelerator ? [String(item.accelerator)] : []));
  assert.ok(!accelerators.some((key) => /\+[1-9]$/.test(key)));
});

test("without an update feed there is no Check for Updates…", () => {
  assert.equal(byLabel(menu({ canCheckForUpdates: false }).template, "Check for Updates…"), undefined);
});

test("Help opens the repository and its issues, read off the release feed", () => {
  assert.deepEqual(repositoryLinks(FEED), { repository: "https://github.com/acme/app", issues: "https://github.com/acme/app/issues" });
  assert.deepEqual(repositoryLinks(undefined), {});
  assert.deepEqual(repositoryLinks("https://updates.example.com/acme/app/releases/latest.json"), {});
  assert.deepEqual(repositoryLinks("http://github.com/acme/app/releases/latest.json"), {});
  assert.deepEqual(repositoryLinks("not a url"), {});
  const { template, calls } = menu();
  const help = template.at(-1);
  assert.equal(help?.role, "help");
  for (const item of submenu(help)) click(item);
  assert.deepEqual(calls, ["open https://github.com/acme/app", "open https://github.com/acme/app/issues"]);
  // No repository known: no empty Help menu.
  assert.ok(!menu({ links: {} }).template.some((item) => item.role === "help"));
});

test("the menu speaks the window's language", () => {
  const { template } = menu({ language: "zh-CN" });
  assert.ok(byLabel(template, "设置…"));
  assert.ok(byLabel(template, "检查更新…"));
  assert.ok(byLabel(template, "退出 Gooko"));
  assert.equal(byLabel(template, "Settings…"), undefined);
});

test("off macOS: no app menu; Settings… and Quit sit in File, About in Help", () => {
  const { template } = menu({ platform: "linux" });
  assert.ok(!template.some((item) => item.role === "appMenu"));
  const file = submenu(template.find((item) => item.role === "fileMenu"));
  assert.ok(file.some((item) => item.label === "Settings…"));
  assert.ok(file.some((item) => item.role === "quit"));
  const help = submenu(template.find((item) => item.role === "help"));
  assert.ok(help.some((item) => item.role === "about"));
  assert.ok(!roles(template).includes("services"));
});

test("the menu is set once ready and again on a new language; Settings… and Check for Updates… reach the window", async () => {
  const set: MenuItemConstructorOptions[][] = [];
  const sent: string[] = [];
  let ready = false;
  let language = "en";
  let loading = false;
  let onLoaded: (() => void) | undefined;
  let checks = 0;
  const window = {
    isDestroyed: () => false,
    webContents: {
      isLoading: () => loading,
      once: (_event: string, listener: () => void) => {
        onLoaded = listener;
        return window.webContents;
      },
    },
  };
  const appMenu = createAppMenu({
    Menu: {
      buildFromTemplate: (template: MenuItemConstructorOptions[]) => template as never,
      setApplicationMenu: (built: unknown) => void set.push(built as MenuItemConstructorOptions[]),
    },
    app: {
      name: "Gooko",
      isPackaged: true,
      isReady: () => ready,
    },
    shell: { openExternal: async () => undefined },
    updater: {
      feedUrl: FEED,
      checkForUpdate: async () => {
        checks++;
      },
    },
    language: () => language,
    showWindow: () => window as never,
    toRenderer: (channel, section) => void sent.push(`${channel} ${section}`),
  });
  appMenu.apply();
  assert.equal(set.length, 0, "not before the app is ready");
  ready = true;
  appMenu.apply();
  appMenu.apply();
  assert.equal(set.length, 1, "the same language sets nothing again");
  language = "zh-CN";
  appMenu.apply();
  assert.equal(set.length, 2);
  const zh = set[1] ?? [];
  click(byLabel(zh, "设置…"));
  assert.deepEqual(sent, ["gooko:openSettings general"]);
  // A window still loading is told once it has loaded.
  loading = true;
  click(byLabel(zh, "检查更新…"));
  assert.equal(checks, 1);
  assert.deepEqual(sent, ["gooko:openSettings general"]);
  onLoaded?.();
  assert.deepEqual(sent, ["gooko:openSettings general", "gooko:openSettings about"]);
});
