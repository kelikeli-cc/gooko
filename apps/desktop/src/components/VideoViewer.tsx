// The dark full-window video player: plays over `gooko-file://` with range requests, so a long video starts at once.
// Where Chromium has no decoder for it, the player says so and the other apps are one click away.
import * as stylex from "@stylexjs/stylex";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ContextMenu } from "@/components/ui/Menu";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowDownWall, IconCrossMedium, IconFolderOpen, IconSquareArrowTopRight } from "@/icons/central";
import { type GookoClient, useClient } from "../client.ts";
import { type FileSource, sourceUrls } from "../files/fileSource.ts";
import { useFileActions } from "../files/useFileActions.tsx";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { overlay, radii } from "../theme/tokens.stylex.ts";
import { handleFocusTrapTab } from "./focusTrap.ts";
import { lightboxStyles } from "./ImageLightbox.styles.ts";
import { isPlatformCloseChord, useMediaOverlay } from "./mediaOverlay.ts";

export function VideoViewer({ client, source, onClose }: { client: GookoClient; source: FileSource; onClose: () => void }) {
  const t = useT();
  const connStatus = useClient(client, () => client.status);
  const actions = useFileActions(client, source);
  const urls = useMemo(() => sourceUrls(source), [source]);
  /** Which address is tried: the live file, then the kept copy; past the last one none played. */
  const [at, setAt] = useState(0);
  const [retryNonce, setRetryNonce] = useState(0);
  const backdropRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const caption = source.name;
  const address = urls[at];
  const url = address && retryNonce > 0 ? `${address}${address.includes("?") ? "&" : "?"}r=${retryNonce}` : address;
  useMediaOverlay(true, onClose);

  const prevConnStatusRef = useRef(connStatus);
  useEffect(() => {
    const prev = prevConnStatusRef.current;
    prevConnStatusRef.current = connStatus;
    if (prev !== "connected" && connStatus === "connected" && !address) {
      setAt(0);
      setRetryNonce((n) => n + 1);
    }
  }, [connStatus, address]);

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest("[data-menu]")) return; // the right-click menu has the keys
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

  const buttons = [
    { icon: IconArrowDownWall, label: t("media.downloadVideo"), action: "download" as const, on: true },
    { icon: IconFolderOpen, label: t("media.revealInFinder"), action: "reveal" as const, on: actions.canReveal },
    { icon: IconSquareArrowTopRight, label: t("media.openInApp"), action: "openDefault" as const, on: actions.canOpenByDefault },
  ].filter((button) => button.on);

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
        {url ? (
          <ContextMenu aria-label={caption} items={actions.items} onOpenChange={actions.onMenuOpenChange}>
            <video key={url} src={url} controls autoPlay playsInline {...stylex.props(styles.video)} onError={() => setAt((n) => n + 1)} />
          </ContextMenu>
        ) : (
          <div {...stylex.props(styles.failed)} role="status">
            {t("media.playFailed")}
          </div>
        )}
      </div>
      <div {...stylex.props(lightboxStyles.dock)}>
        <div {...stylex.props(lightboxStyles.bar)} role="toolbar" aria-label={caption}>
          {buttons.map(({ icon, label, action }) => (
            <Tooltip key={action} content={label} side="top">
              <button type="button" {...stylex.props(lightboxStyles.btn)} onClick={() => void actions.run(action)} aria-label={label}>
                <Icon icon={icon} size={15} />
              </button>
            </Tooltip>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}

const styles = stylex.create({
  video: {
    display: "block",
    maxWidth: "90vw",
    maxHeight: "calc(100vh - 160px)",
    borderRadius: radii.sm,
    backgroundColor: overlay.stage,
  },
  failed: {
    fontSize: 13,
    color: overlay.inkMuted,
  },
});
