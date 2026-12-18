import type { App, Session, WebContents } from "electron";

export function acquireSingleInstance(app: Pick<App, "requestSingleInstanceLock" | "quit" | "on">, onSecondInstance: (argv: string[]) => void): boolean {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return false;
  }
  app.on("second-instance", (_event, argv) => onSecondInstance(argv));
  return true;
}

export function blockWebviewAttachment(app: Pick<App, "on">): void {
  app.on("web-contents-created", (_event, contents) => {
    contents.on("will-attach-webview", (event) => event.preventDefault());
  });
}

export function installPermissionPolicy(
  session: Pick<Session, "setPermissionCheckHandler" | "setPermissionRequestHandler">,
  isTrusted: (contents: WebContents | null, url: string) => boolean,
): void {
  function allowed(contents: WebContents | null, permission: string, details: { isMainFrame: boolean; requestingUrl?: string }): boolean {
    const url = details.requestingUrl;
    return (
      (permission === "clipboard-sanitized-write" || permission === "fullscreen") &&
      details.isMainFrame &&
      url !== undefined &&
      url !== "" &&
      isTrusted(contents, url)
    );
  }
  session.setPermissionCheckHandler((contents, permission, _origin, details) => allowed(contents, permission, details));
  session.setPermissionRequestHandler((contents, permission, callback, details) => callback(allowed(contents, permission, details)));
}
