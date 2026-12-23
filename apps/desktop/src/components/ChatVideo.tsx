// A video in a message (uploaded or linked via `gooko://files/<id>`): its poster (`?variant=thumb`) with a play mark
// and length; a click opens the player (VideoViewer).

import * as stylex from "@stylexjs/stylex";
import { memo, useMemo, useState } from "react";
import { IconPlay, IconVideo } from "@/icons/central";
import type { GookoClient } from "../client.ts";
import type { FileSource } from "../files/fileSource.ts";
import { formatClock } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { colors, overlay, radii } from "../theme/tokens.stylex.ts";
import { ChatImage } from "./ChatImage.tsx";
import { VideoViewer } from "./VideoViewer.tsx";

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
  const source = useMemo<FileSource>(() => ({ name: name || t("media.video"), fileId, mediaType: "video/mp4" }), [name, fileId, t]);
  const length = durationMs ? formatClock(durationMs) : undefined;
  return (
    <>
      <ChatImage
        client={client}
        fileId={fileId}
        alt={name || "video"}
        mimeType="video/mp4"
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
      {open && <VideoViewer client={client} source={source} onClose={() => setOpen(false)} />}
    </>
  );
});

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
});
