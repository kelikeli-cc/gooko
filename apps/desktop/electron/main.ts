// Electron's main process entry: hands the real Electron to the runtime (main-runtime.ts) and starts it. Built into
// dist-electron/main.cjs (scripts/build-electron.mjs), where `import.meta.dirname` is that folder.
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  Notification,
  nativeImage,
  nativeTheme,
  net,
  powerMonitor,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  systemPreferences,
  WebContentsView,
} from "electron";
import { createMainRuntime } from "./main-runtime.ts";

createMainRuntime({
  electron: {
    app,
    BrowserWindow,
    clipboard,
    dialog,
    ipcMain,
    Menu,
    nativeImage,
    nativeTheme,
    net,
    Notification,
    powerMonitor,
    protocol,
    safeStorage,
    screen,
    session,
    shell,
    systemPreferences,
    WebContentsView,
  },
  dirname: import.meta.dirname,
}).launch();
