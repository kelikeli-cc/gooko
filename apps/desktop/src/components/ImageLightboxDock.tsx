// Bottom dock for ImageLightbox: optional gallery thumbnail filmstrip and action toolbar.
import * as stylex from "@stylexjs/stylex";
import type { RefObject } from "react";
import { DropdownMenu } from "@/components/ui/Menu";
import { Tooltip } from "@/components/ui/Tooltip";
import {
  IconArrowDownWall,
  IconCheckmark1,
  IconChevronLeftMedium,
  IconChevronRightMedium,
  IconDotGrid1x3Horizontal,
  IconSquareBehindSquare1,
} from "@/icons/central";
import type { FileMenuItem } from "../files/useFileActions.tsx";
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
  readonly copying: boolean;
  /** What else can be done with the picture; copying and downloading have buttons of their own. */
  readonly menuItems: () => FileMenuItem[];
  readonly stripRef: RefObject<HTMLDivElement | null>;
  readonly activeThumbRef: RefObject<HTMLButtonElement | null>;
  readonly onMaskChange: (mask: string) => void;
  readonly onSelectIndex: (index: number) => void;
  readonly onToggleActual: () => void;
  /** The image was just copied from the dock's button. */
  readonly copied: boolean;
  readonly onCopy: () => void;
  readonly onDownload: () => void;
  readonly onMenuOpenChange: (open: boolean) => void;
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
  copying,
  menuItems,
  stripRef,
  activeThumbRef,
  onMaskChange,
  onSelectIndex,
  onToggleActual,
  copied,
  onCopy,
  onDownload,
  onMenuOpenChange,
}: ImageLightboxDockProps) {
  const t = useT();
  const more = menuItems().filter((item) => item.kind !== "copyImage" && item.kind !== "download");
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
        <Tooltip content={scale === 1 ? t("media.actualSize") : t("media.fitWindow")} shortcut={scale === 1 ? "1" : "0"} side="top">
          <button type="button" {...stylex.props(styles.pct)} onClick={onToggleActual} aria-label={scale === 1 ? t("media.actualSize") : t("media.fitWindow")}>
            {zoomText}
          </button>
        </Tooltip>

        <span {...stylex.props(styles.sep)} aria-hidden="true" />

        <Tooltip content={t("media.copyImage")} shortcut="⌘C" side="top">
          <button type="button" {...stylex.props(styles.btn)} disabled={copying} onClick={onCopy} aria-label={t("media.copyImage")}>
            <Icon icon={copied ? IconCheckmark1 : IconSquareBehindSquare1} size={15} />
          </button>
        </Tooltip>
        <Tooltip content={t("media.download")} side="top">
          <button type="button" {...stylex.props(styles.btn)} onClick={onDownload} aria-label={t("media.download")}>
            <Icon icon={IconArrowDownWall} size={15} />
          </button>
        </Tooltip>
        {more.length > 0 && (
          <DropdownMenu
            align="end"
            side="top"
            aria-label={t("session.more")}
            items={more}
            onOpenChange={onMenuOpenChange}
            trigger={({ triggerProps }) => (
              <button {...triggerProps} type="button" {...stylex.props(styles.btn)} title={t("session.more")} aria-label={t("session.more")}>
                <Icon icon={IconDotGrid1x3Horizontal} size={15} />
              </button>
            )}
          />
        )}
      </div>
    </div>
  );
}

/** The arrows at the window's sides. */
export function ImageLightboxNav({ canPrev, canNext, onStep }: { canPrev: boolean; canNext: boolean; onStep: (delta: -1 | 1) => void }) {
  const t = useT();
  return (
    <>
      <Tooltip content={t("media.prevImage")} shortcut="←" side="right" disabled={!canPrev}>
        <button type="button" {...stylex.props(styles.navBtn, styles.navPrev)} disabled={!canPrev} aria-label={t("media.prevImage")} onClick={() => onStep(-1)}>
          <Icon icon={IconChevronLeftMedium} size={18} />
        </button>
      </Tooltip>
      <Tooltip content={t("media.nextImage")} shortcut="→" side="left" disabled={!canNext}>
        <button type="button" {...stylex.props(styles.navBtn, styles.navNext)} disabled={!canNext} aria-label={t("media.nextImage")} onClick={() => onStep(1)}>
          <Icon icon={IconChevronRightMedium} size={18} />
        </button>
      </Tooltip>
    </>
  );
}
