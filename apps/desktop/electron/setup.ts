// What first-run setup asks of the Mac the app runs on (the host, when it sets up its own server): the proxy the
// system uses, to offer it, Apple's command line tools (git), whose installer is the system's own dialog, and a
// folder for a first project, picked in Finder.
import { execFile } from "node:child_process";
import type { BrowserWindow, Dialog, Session } from "electron";
import { handleIpc, type IpcRegistrar, type Trusted } from "./ipc-main.ts";

/** Electron's `session` module, as far as setup needs it. */
interface SessionModule {
  readonly defaultSession: Pick<Session, "resolveProxy">;
}

/** An HTTP proxy the system sends model traffic through (a PAC file included), as `http(s)://host:port`. */
async function systemProxy(session: SessionModule): Promise<string | undefined> {
  const rule = await session.defaultSession.resolveProxy("https://api.anthropic.com").catch(() => "DIRECT");
  const match = /^(PROXY|HTTPS)\s+([^;\s]+)/.exec(rule.trim());
  return match ? `${match[1] === "HTTPS" ? "https" : "http"}://${match[2]}` : undefined;
}

/** The system's folder picker, over the window when there is one; undefined when cancelled. */
export async function pickFolder(dialog: Pick<Dialog, "showOpenDialog">, win: BrowserWindow | null): Promise<string | undefined> {
  const options = { properties: ["openDirectory" as const] };
  const answer = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
  return answer.canceled ? undefined : answer.filePaths[0];
}

interface SetupDeps {
  readonly ipcMain: Pick<IpcRegistrar, "handle">;
  readonly trusted: Trusted;
  readonly session: SessionModule;
  /** The server runs on this Mac: only then is a path picked here one the server can use. */
  readonly isLocalSession: () => boolean;
  readonly chooseFolder: () => Promise<string | undefined>;
}

export function registerSetupIpc({ ipcMain, trusted, session, isLocalSession, chooseFolder }: SetupDeps) {
  return handleIpc(ipcMain, {
    "gooko:systemProxy": async (event) => (trusted(event) ? systemProxy(session) : undefined),
    // Opens the system's installer; it fails without a word when the tools are there already.
    "gooko:installCommandLineTools": async (event) => {
      if (!trusted(event)) throw new Error("untrusted sender");
      execFile("/usr/bin/xcode-select", ["--install"], () => undefined);
    },
    "gooko:pickDirectory": async (event) => {
      if (!trusted(event) || !isLocalSession()) return undefined;
      return await chooseFolder().catch(() => undefined);
    },
  });
}
