// The actions on a file and the menu that offers them (fileMenu.ts says which). On the server's own Mac an app gets the
// file itself; with the server on another machine it gets a copy, kept in a temporary folder.
import { useEffect } from "react";
import type { MenuItem } from "@/components/ui/Menu";
import { toast } from "@/components/ui/Toaster";
import { IconArrowDownWall, IconEyeOpen, IconFolderOpen, IconImages, IconPlugin1, IconSquareArrowTopRight, IconSquareBehindSquare1 } from "@/icons/central";
import { extensionOf } from "../../../../src/shared/file-preview.ts";
import blockedOpenExts from "../../electron/blocked-open-exts.json";
import type { FileAppInfo } from "../../electron/file-apps.ts";
import type { FileTarget } from "../../electron/ipc-contract.ts";
import safePreviewExts from "../../electron/safe-preview-exts.json";
import type { GookoClient } from "../client.ts";
import { type Translate, useT } from "../i18n.ts";
import { type FileMenuRow, fileMenuRows } from "./fileMenu.ts";
import { copyImageToClipboard, type FileSource, kindOf, sourceUrls } from "./fileSource.ts";
import { transfer } from "./transfers.ts";

const BLOCKED_OPEN_EXTS = new Set(blockedOpenExts);
const SAFE_PREVIEW_EXTS = new Set(safePreviewExts);

/** As the lists spell it: `.pdf`. */
const extOf = (name: string) => `.${extensionOf(name)}`;

/** Whether the file may go to its default app: the main process refuses the same extensions (os-bridge.ts). */
function opensByDefault(source: FileSource, isLocal: boolean): boolean {
  const kind = kindOf(source);
  if (kind === "svg" || BLOCKED_OPEN_EXTS.has(extOf(source.name))) return false;
  return kind === "image" || kind === "video" || (isLocal && Boolean(source.path)) || SAFE_PREVIEW_EXTS.has(extOf(source.name));
}

/** Gives the file to the main process: by path, else to copy from the server; false when it took neither. */
async function handOver(client: GookoClient, source: FileSource, give: (target: FileTarget) => Promise<boolean>): Promise<boolean> {
  if (client.isLocal && source.path && (await give({ path: source.path }))) return true;
  // Stopping it was the person's choice: nothing failed.
  return (await transfer(client, source, "media.fetching", give)) !== false;
}

export const quickLook = (client: GookoClient, source: FileSource) => handOver(client, source, (target) => client.files.quickLook(target));

export async function openInDefaultApp(client: GookoClient, source: FileSource): Promise<boolean> {
  if (!opensByDefault(source, client.isLocal)) return false;
  return handOver(client, source, (target) => ("path" in target ? client.openLocalPath(target.path) : client.files.openCopy(target)));
}

/** Saves the file where the person says and returns the name it got; undefined when they changed their mind. */
export async function downloadFile(client: GookoClient, source: FileSource): Promise<string | undefined> {
  const name = await transfer(client, source, "media.downloading", (target) => client.files.download(target)).catch((error: unknown) => {
    // Electron puts the channel in front of the main process's own words.
    throw new Error(String(error).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, ""));
  });
  return name === "stopped" ? undefined : name;
}

// The apps this Mac has, asked once when the first file shows and again whenever a menu opens (the main process keeps
// the answer for half a minute), so an app installed since is in the next menu.
let knownApps: readonly FileAppInfo[] = [];
let asked = false;
function refreshApps(client: GookoClient): void {
  asked = true;
  void client.files.apps().then((apps) => {
    knownApps = apps;
  });
}

type FileAction = Exclude<FileMenuRow["kind"], "preview" | "openWith">;

