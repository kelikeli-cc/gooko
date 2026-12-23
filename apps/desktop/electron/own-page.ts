// Which page is Gooko's own: the one the window loads, and the only one that may use the bridge or keep the window.
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Net, Protocol } from "electron";

/**
 * `dirname` is where the built main process sits (the page is one folder up, in dist/). The Vite dev server is honored
 * only in a development run, never in the packaged app.
 */
export function createOwnPage(app: { readonly isPackaged: boolean }, dirname: string) {
  const devUrl = app.isPackaged ? undefined : process.env.GOOKO_DEV_URL || undefined;
  const pageUrl = devUrl ?? pathToFileURL(path.join(dirname, "..", "dist", "index.html")).href;

  /** Gooko's own page: the dev server's exact origin, or the bundled file itself (any #hash). */
  function isOwnPage(url: string): boolean {
    try {
      const parsed = new URL(url);
      if (devUrl) return parsed.origin === new URL(devUrl).origin;
      parsed.hash = "";
      return parsed.href === pageUrl;
    } catch {
      return false;
    }
  }

  return { pageUrl, isOwnPage };
}

/**
 * Lets the window read `file://` addresses only inside the built page's own folder. A `file://` page may otherwise
 * fetch or show any file the person can read, so a script or picture address slipped into it would reach them all.
 */
export function confineFilePages(protocol: Pick<Protocol, "handle">, net: Pick<Net, "fetch">, dirname: string): void {
  const root = path.join(dirname, "..", "dist") + path.sep;
  protocol.handle("file", (request) => {
    let file: string;
    try {
      file = fileURLToPath(request.url);
    } catch {
      return new Response(null, { status: 403 });
    }
    if (!file.startsWith(root)) return new Response(null, { status: 403 });
    return net.fetch(request, { bypassCustomProtocolHandlers: true });
  });
}

/** Runs `send` now, or once the window's page has loaded when it is still loading (a message sent before is lost). */
export function whenLoaded(win: { readonly webContents: Pick<Electron.WebContents, "isLoading" | "once"> }, send: () => void): void {
  if (win.webContents.isLoading()) win.webContents.once("did-finish-load", send);
  else send();
}
