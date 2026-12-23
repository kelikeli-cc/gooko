// Staged attachment thumbnails & file chips inside Composer (supports preview lightbox, retry, and remove).

import * as stylex from "@stylexjs/stylex";
import { Spinner } from "@/components/ui/Spinner";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowRotateClockwise, IconCrossMedium, IconPlay } from "@/icons/central";
import type { GookoClient } from "../client.ts";
import { FileMark } from "../components/LinkBrandIcon.tsx";
import type { DraftAttachment } from "../drafts.ts";
import { fileResolver } from "../files/resolver.ts";
import { formatBytes } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { composerStyles } from "./Composer.styles.ts";

export function ComposerAttachments({
  items,
  busy,
  onPreview,
  onRetry,
  onRemove,
}: {
  items: readonly DraftAttachment[];
  client?: GookoClient;
  busy: boolean;
  onPreview: (id: string) => void;
  onRetry: (item: DraftAttachment) => void;
  onRemove: (id: string) => void;
}) {
  const t = useT();
  if (items.length === 0) return null;
  return (
    <div {...stylex.props(composerStyles.files)}>
      {items.map((item) => {
        const isThumb = Boolean(item.isImage || item.isVideo);
        const percent = item.status === "uploading" && item.progress !== undefined && item.progress < 1 ? Math.round(item.progress * 100) : undefined;
        const remoteThumbUrl = item.uploaded ? fileResolver.thumbUrl(item.uploaded.id) : undefined;
        const imgSrc = item.previewUrl ?? (item.status === "ready" ? remoteThumbUrl : undefined);
        return (
          <div
            key={item.id}
            {...stylex.props(
              isThumb ? composerStyles.thumb : composerStyles.fileChip,
              item.status === "error" && (isThumb ? composerStyles.thumbError : composerStyles.fileChipError),
            )}
            data-status={item.status}
            title={item.error || item.name}
          >
            {item.isVideo ? (
              <>
                {item.previewUrl ? (
                  <video
                    src={`${item.previewUrl}#t=0.5`}
                    muted
                    preload="metadata"
                    playsInline
                    {...stylex.props(composerStyles.thumbImg, item.status === "uploading" && composerStyles.thumbImgUploading)}
                  />
                ) : remoteThumbUrl ? (
                  <img src={remoteThumbUrl} alt={item.name} {...stylex.props(composerStyles.thumbImg)} />
                ) : (
                  <span {...stylex.props(composerStyles.thumbLoading)} />
                )}
                {item.status !== "uploading" && (
                  <span {...stylex.props(composerStyles.thumbPlay)} aria-hidden="true">
                    <Icon icon={IconPlay} size={10} />
                  </span>
                )}
              </>
            ) : isThumb ? (
              imgSrc ? (
                item.status === "ready" ? (
                  <button type="button" {...stylex.props(composerStyles.thumbPreviewBtn)} aria-label={item.name} onClick={() => onPreview(item.id)}>
                    <img src={imgSrc} alt={item.name} {...stylex.props(composerStyles.thumbImg)} />
                  </button>
                ) : (
                  <img
                    src={imgSrc}
                    alt={item.name}
                    {...stylex.props(composerStyles.thumbImg, item.status === "uploading" && composerStyles.thumbImgUploading)}
                  />
                )
              ) : (
                <span {...stylex.props(composerStyles.thumbLoading)}>
                  <Spinner size={12} />
                </span>
              )
            ) : (
              <>
                <FileMark name={item.name} mediaType={item.uploaded?.mediaType} size={14} />
                <span {...stylex.props(composerStyles.fileName)}>{item.name}</span>
                <span {...stylex.props(composerStyles.fileSize)}>{formatBytes(item.size)}</span>
                {item.status === "error" && item.file && (
                  <Tooltip content={t("settings.retry")} side="top">
                    <button type="button" {...stylex.props(composerStyles.retryInline)} aria-label={t("settings.retry")} onClick={() => onRetry(item)}>
                      <Icon icon={IconArrowRotateClockwise} size={11} />
                    </button>
                  </Tooltip>
                )}
              </>
            )}
            {item.status === "uploading" && (
              <span
                {...stylex.props(isThumb ? composerStyles.fileSpinThumb : composerStyles.fileSpinChip, percent !== undefined && composerStyles.filePercent)}
              >
                {percent !== undefined ? `${percent}%` : <Spinner size={12} />}
              </span>
            )}
            {isThumb && item.status === "error" && item.file && (
              <Tooltip content={t("settings.retry")} side="top">
                <button type="button" {...stylex.props(composerStyles.retryOverlay)} aria-label={t("settings.retry")} onClick={() => onRetry(item)}>
                  <Icon icon={IconArrowRotateClockwise} size={14} />
                </button>
              </Tooltip>
            )}
            <button
              type="button"
              {...stylex.props(composerStyles.fileRm, isThumb ? composerStyles.fileRmThumb : composerStyles.fileRmChip)}
              disabled={busy}
              aria-label={t("composer.removeAttachment", { name: item.name })}
              onClick={() => onRemove(item.id)}
            >
              <Icon icon={IconCrossMedium} size={11} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
