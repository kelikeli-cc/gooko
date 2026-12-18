// What first-run setup asks of the Mac the app runs on (the host, when it sets up its own server): the proxy the
// system uses, to offer it, and Apple's command line tools (git), whose installer is the system's own dialog.
import { execFile } from "node:child_process";
import type { Session } from "electron";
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

export function registerSetupIpc({ ipcMain, trusted, session }: { ipcMain: Pick<IpcRegistrar, "handle">; trusted: Trusted; session: SessionModule }) {
  return handleIpc(ipcMain, {
    "gooko:systemProxy": async (event) => (trusted(event) ? systemProxy(session) : undefined),
    // Opens the system's installer; it fails without a word when the tools are there already.
    "gooko:installCommandLineTools": async (event) => {
      if (!trusted(event)) throw new Error("untrusted sender");
      execFile("/usr/bin/xcode-select", ["--install"], () => undefined);
    },
  });
}
