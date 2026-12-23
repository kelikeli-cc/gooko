import type { BrowserWindow, Dialog } from "electron";
import { sayIn } from "./main-text.ts";

export function createRendererCrashBudget(now: () => number = () => performance.now()) {
  const attempts: number[] = [];
  return {
    take(): boolean {
      const time = now();
      for (let first = attempts[0]; first !== undefined && time - first >= 30_000; first = attempts[0]) attempts.shift();
      if (attempts.length >= 2) return false;
      attempts.push(time);
      return true;
    },
    reset(): void {
      attempts.length = 0;
    },
  };
}

export function registerRendererRecovery(
  window: BrowserWindow,
  {
    dialog,
    isQuitting,
    resetRendererState,
    revealWindow,
    getLanguage,
    log,
  }: {
    dialog: Pick<Dialog, "showMessageBox">;
    isQuitting: () => boolean;
    resetRendererState: () => void;
    revealWindow: () => void;
    getLanguage: () => string;
    /** The app's error log. */
    log: (entry: string) => void;
  },
): void {
  const crashBudget = createRendererCrashBudget();
  const cannotRecover = () => isQuitting() || window.isDestroyed();
  window.webContents.on("render-process-gone", async (_event, { reason, exitCode }) => {
    if (cannotRecover()) return;
    console.warn(`[desktop] renderer exited: ${reason}`);
    log(`the window's process ended: ${reason} (${exitCode})`);
    resetRendererState();
    if (!crashBudget.take()) {
      revealWindow();
      const lang = getLanguage();
      const { response } = await dialog.showMessageBox(window, {
        type: "error",
        message: sayIn(lang, "rendererCrashedMessage"),
        buttons: [sayIn(lang, "rendererCrashedReload"), sayIn(lang, "rendererCrashedClose")],
        cancelId: 1,
      });
      if (cannotRecover()) return;
      if (response !== 0) {
        window.close();
        return;
      }
      crashBudget.reset();
    }
    window.webContents.reload();
  });
}
