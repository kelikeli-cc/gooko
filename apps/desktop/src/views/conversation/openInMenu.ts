// The rows of the conversation header's "Open in" menu. On the server's own Mac: the apps it has (the main process
// says which), then Reveal in Finder and the copies; following a server on another machine: the copies only.

import type { OpenInAppInfo } from "../../../electron/open-in-apps.ts";

export type OpenInRow =
  | { readonly kind: "app"; readonly app: OpenInAppInfo }
  | { readonly kind: "reveal"; readonly divider: boolean }
  | { readonly kind: "copySsh" }
  | { readonly kind: "copyPath" }
  | { readonly kind: "copyBranch" };

export function openInRows({
  isLocal,
  apps,
  ssh,
  branch,
}: {
  readonly isLocal: boolean;
  readonly apps: readonly OpenInAppInfo[];
  readonly ssh: boolean;
  readonly branch: boolean;
}): OpenInRow[] {
  const copies: OpenInRow[] = [{ kind: "copyPath" }, ...(branch ? [{ kind: "copyBranch" } as const] : [])];
  if (!isLocal) return [...(ssh ? [{ kind: "copySsh" } as const] : []), ...copies];
  return [...apps.map((app) => ({ kind: "app", app }) as const), { kind: "reveal", divider: apps.length > 0 }, ...copies];
}

/** The last list the main process gave, so a header that mounts again does not wait for it. */
let lastOpenInApps: readonly OpenInAppInfo[] = [];

export function rememberedOpenInApps(): readonly OpenInAppInfo[] {
  return lastOpenInApps;
}

export function rememberOpenInApps(apps: readonly OpenInAppInfo[]): void {
  lastOpenInApps = apps;
}

/** Whether two lists name the same apps in the same order (a new answer that is not news keeps the old array). */
export function sameOpenInApps(a: readonly OpenInAppInfo[], b: readonly OpenInAppInfo[]): boolean {
  return a.length === b.length && a.every((app, i) => app.key === b[i]?.key);
}
