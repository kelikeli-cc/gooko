// What can be done with a file, in menu order: one list for file links, attachments, pictures, videos, the image
// viewer and the preview dialog. Kept short: what a click on the file does is not in it, and the ways to open it
// elsewhere share one submenu.
import type { FilePreviewKind } from "../../../../src/shared/file-preview.ts";
import type { FileAppInfo } from "../../electron/file-apps.ts";

export type FileOpenRow = { readonly kind: "openDefault" | "reveal" } | { readonly kind: "app"; readonly app: FileAppInfo };
export type FileMenuRow =
  /** `pathOnOption`: holding Option makes it copy the path, as the Finder's Copy does. */
  | { readonly kind: "copyImage"; readonly pathOnOption: boolean }
  | { readonly kind: "download" | "copyPath" }
  | { readonly kind: "openWith"; readonly rows: readonly FileOpenRow[] }
  | FileOpenRow;

export interface FileMenuFacts {
  readonly kind: FilePreviewKind;
  readonly isDir: boolean;
  /** The server is on this Mac, so its paths are this Mac's. */
  readonly isLocal: boolean;
  readonly hasPath: boolean;
  /** Its default app may open it: not a program or a script, and not an SVG, which a browser would run. */
  readonly opensByDefault: boolean;
  /** The apps this Mac has (`client.files.apps()`). */
  readonly apps: readonly FileAppInfo[];
}

const has = <T>(on: boolean, row: T): T[] => (on ? [row] : []);

/** The ways to open it outside Gooko: its default app, the other apps that read it, the Finder. */
export function fileOpenRows({ kind, isDir, isLocal, hasPath, opensByDefault, apps }: FileMenuFacts): FileOpenRow[] {
  return [
    ...has<FileOpenRow>(opensByDefault && !isDir, { kind: "openDefault" }),
    ...(isDir ? [] : apps.filter((app) => app.opens.includes(kind))).map((app): FileOpenRow => ({ kind: "app", app })),
    ...has<FileOpenRow>(isLocal && hasPath, { kind: "reveal" }),
  ];
}

export function fileMenuRows(facts: FileMenuFacts): FileMenuRow[] {
  const { kind, isDir, hasPath } = facts;
  const isPicture = kind === "image" && !isDir;
  const open = fileOpenRows(facts);
  // A submenu of one is that one, except a lone app, whose name alone would not say what the row does.
  const direct = open.length === 1 && open[0]?.kind !== "app";
  return [
    ...has<FileMenuRow>(isPicture, { kind: "copyImage", pathOnOption: hasPath }),
    ...has<FileMenuRow>(!isDir, { kind: "download" }),
    ...(direct ? open : has<FileMenuRow>(open.length > 0, { kind: "openWith", rows: open })),
    ...has<FileMenuRow>(hasPath && !isPicture, { kind: "copyPath" }),
  ];
}
