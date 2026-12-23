// The apps a file's "Open with" menu offers, and which kinds of file each opens. The editors are those of the
// "Open in" menu (open-in-apps.ts); the rest are the usual viewers and office apps. Found and launched by the same
// bundle identifier, and the main process checks the kind again before it launches one.
import { type FilePreviewKind, filePreviewKind } from "../../../src/shared/file-preview.ts";
import { createInstalledAppsLookup, installedAppsArgs, OPEN_IN_APPS, printedBundleIds } from "./open-in-apps.ts";

interface FileApp {
  readonly key: string;
  readonly name: string;
  /** The first one this Mac has is launched. Apple's office apps changed theirs with version 15, and both can be installed. */
  readonly bundleIds: readonly string[];
  readonly opens: readonly FilePreviewKind[];
}

/** What the window gets for each app this Mac has, in menu order. */
export type FileAppInfo = Pick<FileApp, "key" | "name" | "opens">;

const EDITED: readonly FilePreviewKind[] = ["text", "markdown", "table", "svg", "web"];
const PICTURES: readonly FilePreviewKind[] = ["image", "design"];
const BROWSED: readonly FilePreviewKind[] = ["web", "svg", "pdf"];
const PLAYED: readonly FilePreviewKind[] = ["video", "audio"];

export const FILE_APPS: readonly FileApp[] = [
  { key: "preview", name: "Preview", bundleIds: ["com.apple.Preview"], opens: ["image", "pdf"] },
  { key: "pixelmator-pro", name: "Pixelmator Pro", bundleIds: ["com.pixelmatorteam.pixelmator.x"], opens: PICTURES },
  { key: "photoshop", name: "Photoshop", bundleIds: ["com.adobe.Photoshop"], opens: PICTURES },
  { key: "acrobat", name: "Acrobat", bundleIds: ["com.adobe.Acrobat.Pro"], opens: ["pdf"] },
  { key: "acrobat-reader", name: "Acrobat Reader", bundleIds: ["com.adobe.Reader"], opens: ["pdf"] },
  { key: "word", name: "Word", bundleIds: ["com.microsoft.Word"], opens: ["document"] },
  { key: "excel", name: "Excel", bundleIds: ["com.microsoft.Excel"], opens: ["sheet", "table"] },
  { key: "powerpoint", name: "PowerPoint", bundleIds: ["com.microsoft.Powerpoint"], opens: ["slides"] },
  { key: "pages", name: "Pages", bundleIds: ["com.apple.Pages", "com.apple.iWork.Pages"], opens: ["document"] },
  { key: "numbers", name: "Numbers", bundleIds: ["com.apple.Numbers", "com.apple.iWork.Numbers"], opens: ["sheet", "table"] },
  { key: "keynote", name: "Keynote", bundleIds: ["com.apple.Keynote", "com.apple.iWork.Keynote"], opens: ["slides"] },
  { key: "wps", name: "WPS Office", bundleIds: ["com.kingsoft.wpsoffice.mac"], opens: ["document", "sheet", "slides", "table"] },
  { key: "quicktime", name: "QuickTime Player", bundleIds: ["com.apple.QuickTimePlayerX"], opens: PLAYED },
  { key: "iina", name: "IINA", bundleIds: ["com.colliderli.iina"], opens: PLAYED },
  { key: "vlc", name: "VLC", bundleIds: ["org.videolan.vlc"], opens: PLAYED },
  { key: "typora", name: "Typora", bundleIds: ["abnerworks.Typora"], opens: ["markdown"] },
  { key: "safari", name: "Safari", bundleIds: ["com.apple.Safari"], opens: BROWSED },
  { key: "chrome", name: "Chrome", bundleIds: ["com.google.Chrome"], opens: BROWSED },
  { key: "firefox", name: "Firefox", bundleIds: ["org.mozilla.firefox"], opens: BROWSED },
  ...OPEN_IN_APPS.filter((app) => app.kind === "editor").map(({ key, name, bundleId }) => ({ key, name, bundleIds: [bundleId], opens: EDITED })),
  { key: "textedit", name: "TextEdit", bundleIds: ["com.apple.TextEdit"], opens: ["text", "markdown", "document"] },
];

/** What to launch for a file named `name`, in the order to try, when `key` is one of the table's and opens that kind. */
export function fileAppBundleIds(key: unknown, name: string): readonly string[] {
  const app = FILE_APPS.find((a) => a.key === key);
  return app?.opens.includes(filePreviewKind(name)) ? app.bundleIds : [];
}

export function listedFileApps(printed: string | undefined): FileAppInfo[] {
  const found = printedBundleIds(printed);
  return FILE_APPS.filter((app) => app.bundleIds.some((id) => found.has(id))).map(({ key, name, opens }) => ({ key, name, opens }));
}

export function createFileAppsLookup(run: (args: string[]) => Promise<string | undefined>): () => Promise<FileAppInfo[]> {
  return createInstalledAppsLookup({ run, args: () => installedAppsArgs(FILE_APPS.flatMap((app) => app.bundleIds)), list: listedFileApps });
}
