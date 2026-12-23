// What can be done with a file, in menu order: one list for file links, attachments, pictures, videos, the image
// viewer and the preview dialog.
import type { FilePreviewKind } from "../../../../src/shared/file-preview.ts";
import type { FileAppInfo } from "../../electron/file-apps.ts";

type Row =
  | { readonly kind: "preview" | "openDefault" | "reveal" | "download" | "copyImage" | "copyPath" }
  | { readonly kind: "openWith"; readonly apps: readonly FileAppInfo[] };
export type FileMenuRow = Row & { readonly divider: boolean };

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
  /** The file is already on screen (the image viewer, the preview). */
  readonly open: boolean;
}

export function fileMenuRows({ kind, isDir, isLocal, hasPath, opensByDefault, apps, open }: FileMenuFacts): FileMenuRow[] {
  const suitable = isDir ? [] : apps.filter((app) => app.opens.includes(kind));
  const has = (on: boolean, row: Row): Row[] => (on ? [row] : []);
  const groups = [
    [
      ...has(!open, { kind: "preview" }),
      ...has(opensByDefault && !isDir, { kind: "openDefault" }),
      ...has(suitable.length > 0, { kind: "openWith", apps: suitable }),
    ],
    [...has(isLocal && hasPath, { kind: "reveal" }), ...has(!isDir, { kind: "download" })],
    [...has(kind === "image" && !isDir, { kind: "copyImage" }), ...has(hasPath, { kind: "copyPath" })],
  ];
  return groups.filter((group) => group.length > 0).flatMap((group, g) => group.map((row, i) => ({ ...row, divider: g > 0 && i === 0 })));
}
