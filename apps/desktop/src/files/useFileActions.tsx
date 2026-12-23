// The actions on a file and the menu that offers them (fileMenu.ts says which). On the server's own Mac an app gets the
// file itself; with the server on another machine it gets a copy of the bytes, kept in a temporary folder.
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { MenuItem } from "@/components/ui/Menu";
import { toast } from "@/components/ui/Toaster";
import { IconArrowDownWall, IconEyeOpen, IconFolderOpen, IconImages, IconPlugin1, IconSquareArrowTopRight, IconSquareBehindSquare1 } from "@/icons/central";
import blockedOpenExts from "../../electron/blocked-open-exts.json";
import type { FileAppInfo } from "../../electron/file-apps.ts";
import type { FileTarget } from "../../electron/ipc-contract.ts";
import safePreviewExts from "../../electron/safe-preview-exts.json";
import { type GookoClient, useClient } from "../client.ts";
import { copyImageToClipboard } from "../components/imageLightboxActions.ts";
import { useT } from "../i18n.ts";
import { fileMenuRows } from "./fileMenu.ts";
import { type FileSource, fileNameFor, kindOf, openSource, saveBlob, sourceUrls } from "./fileSource.ts";

const BLOCKED_OPEN_EXTS = new Set(blockedOpenExts);
const SAFE_PREVIEW_EXTS = new Set(safePreviewExts);
/** The largest copy the main process keeps for another app (electron/os-bridge.ts). */
const MAX_COPY_BYTES = 200 * 1024 * 1024;

const extOf = (name: string) => {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot).toLowerCase();
};

/** Whether the file may go to its default app: the main process refuses the same extensions (os-bridge.ts). */
function opensByDefault(source: FileSource, isLocal: boolean): boolean {
  const kind = kindOf(source);
  if (kind === "svg" || BLOCKED_OPEN_EXTS.has(extOf(source.name))) return false;
  return kind === "image" || kind === "video" || (isLocal && Boolean(source.path)) || SAFE_PREVIEW_EXTS.has(extOf(source.name));
}

/** Gives the file to the main process: by path, else as bytes; false when it took neither. */
async function handOver(client: GookoClient, source: FileSource, give: (target: FileTarget) => Promise<boolean>): Promise<boolean> {
  if (client.isLocal && source.path && (await give({ path: source.path }))) return true;
  if ((source.size ?? 0) > MAX_COPY_BYTES) return false;
  const { response, mediaType } = await openSource(source);
  if (Number(response.headers.get("content-length")) > MAX_COPY_BYTES) {
    void response.body?.cancel().catch(() => undefined);
    return false;
  }
  return give({ name: fileNameFor(source.name, mediaType), bytes: new Uint8Array(await response.arrayBuffer()) });
}

export const quickLook = (client: GookoClient, source: FileSource) => handOver(client, source, (target) => client.files.quickLook(target));

export async function openInDefaultApp(client: GookoClient, source: FileSource): Promise<boolean> {
  if (!opensByDefault(source, client.isLocal)) return false;
  return handOver(client, source, (target) =>
    "path" in target
      ? client.openLocalPath(target.path)
      : SAFE_PREVIEW_EXTS.has(extOf(target.name))
        ? client.files.openCopy(target.name, target.bytes)
        : Promise.resolve(false),
  );
}

/** Saves the file to Downloads and returns the name it got. */
async function downloadFile(source: FileSource): Promise<string> {
  const { response, mediaType } = await openSource(source);
  const name = fileNameFor(source.name, mediaType);
  saveBlob(await response.blob(), name);
  return name;
}

// The apps this Mac has, asked once when the first file shows and again whenever a menu opens (the main process keeps
// the answer for half a minute).
let knownApps: readonly FileAppInfo[] = [];
let asked = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
function refreshApps(client: GookoClient): void {
  asked = true;
  void client.files.apps().then((apps) => {
    if (apps.map((a) => a.key).join() === knownApps.map((a) => a.key).join()) return;
    knownApps = apps;
    for (const listener of listeners) listener();
  });
}

