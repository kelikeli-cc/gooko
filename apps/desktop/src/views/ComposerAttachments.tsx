// What is attached in the composer: pictures and videos as thumbnails (a click previews one), other files and whatever
// failed as chips under them.

import * as stylex from "@stylexjs/stylex";
import { Spinner } from "@/components/ui/Spinner";
import { IconCrossMedium, IconPlay } from "@/icons/central";
import { uploadPercent } from "../attachments.ts";
import { AttachmentChip } from "../components/AttachmentChip.tsx";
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
  busy: boolean;
  onPreview: (id: string) => void;
  onRetry: (item: DraftAttachment) => void;
  onRemove: (id: string) => void;
}) {
  const t = useT();
  if (items.length === 0) return null;
  // A picture that failed is a chip: it says why in words, which a thumbnail has no room for.
  const isThumb = (item: DraftAttachment) => Boolean(item.isImage || item.isVideo) && item.status !== "error";
  const thumbs = items.filter(isThumb);
  const files = items.filter((item) => !isThumb(item));
  return (
    <div {...stylex.props(composerStyles.files)}>
      {thumbs.length > 0 && (
        <div {...stylex.props(composerStyles.filesRow)}>
          {thumbs.map((item) => {
            const percent = uploadPercent(item.status, item.progress);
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
                        <Icon icon={IconPlay} size={12} />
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
                  {...stylex.props(composerStyles.fileRm)}
                  disabled={busy}
                  aria-label={t("composer.removeAttachment", { name: item.name })}
                  onClick={() => onRemove(item.id)}
                >
                  <Icon icon={IconCrossMedium} size={12} />
                </button>
              </div>
            );
          })}
        </div>
      )}
      {files.length > 0 && (
        <div {...stylex.props(composerStyles.filesRow)}>
          {files.map((item) => (
            <AttachmentChip
              key={item.id}
              name={item.name}
              mediaType={item.uploaded?.mediaType ?? item.file?.type}
              size={item.size}
              status={item.status}
              progress={item.progress}
              error={item.error}
              disabled={busy}
              onRetry={item.file ? () => onRetry(item) : undefined}
              onRemove={() => onRemove(item.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
