// What the page asks of its own window: to come forward, and to follow the app's light or dark choice and its language.
import type { App, BrowserWindow, NativeTheme } from "electron";
import { type IpcRegistrar, onIpc, type Trusted } from "./ipc-main.ts";
import type { WindowState } from "./window-state.ts";

export function registerWindowIpc({
  ipcMain,
  trusted,
  app,
  nativeTheme,
  window,
  revealWindow,
  onTheme,
  onLanguage,
}: {
  ipcMain: Pick<IpcRegistrar, "on">;
  trusted: Trusted;
  app: Pick<App, "focus">;
  nativeTheme: Pick<NativeTheme, "themeSource" | "shouldUseDarkColors">;
  window: () => Pick<BrowserWindow, "isFocused" | "isDestroyed" | "setBackgroundColor"> | null | undefined;
  revealWindow: () => void;
  onTheme: (theme: NonNullable<WindowState["theme"]>) => void;
  onLanguage: (value: unknown) => void;
}) {
  return onIpc(ipcMain, {
    // A sign-in finished in the browser the app opened: macOS leaves the browser in front unless asked.
    "gooko:comeForward": (event) => {
      const win = window();
      if (!trusted(event) || !win || win.isDestroyed() || win.isFocused()) return;
      app.focus({ steal: true });
      revealWindow();
    },
    // The window's own chrome (title bar area, scroll bars, vibrancy) follows the app's appearance choice.
    "gooko:theme": (event, mode) => {
      if (!trusted(event) || (mode !== "system" && mode !== "light" && mode !== "dark")) return;
      nativeTheme.themeSource = mode;
      window()?.setBackgroundColor(nativeTheme.shouldUseDarkColors ? "#0e0e10" : "#f8f8f8");
      onTheme(mode);
    },
    "gooko:language": (event, value) => {
      if (trusted(event)) onLanguage(value);
    },
  });
}
