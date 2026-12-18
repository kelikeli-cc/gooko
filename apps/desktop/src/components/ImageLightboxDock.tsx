// Bottom dock for ImageLightbox: optional gallery thumbnail filmstrip and action toolbar; the image's right-click menu.
import * as stylex from "@stylexjs/stylex";
import type { ReactElement, RefObject } from "react";
import { ContextMenu } from "@/components/ui/Menu";
import { Tooltip } from "@/components/ui/Tooltip";
import {
  IconArrowDownWall,
  IconCheckmark1,
  IconFolderOpen,
  IconMinusMedium,
  IconPlusMedium,
  IconSquareArrowTopRight,
  IconSquareBehindSquare1,
} from "@/icons/central";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { lightboxStyles as styles } from "./ImageLightbox.styles.ts";
import type { LightboxImage } from "./ImageLightbox.tsx";
import { stripMask } from "./imageLightboxMotion.ts";

export interface ImageLightboxDockProps {
  readonly items: readonly LightboxImage[];
  readonly activeIndex: number;
  readonly hasGallery: boolean;
  readonly chromeReady: boolean;
  readonly caption: string;
  readonly scale: number;
  readonly zoomText: string;
  readonly mask: string;
  readonly busy: "copy" | "open" | null;
  readonly isLocal: boolean;
  readonly hostPath?: string;
  readonly stripRef: RefObject<HTMLDivElement | null>;
  readonly activeThumbRef: RefObject<HTMLButtonElement | null>;
  readonly onMaskChange: (mask: string) => void;
  readonly onSelectIndex: (index: number) => void;
  readonly onZoomOut: () => void;
  readonly onZoomIn: () => void;
  readonly canZoomOut: boolean;
  readonly canZoomIn: boolean;
  readonly onToggleActual: () => void;
  /** The image was just copied from the dock's button. */
  readonly copied: boolean;
  readonly onCopy: () => void;
  readonly onDownload: () => void;
  readonly onRevealInFinder: () => void;
  readonly onOpenInApp: () => void;
}

export function ImageLightboxDock({
  items,
  activeIndex,
  hasGallery,
  chromeReady,
  caption,
  scale,
  zoomText,
  mask,
  busy,
  isLocal,
  hostPath,
  stripRef,
  activeThumbRef,
  onMaskChange,
  onSelectIndex,
  onZoomOut,
  onZoomIn,
  canZoomOut,
  canZoomIn,
  onToggleActual,
  copied,
  onCopy,
  onDownload,
  onRevealInFinder,
  onOpenInApp,
}: ImageLightboxDockProps) {
  const t = useT();
  return (
    <div {...stylex.props(styles.dock)}>
      {hasGallery && (
        <div
          ref={stripRef}
          {...stylex.props(styles.strip)}
          style={{ maskImage: mask, WebkitMaskImage: mask }}
          onScroll={(e) => onMaskChange(stripMask(e.currentTarget))}
          data-lightbox-strip=""
          role="listbox"
          aria-label={caption}
        >
          {items.map((item, idx) => {
            const selected = idx === activeIndex;
            return (
              <button
                key={item.id}
                ref={selected ? activeThumbRef : undefined}
                type="button"
                role="option"
                aria-selected={selected}
                aria-label={item.alt || item.name}
                {...stylex.props(styles.thumb, selected && styles.thumbActive)}
                onClick={() => onSelectIndex(idx)}
              >
                <img
                  src={chromeReady ? (item.thumbUrl ?? item.url) : undefined}
                  alt=""
                  width={44}
                  height={36}
                  draggable={false}
                  loading="lazy"
                  decoding="async"
                  fetchPriority="low"
                  {...stylex.props(styles.thumbImg)}
                />
              </button>
            );
          })}
        </div>
      )}

      <div {...stylex.props(styles.bar)} role="toolbar" aria-label={caption}>
        <Tooltip content={t("media.zoomOut")} shortcut="-" side="top" disabled={!canZoomOut}>
          <button type="button" {...stylex.props(styles.btn)} disabled={!canZoomOut} onClick={onZoomOut} aria-label={t("media.zoomOut")}>
            <Icon icon={IconMinusMedium} size={14} />
          </button>
        </Tooltip>
        <Tooltip content={scale === 1 ? t("media.actualSize") : t("media.fitWindow")} shortcut={scale === 1 ? "1" : "0"} side="top">
          <button type="button" {...stylex.props(styles.pct)} onClick={onToggleActual} aria-label={scale === 1 ? t("media.actualSize") : t("media.fitWindow")}>
            {zoomText}
          </button>
        </Tooltip>
        <Tooltip content={t("media.zoomIn")} shortcut="+" side="top" disabled={!canZoomIn}>
          <button type="button" {...stylex.props(styles.btn)} disabled={!canZoomIn} onClick={onZoomIn} aria-label={t("media.zoomIn")}>
            <Icon icon={IconPlusMedium} size={14} />
          </button>
        </Tooltip>

        <span {...stylex.props(styles.sep)} aria-hidden="true" />

        <Tooltip content={t("media.copyImage")} shortcut="⌘C" side="top">
          <button type="button" {...stylex.props(styles.btn)} disabled={busy !== null} onClick={onCopy} aria-label={t("media.copyImage")}>
            <Icon icon={copied ? IconCheckmark1 : IconSquareBehindSquare1} size={15} />
          </button>
        </Tooltip>
        <Tooltip content={t("media.download")} side="top">
          <button type="button" {...stylex.props(styles.btn)} onClick={onDownload} aria-label={t("media.download")}>
            <Icon icon={IconArrowDownWall} size={15} />
          </button>
        </Tooltip>
        {isLocal && hostPath && (
          <Tooltip content={t("media.revealInFinder")} side="top">
            <button type="button" {...stylex.props(styles.btn)} onClick={onRevealInFinder} aria-label={t("media.revealInFinder")}>
              <Icon icon={IconFolderOpen} size={15} />
            </button>
          </Tooltip>
        )}
        <Tooltip content={t("media.openInApp")} side="top">
          <button type="button" {...stylex.props(styles.btn)} disabled={busy !== null} onClick={onOpenInApp} aria-label={t("media.openInApp")}>
            <Icon icon={IconSquareArrowTopRight} size={15} />
          </button>
        </Tooltip>
      </div>
    </div>
  );
}

/** The right-click menu on the open image: the toolbar's copy */
export function ImageCopyMenu({ caption, onCopy, children }: { caption: string; onCopy: () => void; children: ReactElement }) {
  const t = useT();
  return (
    <ContextMenu aria-label={caption} items={[{ label: t("media.copyImage"), icon: IconSquareBehindSquare1, shortcut: "⌘C", onSelect: onCopy }]}>
      {children}
    </ContextMenu>
  );
}
