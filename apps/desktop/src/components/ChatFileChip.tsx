// Clickable file chip / Markdown link. Prefers live host file over `gooko-file://fs/?path=...` when `sourcePath` is
// present, transparently falling back to immutable `gooko-file://files/<id>` when moved/deleted or offline.
// Dispatches by kind: image -> fullscreen ImageLightbox, text/code -> CodeBlock Dialog, PDF/Office/etc. -> host app.
// Right-click: open or download.

import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/Button";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { Dialog } from "@/components/ui/Dialog";
import { ContextMenu, type ContextMenuItem } from "@/components/ui/Menu";
import { Spinner } from "@/components/ui/Spinner";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowDownWall, IconFileText, IconFolderOpen, IconSquareArrowTopRight } from "@/icons/central";
import { radii } from "@/theme/tokens.stylex";
import type { FileObject } from "../../../../src/protocol.ts";
import { resolveFileIconKind } from "../../../../src/shared/link-icons.ts";
import blockedOpenExts from "../../electron/blocked-open-exts.json";
import safePreviewExts from "../../electron/safe-preview-exts.json";
import { type GookoClient, useClient } from "../client.ts";
import { fileResolver, isSvgMime } from "../files/resolver.ts";
import { formatBytes } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { sharedStyles } from "../theme/shared.styles.ts";
import { colors, shadows } from "../theme/tokens.stylex.ts";
import { HostDirDialog } from "./HostDirDialog.tsx";
import { ImageLightbox } from "./LazyImageLightbox.tsx";
import { LinkBrandIcon } from "./LinkBrandIcon.tsx";
import { mediaStyles } from "./media.styles.ts";

/** A fetched file: its bytes, and its text when it is small enough to show. */
interface HostFile {
  readonly path?: string;
  readonly name: string;
  readonly mimeType: string;
  readonly kind: "image" | "text" | "binary";
  readonly blob: Blob;
  readonly text?: string;
  /** The original live path was unavailable (404/offline): fell back to immutable CAS copy `/v1/files/:id`. */
  readonly copy?: boolean;
}

// Shown in the lightbox (bitmap images only; SVG previews safely as source code in <CodeBlock> and never launches externally).
const IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp"]);
const TEXT_TYPES = new Set(["image/svg+xml", "application/json", "application/xml", "application/yaml", "application/toml", "application/sql"]);
const MAX_TEXT_PREVIEW_BYTES = 512 * 1024;
/** Files that open in their own app, not here: on the host Mac they open without being fetched first. */
const OWN_APP_FILE = /\.(?:html?|pdf|docx?|xlsx?|pptx?|key|numbers|pages|zip|mp4|mov|m4v|webm|mp3|m4a|wav|aac)$/i;
const WEB_PAGE = /\.html?$/i;

/** The message of a failed `gooko-file://` answer: the server's `{ error }`, or the proxy's plain text. */
async function failure(res: Response): Promise<string> {
  const body = await res.text().catch(() => "");
  try {
    return (JSON.parse(body) as { error?: string }).error ?? body;
  } catch {
    return body || `HTTP ${res.status}`;
  }
}

async function decodeFetchedFile(
  res: Response,
  fallbackPath: string | undefined,
  name: string,
  fallbackMime: string | undefined,
  copy: boolean,
): Promise<HostFile> {
  const blob = await res.blob();
  const rawMime = res.headers.get("content-type") ?? fallbackMime ?? "application/octet-stream";
  const mimeType = rawMime.split(";")[0]?.trim().toLowerCase() || "application/octet-stream";
  const textual = (mimeType.startsWith("text/") || TEXT_TYPES.has(mimeType)) && blob.size <= MAX_TEXT_PREVIEW_BYTES;
  const kind = IMAGES.has(mimeType) ? "image" : textual ? "text" : "binary";
  const real = res.headers.get("x-gooko-path");
  return {
    path: real ? decodeURIComponent(real) : fallbackPath,
    name,
    mimeType,
    kind,
    blob,
    ...(textual ? { text: await blob.text() } : {}),
    ...(copy ? { copy: true } : {}),
  };
}