export interface FileActions {
  readonly items: MenuItem[];
  /** Pass to the menu: looks for newly installed apps when it opens. */
  readonly onMenuOpenChange: (open: boolean) => void;
  readonly canOpenByDefault: boolean;
  readonly canReveal: boolean;
  readonly run: (action: "openDefault" | "reveal" | "download" | "copyImage" | "copyPath") => Promise<void>;
}

/** `onPreview`: what a click does, offered first; without it the file is already open. */
export function useFileActions(
  client: GookoClient,
  source: FileSource,
  { isDir = false, onPreview }: { isDir?: boolean; onPreview?: () => void } = {},
): FileActions {
  const t = useT();
  const isLocal = useClient(client, () => client.isLocal);
  const apps = useSyncExternalStore(subscribe, () => knownApps);
  useEffect(() => {
    if (!asked) refreshApps(client);
  }, [client]);

  const { name, path } = source;
  const tried = useCallback(async (action: () => Promise<boolean>, failed: string) => {
    try {
      if (!(await action())) toast.error(failed);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const run = useCallback<FileActions["run"]>(
    (action) => {
      const failed = t("media.openInAppFailed");
      if (action === "openDefault") return tried(() => openInDefaultApp(client, source), failed);
      if (action === "reveal") return tried(async () => Boolean(path) && client.revealInFinder(path ?? ""), failed);
      if (action === "download") {
        return tried(async () => {
          toast.success(t("media.fileDownloaded", { name: await downloadFile(source) }));
          return true;
        }, failed);
      }
      if (action === "copyImage") {
        return tried(async () => {
          await copyImageToClipboard(sourceUrls(source)[0] ?? "");
          toast.success(t("media.imageCopied"));
          return true;
        }, failed);
      }
      return tried(async () => {
        await navigator.clipboard.writeText(path ?? name);
        toast.success(t("session.copied"));
        return true;
      }, failed);
    },
    [client, source, name, path, t, tried],
  );

  const canOpenByDefault = opensByDefault(source, isLocal);
  const items = useMemo<MenuItem[]>(() => {
    const rows = fileMenuRows({
      kind: kindOf(source),
      isDir,
      isLocal,
      hasPath: Boolean(path),
      opensByDefault: canOpenByDefault,
      apps,
      open: !onPreview,
    });
    return rows.map((row): MenuItem => {
      const { divider } = row;
      switch (row.kind) {
        case "preview":
          return isDir
            ? { label: t("media.openFile"), icon: IconFolderOpen, divider, onSelect: onPreview }
            : { label: t("media.preview"), icon: IconEyeOpen, divider, onSelect: onPreview };
        case "openDefault":
          return { label: t("media.openInApp"), icon: IconSquareArrowTopRight, divider, onSelect: () => void run("openDefault") };
        case "openWith":
          return {
            label: t("media.openWith"),
            icon: IconPlugin1,
            divider,
            items: row.apps.map((app) => ({
              label: app.name,
              onSelect: () =>
                void tried(() => handOver(client, source, (target) => client.files.openInApp(target, app.key)), t("session.openAppFailed", { app: app.name })),
            })),
          };
        case "reveal":
          return { label: t("media.revealInFinder"), icon: IconFolderOpen, divider, onSelect: () => void run("reveal") };
        case "download":
          return { label: t("media.downloadFile"), icon: IconArrowDownWall, divider, onSelect: () => void run("download") };
        case "copyImage":
          return { label: t("media.copyImage"), icon: IconImages, divider, shortcut: onPreview ? undefined : "⌘C", onSelect: () => void run("copyImage") };
        default:
          return { label: t("media.copyPath"), icon: IconSquareBehindSquare1, divider, onSelect: () => void run("copyPath") };
      }
    });
  }, [client, source, isDir, isLocal, path, canOpenByDefault, apps, onPreview, run, tried, t]);

  const onMenuOpenChange = useCallback(
    (open: boolean) => {
      if (open) refreshApps(client);
    },
    [client],
  );
  return { items, onMenuOpenChange, canOpenByDefault, canReveal: isLocal && Boolean(path), run };
}