/** Does the action; false when it was refused, else what to tell the person (true: they see it for themselves). */
async function perform(action: FileAction, client: GookoClient, source: FileSource, t: Translate): Promise<string | boolean> {
  switch (action) {
    case "openDefault":
      return openInDefaultApp(client, source);
    case "reveal":
      return source.path ? client.revealInFinder(source.path) : false;
    case "download": {
      const name = await downloadFile(client, source);
      return name === undefined || t("media.fileDownloaded", { name });
    }
    case "copyImage":
      await copyImageToClipboard(sourceUrls(source)[0] ?? "");
      return t("media.imageCopied");
    case "copyPath":
      await navigator.clipboard.writeText(source.path ?? source.name);
      return t("session.copied");
  }
}

/** Runs it and says how it went; `quiet` when what was clicked shows a success itself. */
async function tried(action: () => Promise<string | boolean>, failed: string, quiet = false): Promise<boolean> {
  try {
    const done = await action();
    if (done === false) toast.error(failed);
    else if (typeof done === "string" && !quiet) toast.success(done);
    return done !== false;
  } catch (err) {
    toast.error(err instanceof Error ? err.message : String(err));
    return false;
  }
}

export type FileMenuItem = MenuItem & { readonly kind: FileMenuRow["kind"] };

export interface FileActions {
  /** Builds the menu: called when one opens, as a conversation holds many files and few of their menus are opened. */
  readonly items: () => FileMenuItem[];
  /** Pass to the menu: looks for newly installed apps when it opens. */
  readonly onMenuOpenChange: (open: boolean) => void;
  readonly canOpenByDefault: boolean;
  readonly canReveal: boolean;
  /** Whether it was done; a failure has been told already. */
  readonly run: (action: FileAction, opts?: { readonly quiet?: boolean }) => Promise<boolean>;
}

/** `onPreview`: what a click does, offered first; without it the file is already open. */
export function useFileActions(
  client: GookoClient,
  source: FileSource,
  { isDir = false, onPreview }: { isDir?: boolean; onPreview?: () => void } = {},
): FileActions {
  const t = useT();
  useEffect(() => {
    if (!asked) refreshApps(client);
  }, [client]);

  const run: FileActions["run"] = (action, opts) => tried(() => perform(action, client, source, t), t("media.openInAppFailed"), opts?.quiet);
  const canOpenByDefault = opensByDefault(source, client.isLocal);
  const hasPath = Boolean(source.path);

  const itemOf = (row: FileMenuRow): MenuItem => {
    switch (row.kind) {
      case "preview":
        return { label: isDir ? t("media.openFile") : t("media.preview"), icon: isDir ? IconFolderOpen : IconEyeOpen, onSelect: onPreview };
      case "openWith":
        return {
          label: t("media.openWith"),
          icon: IconPlugin1,
          items: row.apps.map((app) => ({
            label: app.name,
            onSelect: () =>
              void tried(() => handOver(client, source, (target) => client.files.openInApp(target, app.key)), t("session.openAppFailed", { app: app.name })),
          })),
        };
      case "openDefault":
        return { label: t("media.openInApp"), icon: IconSquareArrowTopRight };
      case "reveal":
        return { label: t("media.revealInFinder"), icon: IconFolderOpen };
      case "download":
        return { label: t("media.downloadFile"), icon: IconArrowDownWall };
      case "copyImage":
        return { label: t("media.copyImage"), icon: IconImages, shortcut: onPreview ? undefined : "⌘C" };
      case "copyPath":
        return { label: t("media.copyPath"), icon: IconSquareBehindSquare1 };
    }
  };
  const items = () => {
    const { isLocal } = client;
    const rows = fileMenuRows({ kind: kindOf(source), isDir, isLocal, hasPath, opensByDefault: canOpenByDefault, apps: knownApps, open: !onPreview });
    return rows.map((row): FileMenuItem => {
      const { kind, divider } = row;
      const acts = kind === "preview" || kind === "openWith" ? {} : { onSelect: () => void run(kind) };
      return { kind, divider, ...acts, ...itemOf(row) };
    });
  };

  const onMenuOpenChange = (open: boolean) => {
    if (open) refreshApps(client);
  };
  return { items, onMenuOpenChange, canOpenByDefault, canReveal: client.isLocal && hasPath, run };
}