async function fetchHostFile(sourcePath: string | undefined, fileId: string | undefined, name: string, fallbackMime: string | undefined): Promise<HostFile> {
  const immutableUrl = fileId ? fileResolver.fileUrl(fileId) : undefined;
  if (sourcePath) {
    let liveErr: string | undefined;
    try {
      const liveRes = await fetch(fileResolver.fsUrl(sourcePath, "file"));
      if (liveRes.ok) {
        return await decodeFetchedFile(liveRes, sourcePath, name, fallbackMime, false);
      }
      liveErr = await failure(liveRes);
    } catch (err) {
      liveErr = err instanceof Error ? err.message : String(err);
    }
    if (immutableUrl) {
      const copyRes = await fetch(immutableUrl);
      if (copyRes.ok) {
        return await decodeFetchedFile(copyRes, sourcePath, name, fallbackMime, true);
      }
      throw new Error(await failure(copyRes));
    }
    throw new Error(liveErr ?? "unavailable");
  }
  if (immutableUrl) {
    const res = await fetch(immutableUrl);
    if (!res.ok) throw new Error(await failure(res));
    return await decodeFetchedFile(res, undefined, name, fallbackMime, false);
  }
  throw new Error("unavailable");
}

/** A text file's code, colored for its extension (Shiki, as in replies) once the grammar has loaded. */
function FilePreviewCode({ name, text }: { name: string; text: string }) {
  const ext = name.includes(".") ? name.split(".").pop()?.toLowerCase() : undefined;
  return <CodeBlock code={text} filename={name} language={ext} showLineNumbers />;
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export interface ChatFileChipProps {
  client: GookoClient;
  /** Optional `FileObject` for immutable CAS files (user uploads or archived markdown files). */
  file?: FileObject;
  /** Fallback 64-hex file ID when `file` metadata is not embedded. */
  fileId?: string;
  /** Host path for live files/directories (`gooko://fs`) or `file.sourcePath`. */
  path?: string;
  isDir?: boolean;
  line?: number;
  name?: string;
  label?: ReactNode;
  size?: number;
  variant: "chip" | "inline";
}

const BLOCKED_OPEN_EXTS = new Set(blockedOpenExts);
const SAFE_PREVIEW_EXTS = new Set(safePreviewExts);
/** The most `openMediaInApp` takes (electron/os-bridge.ts). */
const MAX_OPEN_IN_APP_BYTES = 200 * 1024 * 1024;

const extOf = (filename: string) => {
  const dot = filename.lastIndexOf(".");
  return dot < 0 ? "" : filename.slice(dot).toLowerCase();
};

function isBlockedOpenFile(filename: string, mimeType?: string): boolean {
  return BLOCKED_OPEN_EXTS.has(extOf(filename)) || /\.svg$/i.test(filename) || (mimeType ? isSvgMime(mimeType) : false);
}

export function ChatFileChip({ client, file, fileId, path, isDir, name, label, size, variant }: ChatFileChipProps) {
  const t = useT();
  const isLocal = useClient(client, () => client.isLocal);
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<HostFile | null>(null);
  const [dirOpen, setDirOpen] = useState(false);
  const [openingExt, setOpeningExt] = useState(false);
  const sourcePath = path ?? file?.sourcePath;
  const resolvedFileId = file?.id ?? fileId;
  const effectiveSize = size ?? file?.size;
  const displayName =
    name || file?.name || (sourcePath ? sourcePath.replace(/\/+$/, "").split("/").pop() || sourcePath : resolvedFileId?.slice(0, 12) || "file");
  const tooltipText = sourcePath || displayName;

  const withFile = async (action: (fetched: HostFile) => Promise<void> | void) => {
    if (loading) return;
    setLoading(true);
    try {
      const fetched = await fetchHostFile(sourcePath, resolvedFileId, displayName, file?.mediaType);
      if (fetched.copy) toast.info(t("media.fileKeptCopy"));
      await action(fetched);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const download = (fetched: HostFile) => {
    triggerDownload(fetched.blob, fetched.name);
    toast.success(t("media.fileDownloaded", { name: fetched.name }));
  };

  const open = async (fetched: HostFile) => {
    const page = WEB_PAGE.test(fetched.name);
    if (fetched.kind !== "binary" && !page) return setPreview(fetched);
    if (!isBlockedOpenFile(fetched.name, fetched.mimeType)) {
      if (isLocal && fetched.path && !fetched.copy && (await client.openLocalPath(fetched.path))) return;
      if (SAFE_PREVIEW_EXTS.has(extOf(fetched.name)) && fetched.blob.size <= MAX_OPEN_IN_APP_BYTES) {
        if (await client.openMediaInApp(fetched.name, new Uint8Array(await fetched.blob.arrayBuffer()))) return;
      }
    }
    if (page && fetched.kind === "text") return setPreview(fetched);
    download(fetched);
  };

  const openFile = async () => {
    if (loading) return;
    if (isDir) {
      if (!sourcePath) return;
      if (isLocal && (await client.openLocalPath(sourcePath))) return;
      if (!client.hasFileProtocol) {
        toast.error(t("media.unavailable"));
        return;
      }
      setDirOpen(true);
      return;
    }
    if (isLocal && sourcePath && OWN_APP_FILE.test(displayName) && !isBlockedOpenFile(displayName, file?.mediaType) && (await client.openLocalPath(sourcePath)))
      return;
    await withFile(open);
  };

  const menuItems: ContextMenuItem[] = isDir
    ? [{ label: t("media.openFile"), icon: IconFolderOpen, onSelect: () => void openFile() }]
    : [
        { label: t("media.openFile"), icon: IconSquareArrowTopRight, onSelect: () => void openFile() },
        { label: t("media.downloadFile"), icon: IconArrowDownWall, onSelect: () => void withFile(download) },
      ];

  const openTextInApp = async () => {
    if (preview?.kind !== "text" || preview.text === undefined) return;
    setOpeningExt(true);
    try {
      if (isLocal && preview.path && !preview.copy) {
        const openedDirect = await client.openLocalPath(preview.path);
        if (openedDirect) return;
      }
      const ok = await client.openMediaInApp(preview.name, new TextEncoder().encode(preview.text));
      if (!ok) toast.error(t("media.openInAppFailed"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setOpeningExt(false);
    }
  };

  const revealLocal = async () => {
    if (!preview?.path) return;
    const ok = await client.revealInFinder(preview.path);
    if (!ok) toast.error(t("media.openInAppFailed"));
  };

  const fileIconKind = isDir ? undefined : resolveFileIconKind(displayName || sourcePath || "");
  const fileGlyph = isDir ? (
    <Icon icon={IconFolderOpen} size={12} />
  ) : fileIconKind ? (
    <LinkBrandIcon kind={fileIconKind} className={stylex.props(styles.fileIcon).className} />
  ) : (
    <Icon icon={IconFileText} size={12} />
  );
  const imageBlob = preview?.kind === "image" ? preview.blob : undefined;
  const imageUrl = useMemo(() => (imageBlob ? URL.createObjectURL(imageBlob) : undefined), [imageBlob]);
  useEffect(() => () => (imageUrl ? URL.revokeObjectURL(imageUrl) : undefined), [imageUrl]);
  const glyph = <span {...stylex.props(styles.glyph)}>{loading ? <Spinner size={13} /> : fileGlyph}</span>;

  return (
    <>
      <ContextMenu aria-label={displayName} items={menuItems}>
        <span {...stylex.props(styles.menuArea)}>
          {variant === "inline" ? (
            <Tooltip content={tooltipText}>
              <button type="button" {...stylex.props(mediaStyles.fileLink)} aria-busy={loading} onClick={() => void openFile()}>
                {glyph}
                <span>{label ?? displayName}</span>
              </button>
            </Tooltip>
          ) : (
            <Tooltip content={tooltipText}>
              <button type="button" {...stylex.props(styles.chip, styles.chipBtn)} aria-busy={loading} onClick={() => void openFile()}>
                {glyph}
                <span {...stylex.props(styles.chipName)}>{displayName}</span>
                {effectiveSize && effectiveSize > 0 ? <span {...stylex.props(styles.chipSize)}>{formatBytes(effectiveSize)}</span> : null}
              </button>
            </Tooltip>
          )}
        </span>
      </ContextMenu>

      {dirOpen && sourcePath && (
        <HostDirDialog
          rootPath={sourcePath}
          onClose={() => setDirOpen(false)}
          renderFile={(entry, childPath) => <ChatFileChip client={client} path={childPath} name={entry.name} size={entry.size} variant="chip" />}
        />
      )}

      {imageUrl && (
        <ImageLightbox
          open={Boolean(preview)}
          onOpenChange={(next) => {
            if (!next) setPreview(null);
          }}
          client={client}
          url={imageUrl}
          name={preview?.name ?? displayName}
          hostPath={preview?.copy ? undefined : preview?.path}
          meta={preview ? formatBytes(preview.blob.size) : undefined}
        />
      )}

      {preview?.kind === "text" &&
        createPortal(
          <Dialog
            open
            onOpenChange={(next) => {
              if (!next) setPreview(null);
            }}
            title={preview.copy ? `${preview.name} (${t("media.fileKeptCopy")})` : preview.name}
            description={`${preview.mimeType} · ${formatBytes(preview.blob.size)}`}
            size="lg"
            closeLabel={t("common.close")}
            footer={
              <div {...stylex.props(styles.dialogFoot)}>
                <span {...stylex.props(sharedStyles.mono, styles.dialogPath)} title={preview.path ?? preview.name}>
                  {preview.path ?? preview.name}
                </span>
                <div {...stylex.props(styles.dialogActions)}>
                  {isLocal && preview.path && !preview.copy && (
                    <Button size="sm" variant="secondary" icon={<Icon icon={IconFolderOpen} size={14} />} onClick={() => void revealLocal()}>
                      {t("media.revealInFinder")}
                    </Button>
                  )}
                  {!isBlockedOpenFile(preview.name, preview.mimeType) && (
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Icon icon={IconSquareArrowTopRight} size={14} />}
                      loading={openingExt}
                      onClick={() => void openTextInApp()}
                    >
                      {t("media.openInApp")}
                    </Button>
                  )}
                  <Button size="sm" variant="secondary" icon={<Icon icon={IconArrowDownWall} size={14} />} onClick={() => download(preview)}>
                    {t("media.downloadFile")}
                  </Button>
                </div>
              </div>
            }
          >
            <FilePreviewCode name={preview.name} text={preview.text ?? ""} />
          </Dialog>,
          document.body,
        )}
    </>
  );
}

const styles = stylex.create({
  menuArea: {
    display: "contents",
  },
  glyph: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: 13,
    height: 13,
  },
  fileIcon: {
    display: "inline-block",
    width: 13,
    height: 13,
    flexShrink: 0,
  },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    maxWidth: 260,
    paddingBlock: 5,
    paddingInline: 10,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: colors.card,
    boxShadow: shadows.card,
    fontFamily: "inherit",
    fontSize: 12,
    lineHeight: "inherit",
    color: colors.ink,
  },
  chipBtn: {
    backgroundColor: {
      default: colors.card,
      ":hover": colors.hover,
    },
    transitionProperty: "background-color",
    transitionDuration: "120ms",
    transitionTimingFunction: "ease",
  },
  chipName: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontWeight: 500,
  },
  chipSize: {
    flexShrink: 0,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  dialogFoot: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    width: "100%",
  },
  dialogActions: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: 8,
  },
  dialogPath: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: 11,
    color: colors.muted,
  },
});
