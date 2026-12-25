// The pictures and videos a closed result card's report shows, small and on one row. A click opens one in its viewer;
// what does not fit is counted on the last, which opens the report.

import * as stylex from "@stylexjs/stylex";
import { useMemo } from "react";
import { Fold } from "@/components/ui/Fold";
import { IconImages } from "@/icons/central";
import { colors, overlay, radii } from "@/theme/tokens.stylex";
import type { FileObject, RunResultCard } from "../../../../../src/protocol.ts";
import { isRenderableInlineImageMime, isVideoMime } from "../../../../../src/shared/media-type.ts";
import type { GookoClient } from "../../client.ts";
import { ChatImage } from "../../components/ChatImage.tsx";
import { ChatVideo } from "../../components/ChatVideo.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";

/** Five of the widest fit the chat column; in a narrower one they shrink. */
const MAX = 5;

export function ReportPictures({ client, card, hidden, onShowAll }: { client: GookoClient; card: RunResultCard; hidden: boolean; onShowAll: () => void }) {
  const t = useT();
  const files = useMemo(
    () =>
      [...new Set(card.embeddedFileIds)]
        .map((id) => card.files?.[id])
        .filter((file): file is FileObject => file !== undefined && (isRenderableInlineImageMime(file.mediaType) || isVideoMime(file.mediaType))),
    [card.embeddedFileIds, card.files],
  );
  if (files.length === 0) return null;
  const more = files.length - MAX;
  return (
    <Fold open={!hidden}>
      <div {...stylex.props(styles.row)}>
        {files.slice(0, MAX).map((file, index) => {
          if (more > 0 && index === MAX - 1) {
            const label = t("media.showMoreImages", { count: more });
            const count = (
              <span {...stylex.props(styles.more)} aria-hidden="true">
                +{more}
              </span>
            );
            return (
              <ChatImage
                key={file.id}
                client={client}
                file={file}
                size="thumb"
                onOpen={onShowAll}
                opensBelow
                openLabel={label}
                overlay={count}
                fallback={
                  <button type="button" {...stylex.props(styles.missing)} aria-expanded={false} onClick={onShowAll} aria-label={label}>
                    {count}
                  </button>
                }
              />
            );
          }
          if (isVideoMime(file.mediaType)) {
            return (
              <ChatVideo
                key={file.id}
                client={client}
                fileId={file.id}
                name={file.name}
                durationMs={file.durationMs}
                width={file.width}
                height={file.height}
                size="thumb"
              />
            );
          }
          return (
            <ChatImage
              key={file.id}
              client={client}
              file={file}
              alt={file.name}
              size="thumb"
              fallback={
                <button type="button" {...stylex.props(styles.missing)} aria-expanded={false} onClick={onShowAll} aria-label={file.name}>
                  <Icon icon={IconImages} />
                </button>
              }
            />
          );
        })}
      </div>
    </Fold>
  );
}

const styles = stylex.create({
  row: {
    display: "flex",
    gap: 6,
    height: 86,
    paddingTop: 6,
    paddingBottom: 8,
  },
  more: {
    position: "absolute",
    inset: 0,
    display: "grid",
    placeItems: "center",
    // Over a picture: the same in both themes, like the video's play mark.
    backgroundColor: overlay.scrim,
    color: overlay.ink,
    fontSize: 14,
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
    pointerEvents: "none",
  },
  missing: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    width: 96,
    height: 72,
    minWidth: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.xs,
    overflow: "hidden",
    backgroundColor: colors.tray,
    color: colors.muted,
  },
});
