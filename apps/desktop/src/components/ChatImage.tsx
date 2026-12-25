// Constrained chat image thumbnail loaded via `gooko-file://` (immutable CAS blob/thumb or live `/v1/fs`),
// with tall-screenshot top crop, SVG safe sizing, compact reserve box, and fullscreen zoomable ImageLightbox.

import * as stylex from "@stylexjs/stylex";
import { memo, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { ContextMenu } from "@/components/ui/Menu";
import { IconImages } from "@/icons/central";
import { radii } from "@/theme/tokens.stylex";
import type { FileObject } from "../../../../src/protocol.ts";
import { isOversizedImage, isTallImage, TALL_IMAGE_BOX } from "../../../../src/shared/file-preview.ts";
import { type GookoClient, useClient } from "../client.ts";
import type { FileSource } from "../files/fileSource.ts";
import { fileResolver, isSvgMime } from "../files/resolver.ts";
import { useFileActions } from "../files/useFileActions.tsx";
import { formatBytes } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { colors } from "../theme/tokens.stylex.ts";
import { ChatFileChip } from "./ChatFileChip.tsx";
import { CopyButton } from "./CopyButton.tsx";
import { useImageGallery } from "./imageGallery.tsx";
import { ImageLightbox } from "./LazyImageLightbox.tsx";
import { mediaStyles } from "./media.styles.ts";

interface ResolvedImage {
  readonly url: string;
  readonly fullUrl?: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size?: number;
  readonly hostPath?: string;
  readonly isProtocol: boolean;
}

/** In a strip of pictures (156 px high), or small under a closed result card (72 px); else as large as the text allows. */
export type ChatImageSize = "strip" | "thumb";

/** Of each: how high, and how narrow and wide it may be. */
const STRIP: Record<ChatImageSize, { height: number; min: number; max: number }> = {
  strip: { height: 156, min: 72, max: 340 },
  thumb: { height: 72, min: 40, max: 128 },
};

export interface ChatImageProps {
  client: GookoClient;
  /** Content-addressed 64-hex file ID (served over `gooko-file://files/<id>`). */
  fileId?: string;
  /** File metadata from the entry (`FileObject`). */
  file?: FileObject;
  /** Live host path for `gooko://fs?path=...` images before deferred archiving completes. */
  fsPath?: string;
  /** Optional direct URL (`data:`, `blob:`, or mock URL). */
  src?: string;
  alt?: string;
  mimeType?: string;
  size?: ChatImageSize;
  /** Known natural dimensions, used to reserve exact box height and prevent scroll jumps. */
  width?: number;
  height?: number;
  /** Instead of the lightbox (a video's poster opens the player); the picture then stays out of the gallery. */
  onOpen?: () => void;
  /** `onOpen` opens more of the conversation in place: it then stops following its end, as for any disclosure. */
  opensBelow?: boolean;
  /** Drawn over the picture (a video's play mark), and its accessible name. */
  overlay?: ReactNode;
  openLabel?: string;
  /** Shown instead of the error chip when the picture cannot load. */
  fallback?: ReactNode;
}

export const ChatImage = memo(function ChatImage({
  client,
  fileId,
  file,
  fsPath,
  src,
  alt,
  mimeType,
  size,
  width,
  height,
  onOpen,
  opensBelow,
  overlay,
  openLabel,
  fallback,
}: ChatImageProps) {
  const t = useT();
  const connStatus = useClient(client, () => client.status);
  const gallery = useImageGallery();
  const instanceId = useId();
  const resolvedFileId = fileId ?? file?.id;
  const galleryId = resolvedFileId ? `file:${resolvedFileId}` : instanceId;
  const btnRef = useRef<HTMLButtonElement>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [errorState, setErrorState] = useState<{ url?: string; message: string } | null>(null);
  const [open, setOpen] = useState(false);

  const effectiveMime = mimeType ?? file?.mediaType ?? "image/png";
  const effectiveWidth = width ?? file?.width;
  const effectiveHeight = height ?? file?.height;
  const effectiveHostPath = fsPath ?? file?.sourcePath;

  const resolved = useMemo<ResolvedImage | null>(() => {
    if (resolvedFileId) {
      const thumbUrl = fileResolver.thumbUrl(resolvedFileId);
      const fullUrl = fileResolver.fileUrl(resolvedFileId);
      if (thumbUrl && fullUrl) {
        const name = file?.name || effectiveHostPath?.split("/").pop() || alt || "image";
        return {
          url: thumbUrl,
          fullUrl,
          name,
          mimeType: effectiveMime,
          size: file?.size,
          hostPath: effectiveHostPath,
          isProtocol: true,
        };
      }
    }
    if (fsPath) {
      const url = fileResolver.fsUrl(fsPath, "file");
      const name = fsPath.split("/").pop() || alt || "image";
      return {
        url,
        name,
        mimeType: effectiveMime,
        hostPath: fsPath,
        isProtocol: true,
      };
    }
    if (src) {
      return {
        url: src,
        name: file?.name || alt || "image",
        mimeType: effectiveMime,
        size: file?.size,
        hostPath: effectiveHostPath,
        isProtocol: src.startsWith("gooko-file://"),
      };
    }
    return null;
  }, [resolvedFileId, file?.name, file?.size, effectiveHostPath, alt, effectiveMime, fsPath, src]);

  const resolvedUrl = resolved?.url;
  const knownDims = effectiveWidth && effectiveHeight && effectiveWidth > 0 && effectiveHeight > 0 ? { w: effectiveWidth, h: effectiveHeight } : null;
  const [loadedDimsState, setLoadedDimsState] = useState<{ url?: string; w: number; h: number } | null>(null);
  const loadedDims = loadedDimsState && loadedDimsState.url === resolvedUrl ? loadedDimsState : null;
  const dims = knownDims ?? loadedDims;

  const error = errorState && errorState.url === resolvedUrl ? errorState.message : null;

  // Retry `gooko-file://` images that failed while offline only on an actual reconnect transition.
  const prevConnStatusRef = useRef(connStatus);
  useEffect(() => {
    const prev = prevConnStatusRef.current;
    prevConnStatusRef.current = connStatus;
    if (prev !== "connected" && connStatus === "connected" && resolved?.isProtocol && error) {
      setErrorState(null);
      setRetryNonce((n) => n + 1);
    }
  }, [resolved?.isProtocol, connStatus, error]);

  const isSvg = Boolean(resolved && (isSvgMime(resolved.mimeType) || /\.svg$/i.test(resolved.name) || (fsPath ? /\.svg$/i.test(fsPath) : false)));
  const metaParts = [dims ? `${dims.w} × ${dims.h}` : undefined, resolved?.size ? formatBytes(resolved.size) : undefined].filter(Boolean);
  const metaText = metaParts.length ? metaParts.join(" · ") : undefined;
  const oversized = isOversizedImage(dims?.w, dims?.h);

  useEffect(() => {
    if (!gallery || !resolved || error || onOpen || isSvg) return;
    gallery.register(
      {
        id: galleryId,
        element: btnRef.current,
        url: resolved.fullUrl ?? resolved.url,
        ...(resolved.fullUrl ? { thumbUrl: resolved.url } : {}),
        name: resolved.name,
        ...(alt ? { alt } : {}),
        ...(metaText ? { meta: metaText } : {}),
        ...(resolved.hostPath ? { hostPath: resolved.hostPath } : {}),
        ...(oversized ? { oversized } : {}),
      },
      instanceId,
    );
    return () => gallery.unregister(galleryId, instanceId);
  }, [gallery, galleryId, instanceId, resolved, error, alt, metaText, oversized, onOpen, isSvg]);

  const openIt = () => {
    if (onOpen) onOpen();
    else if (gallery) gallery.open(galleryId, instanceId);
    else setOpen(true);
  };
  const source = useMemo<FileSource>(
    () => ({
      name: resolved?.name ?? "image",
      path: resolved?.hostPath,
      fileId: resolvedFileId,
      url: resolved && !fsPath ? (resolved.fullUrl ?? resolved.url) : undefined,
      mediaType: effectiveMime,
      size: resolved?.size,
    }),
    [resolved, resolvedFileId, fsPath, effectiveMime],
  );
  const actions = useFileActions(client, source);

  if (!resolved) {
    if (fallback) return fallback;
    const label = alt || t("media.unavailable");
    return (
      <span {...stylex.props(styles.error)} title={t("media.unavailable")}>
        <Icon icon={IconImages} />
        <span {...stylex.props(styles.errorText)}>{label}</span>
      </span>
    );
  }

  // Not drawn in place, where its size and colors are a stranger's: its preview draws it.
  if (isSvg) {
    if (fallback) return fallback;
    return <ChatFileChip client={client} file={file} fileId={resolvedFileId} path={effectiveHostPath} name={resolved.name} variant="chip" />;
  }

  if (error && fallback) return fallback;
  if (error) {
    const label = alt || resolved.name || t("media.unavailable");
    const copyVal = effectiveHostPath || src || "";
    return (
      <span {...stylex.props(styles.error)} title={error}>
        <Icon icon={IconImages} />
        <span {...stylex.props(styles.errorText)}>{label}</span>
        {error !== label && <span {...stylex.props(styles.errorWhy)}>{error}</span>}
        {copyVal && <CopyButton value={copyVal} label={t("media.copyPath")} />}
      </span>
    );
  }

  const caption = alt || resolved.name;
  const isTall = Boolean(dims && isTallImage(dims.w, dims.h));
  const reserveBox = knownDims && !isTall && !size ? knownDims : null;
  const strip = size && STRIP[size];
  const compactReserveWidth =
    strip && knownDims && !isTall ? Math.max(strip.min, Math.min(strip.max, Math.round(strip.height * (knownDims.w / knownDims.h)))) : null;
  const imgSrc = resolved.isProtocol && retryNonce > 0 ? `${resolved.url}${resolved.url.includes("?") ? "&" : "?"}r=${retryNonce}` : resolved.url;

  return (
    <>
      <ContextMenu aria-label={caption} items={actions.items} onOpenChange={actions.onMenuOpenChange}>
        <button
          ref={btnRef}
          type="button"
          {...stylex.props(styles.btn, !onOpen && styles.btnZoom, size && styles.btnCompact, size === "thumb" && styles.btnThumb)}
          data-tall={isTall || undefined}
          data-chat-image={onOpen ? undefined : (resolved.fullUrl ?? resolved.url)}
          onClick={openIt}
          aria-expanded={opensBelow ? false : undefined}
          aria-label={openLabel ?? t("media.zoom", { name: caption })}
        >
          <img
            loading="lazy"
            src={imgSrc}
            alt={caption}
            width={dims?.w}
            height={dims?.h}
            draggable={false}
            {...stylex.props(
              styles.img,
              reserveBox && styles.imgBox(reserveBox.w, reserveBox.h),
              isTall && styles.imgTall(TALL_IMAGE_BOX),
              size && styles.imgCompact,
              size && !isTall && !knownDims && (size === "thumb" ? styles.imgThumbFallback : styles.imgCompactFallback),
              compactReserveWidth !== null && styles.imgCompactWidth(compactReserveWidth),
              size && isTall && styles.imgCompactTall,
              size === "thumb" && isTall && styles.imgThumbTall,
            )}
            onLoad={(e) => {
              if (knownDims || resolved.fullUrl) return;
              const img = e.currentTarget;
              // A live file has no thumbnail: past this size it is named, not drawn.
              if (isOversizedImage(img.naturalWidth, img.naturalHeight)) return setErrorState({ url: resolvedUrl, message: t("media.imageTooLarge") });
              if (img.naturalWidth && img.naturalHeight && (loadedDims?.w !== img.naturalWidth || loadedDims?.h !== img.naturalHeight)) {
                setLoadedDimsState({ url: resolvedUrl, w: img.naturalWidth, h: img.naturalHeight });
              }
            }}
            onError={() => setErrorState({ url: resolvedUrl, message: t(oversized ? "media.imageTooLarge" : "media.unavailable") })}
          />
          {isTall && !onOpen && size !== "thumb" && (
            <span {...stylex.props(mediaStyles.cornerLabel)} aria-hidden="true">
              {t("media.longImage")}
            </span>
          )}
          {overlay}
        </button>
      </ContextMenu>

      {!gallery && open && (
        <ImageLightbox
          open={open}
          onOpenChange={setOpen}
          client={client}
          url={resolved.fullUrl ?? resolved.url}
          thumbUrl={resolved.fullUrl ? resolved.url : undefined}
          name={resolved.name}
          alt={alt}
          hostPath={resolved.hostPath}
          meta={metaText}
          oversized={oversized}
          origin={() => btnRef.current}
        />
      )}
    </>
  );
});

const styles = stylex.create({
  btn: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: "fit-content",
    maxWidth: "min(100%, 480px)",
    marginBlock: 8,
    marginInline: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.xs,
    overflow: "hidden",
    backgroundColor: colors.tray,
    "::after": {
      content: '""',
      position: "absolute",
      inset: 0,
      borderRadius: "inherit",
      pointerEvents: "none",
      boxShadow: `inset 0 0 0 0.5px ${colors.imgHairline}`,
    },
  },
  btnZoom: {
    cursor: {
      default: "zoom-in",
      ":disabled": "default",
    },
  },
  btnCompact: {
    display: "inline-flex",
    height: 156,
    maxWidth: "min(100%, 340px)",
    marginBlock: 0,
    marginInline: 0,
    borderRadius: radii.xs,
  },
  btnThumb: {
    height: 72,
    maxWidth: 128,
    minWidth: 0,
    flexShrink: 1,
  },
  img: {
    display: "block",
    maxWidth: "100%",
    maxHeight: "min(40vh, 360px)",
    width: "auto",
    height: "auto",
    objectFit: "contain",
  },
  imgBox: (w: number, h: number) => ({
    // By its height, in whole pixels as the lines around it are (markdown.css).
    width: `calc(max(1px, round(down, min(${h}px, ${(480 * h) / w}px, 40vh, 360px), 1px)) * ${w / h})`,
    aspectRatio: `${w} / ${h}`,
  }),
  imgTall: (side: number) => ({
    width: side,
    height: side,
    objectFit: "cover",
    objectPosition: "top",
  }),
  imgCompact: {
    height: "100%",
    width: "auto",
    maxWidth: "100%",
    maxHeight: "none",
    objectFit: "cover",
  },
  imgCompactFallback: {
    minWidth: 112,
  },
  imgCompactWidth: (w: number) => ({
    width: w,
  }),
  imgCompactTall: {
    width: 112,
    height: "100%",
    objectFit: "cover",
    objectPosition: "top",
  },
  imgThumbFallback: {
    width: 96,
  },
  imgThumbTall: {
    width: 52,
  },
  error: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    width: "fit-content",
    maxWidth: "100%",
    marginBlock: 6,
    marginInline: 0,
    paddingBlock: 6,
    paddingInline: 10,
    borderRadius: radii.sm,
    backgroundColor: colors.tray,
    boxShadow: `inset 0 0 0 0.5px ${colors.line}`,
    fontSize: 12,
    color: colors.muted,
  },
  errorText: {
    color: colors.ink,
    fontWeight: 500,
  },
  errorWhy: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});
