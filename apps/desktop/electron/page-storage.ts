// Brings along what the page kept in the browser while it was loaded from `file://` (up to 0.5.1): the browser keeps
// localStorage (theme, language, sidebar, unsent drafts) and the zoom by address, so under `gooko-app://` the page
// would start with none of it. Reading the old address out of the packaged app needs the fuse
// `GrantFileProtocolExtraPrivileges`, which can be turned off (scripts/package.mjs) when this file goes.
import type * as Electron from "electron";

const GIVE_UP_AFTER_MS = 5_000;

interface MovePageStorage {
  readonly WebContentsView: typeof Electron.WebContentsView;
  readonly session: { readonly webRequest: Pick<Electron.WebRequest, "onBeforeRequest"> };
  readonly from: string;
  readonly to: string;
  readonly giveUpAfterMs?: number;
}

/**
 * Copies localStorage and the zoom from the page at `from` to the one at `to`, before a window shows it. What `to` has
 * already stays: it is newer. `from` keeps its own, for a person who goes back to the version before. False when it did
 * not work, to be tried again at the next start; it never throws and never holds the app up for long.
 *
 * It replaces the session's `onBeforeRequest` listener: set the lasting one afterwards.
 */
export async function movePageStorage({ WebContentsView, session, from, to, giveUpAfterMs = GIVE_UP_AFTER_MS }: MovePageStorage): Promise<boolean> {
  // The pages themselves and nothing they ask for: none of their scripts may run here.
  session.webRequest.onBeforeRequest(({ resourceType }, answer) => answer({ cancel: resourceType !== "mainFrame" }));
  // Contents without a window, so that closing them is not "all windows closed". They live as long as their view does:
  // the `finally` below holds on to it.
  const view = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } });
  const copy = async () => {
    const { webContents } = view;
    await webContents.loadURL(from);
    const kept: unknown = await webContents.executeJavaScript("Object.entries(localStorage)");
    const zoom = webContents.getZoomLevel();
    await webContents.loadURL(to);
    await webContents.executeJavaScript(
      `for (const [key, value] of ${JSON.stringify(kept)}) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);`,
    );
    if (webContents.getZoomLevel() === 0) webContents.setZoomLevel(zoom);
    return true;
  };
  let timer: NodeJS.Timeout | undefined;
  const gaveUp = new Promise<boolean>((resolve) => {
    timer = setTimeout(resolve, giveUpAfterMs, false);
  });
  try {
    return await Promise.race([copy(), gaveUp]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    view.webContents.close();
  }
}
