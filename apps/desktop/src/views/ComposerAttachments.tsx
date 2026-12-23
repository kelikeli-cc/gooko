// What is attached in the composer: pictures and videos as thumbnails (a click previews one), other files and whatever
// failed as cards.

import * as stylex from "@stylexjs/stylex";
import { Spinner } from "@/components/ui/Spinner";
import { IconCrossMedium, IconPlay } from "@/icons/central";
import type { GookoClient } from "../client.ts";
import { FileCard } from "../components/FileCard.tsx";
import type { DraftAttachment } from "../drafts.ts";
import { fileResolver } from "../files/resolver.ts";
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
        // A failed one says why in words, which a thumbnail has no room for.
        if (!isThumb || item.status === "error") {
          return (
            <FileCard
              key={item.id}
              name={item.name}
              size={item.size}
              status={item.status}
              progress={item.progress}
              error={item.error}
              previewUrl={item.isImage ? item.previewUrl : undefined}
              disabled={busy}
              onRetry={item.file ? () => onRetry(item) : undefined}
              onRemove={() => onRemove(item.id)}
            />
          );
        }
        const percent = item.status === "uploading" && item.progress !== undefined && item.progress < 1 ? Math.round(item.progress * 100) : undefined;
        const remoteThumbUrl = item.uploaded ? fileResolver.thumbUrl(item.uploaded.id) : undefined;
        const imgSrc = item.previewUrl ?? (item.status === "ready" ? remoteThumbUrl : undefined);
        return (
          <div key={item.id} {...stylex.props(composerStyles.thumb)} data-status={item.status} title={item.name}>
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
            ) : imgSrc ? (
              item.status === "ready" ? (
                <button type="button" {...stylex.props(composerStyles.thumbPreviewBtn)} aria-label={item.name} onClick={() => onPreview(item.id)}>
                  <img src={imgSrc} alt={item.name} {...stylex.props(composerStyles.thumbImg)} />
                </button>
              ) : (
                <img src={imgSrc} alt={item.name} {...stylex.props(composerStyles.thumbImg, composerStyles.thumbImgUploading)} />
              )
            ) : (
              <span {...stylex.props(composerStyles.thumbLoading)}>
                <Spinner size={12} />
              </span>
            )}
            {item.status === "uploading" && (
              <span {...stylex.props(composerStyles.fileSpinThumb, percent !== undefined && composerStyles.filePercent)}>
                {percent !== undefined ? `${percent}%` : <Spinner size={12} />}
              </span>
            )}
            <button
              type="button"
              {...stylex.props(composerStyles.fileRm, composerStyles.fileRmThumb)}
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
