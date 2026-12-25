// Which page is Gooko's own: the one the window loads, and the only one that may use the bridge or keep the window.
// The built page has a scheme of its own, `gooko-app://`, whose addresses reach the files of `dist/` and nothing else.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { CustomScheme, Protocol, WebRequest } from "electron";

const SCHEME = "gooko-app";
const HOST = "app";

/** To be registered before the app is ready. Other pages cannot load the scheme (`corsEnabled` stays off). */
export const PAGE_SCHEME: CustomScheme = { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } };

/** The built page's folder; `dirname` is where the built main process sits. */
const distOf = (dirname: string) => path.join(dirname, "..", "dist");

/**
 * The Vite dev server is honored
 * only in a development run, never in the packaged app.
 */
export function createOwnPage(app: { readonly isPackaged: boolean }, dirname: string) {
  const devUrl = app.isPackaged ? undefined : process.env.GOOKO_DEV_URL || undefined;
  const pageUrl = devUrl ?? `${SCHEME}://${HOST}/index.html`;
  /** Where the built page was loaded from up to 0.5.1: what it kept in the browser is there (page-storage.ts). */
  const oldPageUrl = devUrl ? undefined : pathToFileURL(path.join(distOf(dirname), "index.html")).href;

  /** Gooko's own page: the dev server's exact origin, or the built page itself (any #hash). */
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

  return { pageUrl, oldPageUrl, isOwnPage };
}

/** Of what a build puts into `dist/`. A module script without its type is refused. */
const MEDIA_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

/** Answers `gooko-app://app/<file>` with that file of `dist/`, and everything else with 404. */
export function servePage(protocol: Pick<Protocol, "handle">, dirname: string): void {
  const root = path.resolve(distOf(dirname)) + path.sep;
  protocol.handle(SCHEME, async ({ method, url }) => {
    try {
      const { host, pathname } = new URL(url);
      const file = path.join(root, decodeURIComponent(pathname));
      if (method === "GET" && host === HOST && file.startsWith(root)) {
        const type = MEDIA_TYPES[path.extname(file)] ?? "application/octet-stream";
        return new Response(await fs.promises.readFile(file), { headers: { "content-type": type } });
      }
    } catch {
      // No such file, a folder, or an address that cannot be read.
    }
    return new Response("not found", { status: 404 });
  });
}

/** The window has no use for `file://`: a script or picture address slipped into the page reaches no file through it. */
export function refuseFileAddresses(session: { readonly webRequest: Pick<WebRequest, "onBeforeRequest"> }): void {
  session.webRequest.onBeforeRequest({ urls: ["file://*/*"] }, (_request, answer) => answer({ cancel: true }));
}

/** Runs `send` now, or once the window's page has loaded when it is still loading (a message sent before is lost). */
export function whenLoaded(win: { readonly webContents: Pick<Electron.WebContents, "isLoading" | "once"> }, send: () => void): void {
  if (win.webContents.isLoading()) win.webContents.once("did-finish-load", send);
  else send();
}
