// Which page is Gooko's own: the one the window loads, and the only one that may use the bridge or keep the window.
import path from "node:path";
import { pathToFileURL } from "node:url";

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
