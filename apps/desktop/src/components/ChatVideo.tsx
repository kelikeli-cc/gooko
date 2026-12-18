// A video in a message (uploaded or linked via `gooko://files/<id>`): its poster (`?variant=thumb`) with a play mark
// and length; a click opens a dark full-window player streaming HTTP 206 Range directly over `gooko-file://files/<id>`.

import * as stylex from "@stylexjs/stylex";
import { memo, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowDownWall, IconCrossMedium, IconPlay, IconVideo } from "@/icons/central";
import { type GookoClient, useClient } from "../client.ts";
import { fileResolver } from "../files/resolver.ts";
import { formatClock } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { colors, overlay, radii } from "../theme/tokens.stylex.ts";
import { ChatImage } from "./ChatImage.tsx";
import { handleFocusTrapTab } from "./focusTrap.ts";
import { lightboxStyles } from "./ImageLightbox.styles.ts";
import { isPlatformCloseChord, useMediaOverlay } from "./mediaOverlay.ts";

export interface ChatVideoProps {
  client: GookoClient;
  fileId: string;
  name?: string;
  durationMs?: number;
  width?: number;
  height?: number;
  compact?: boolean;
}

export const ChatVideo = memo(function ChatVideo({ client, fileId, name, durationMs, width, height, compact }: ChatVideoProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const label = name ? t("media.playVideoNamed", { name }) : t("media.playVideo");
  const length = durationMs ? formatClock(durationMs) : undefined;
  return (
    <>
      <ChatImage
        client={client}
        fileId={fileId}
        alt={name || "video"}
        width={width}
        height={height}
        compact={compact}
        onOpen={() => setOpen(true)}
        openLabel={label}
        overlay={
          <>
            <span {...stylex.props(styles.play)} aria-hidden="true">
              <Icon icon={IconPlay} size={16} />
            </span>
            {length && (
              <span {...stylex.props(styles.length)} aria-hidden="true">
                {length}
              </span>
            )}
          </>
        }
        fallback={
          <button type="button" {...stylex.props(styles.tile)} onClick={() => setOpen(true)} aria-label={label}>
            <Icon icon={IconVideo} size={16} />
            <span {...stylex.props(styles.tileName)}>{name || t("media.video")}</span>
            {length && <span {...stylex.props(styles.tileLength)}>{length}</span>}
          </button>
        }
      />
      {open && <VideoViewer client={client} fileId={fileId} name={name} onClose={() => setOpen(false)} />}
    </>
  );
});

function VideoViewer({ client, fileId, name, onClose }: { client: GookoClient; fileId: string; name?: string; onClose: () => void }) {
  const t = useT();
  const connStatus = useClient(client, () => client.status);
  const [error, setError] = useState<string>();
  const [retryNonce, setRetryNonce] = useState(0);
  const backdropRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const caption = name || t("media.video");
  const baseUrl = fileResolver.fileUrl(fileId);
  const url = baseUrl ? (retryNonce > 0 ? `${baseUrl}?r=${retryNonce}` : baseUrl) : undefined;
  useMediaOverlay(true, onClose);

  const prevConnStatusRef = useRef(connStatus);
  useEffect(() => {
    const prev = prevConnStatusRef.current;
    prevConnStatusRef.current = connStatus;
    if (prev !== "connected" && connStatus === "connected" && error) {
      setError(undefined);
      setRetryNonce((n) => n + 1);
    }
  }, [connStatus, error]);

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab") {
        handleFocusTrapTab(e, backdropRef.current);
        return;
      }
      if (e.key !== "Escape" && !isPlatformCloseChord(e)) return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey, true);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [onClose]);

  const download = async () => {
    if (!url) return;
    const filename = name || `${fileId.slice(0, 12)}.mp4`;
    let downloadUrl = url;
    let revoke = false;
    try {
      // Cross-origin `gooko-file://` URLs ignore `<a download>` in Chromium; fetch into a same-origin blob first.
      if (!url.startsWith("blob:") && !url.startsWith("data:")) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        downloadUrl = URL.createObjectURL(await res.blob());
        revoke = true;
      }
      const a = document.createElement("a");
      a.href = downloadUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (revoke) setTimeout(() => URL.revokeObjectURL(downloadUrl), 5_000);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  return createPortal(
    <div
      ref={backdropRef}
      {...stylex.props(lightboxStyles.backdrop)}
      role="dialog"
      aria-modal="true"
      aria-label={caption}
      tabIndex={-1}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div {...stylex.props(lightboxStyles.caption)}>
        <span {...stylex.props(lightboxStyles.captionName)}>{caption}</span>
      </div>
      <Tooltip content={t("common.close")} shortcut="Esc · ⌘W" side="bottom">
        <button ref={closeRef} type="button" {...stylex.props(lightboxStyles.close)} aria-label={t("common.close")} onClick={onClose}>
          <Icon icon={IconCrossMedium} size={16} />
        </button>
      </Tooltip>
      <div
        {...stylex.props(lightboxStyles.stage)}
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        {url && !error ? (
          <video
            src={url}
            controls
            autoPlay
            playsInline
            {...stylex.props(styles.video)}
            onError={() => {
              setError(t("media.unavailable"));
            }}
          />
        ) : (
          <div {...stylex.props(styles.loading)} role="status">
            <span>{error ?? t("media.unavailable")}</span>
          </div>
        )}
      </div>
      {url && !error && (
        <div {...stylex.props(lightboxStyles.dock)}>
          <div {...stylex.props(lightboxStyles.bar)} role="toolbar" aria-label={caption}>
            <Tooltip content={t("media.downloadVideo")} side="top">
              <button type="button" {...stylex.props(lightboxStyles.btn)} onClick={() => void download()} aria-label={t("media.downloadVideo")}>
                <Icon icon={IconArrowDownWall} size={15} />
              </button>
            </Tooltip>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}

const styles = stylex.create({
  play: {
    position: "absolute",
    top: "50%",
    left: "50%",
    transform: "translate(-50%, -50%)",
    display: "grid",
    placeItems: "center",
    width: 38,
    height: 38,
    borderRadius: radii.pill,
    backgroundColor: overlay.button,
    color: overlay.ink,
    pointerEvents: "none",
  },
  length: {
    position: "absolute",
    right: 6,
    bottom: 6,
    paddingBlock: 1,
    paddingInline: 5,
    borderRadius: radii.xs,
    backgroundColor: overlay.scrim,
    fontSize: 11,
    fontVariantNumeric: "tabular-nums",
    color: overlay.ink,
    pointerEvents: "none",
  },
  tile: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    maxWidth: "100%",
    marginBlock: 6,
    paddingBlock: 6,
    paddingInline: 10,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: colors.tray,
    boxShadow: `inset 0 0 0 0.5px ${colors.line}`,
    fontSize: 12,
    color: colors.ink,
  },
  tileName: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontWeight: 500,
  },
  tileLength: {
    flexShrink: 0,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  video: {
    display: "block",
    maxWidth: "90vw",
    maxHeight: "calc(100vh - 160px)",
    borderRadius: radii.sm,
    backgroundColor: overlay.stage,
  },
  loading: {
    display: "inline-flex",
    alignItems: "center",
    gap: 8,
    fontSize: 13,
    fontVariantNumeric: "tabular-nums",
    color: overlay.inkMuted,
  },
});
