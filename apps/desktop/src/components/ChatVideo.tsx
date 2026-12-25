// A video in a message (uploaded or linked via `gooko://files/<id>`): its poster (`?variant=thumb`) with a play mark
// and length; a click opens the player (VideoViewer).

import * as stylex from "@stylexjs/stylex";
import { memo } from "react";
import { IconPlay, IconVideo } from "@/icons/central";
import type { GookoClient } from "../client.ts";
import { showFile } from "../files/previewStore.ts";
import { formatClock } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { colors, overlay, radii } from "../theme/tokens.stylex.ts";
import { ChatImage, type ChatImageSize } from "./ChatImage.tsx";
import { mediaStyles } from "./media.styles.ts";

export interface ChatVideoProps {
  client: GookoClient;
  fileId: string;
  name?: string;
  durationMs?: number;
  width?: number;
  height?: number;
  size?: ChatImageSize;
}

export const ChatVideo = memo(function ChatVideo({ client, fileId, name, durationMs, width, height, size }: ChatVideoProps) {
  const t = useT();
  const label = name ? t("media.playVideoNamed", { name }) : t("media.playVideo");
  const open = () => showFile({ name: name || t("media.video"), fileId, mediaType: "video/mp4" }, { as: "video" });
  const length = durationMs ? formatClock(durationMs) : undefined;
  return (
    <ChatImage
      client={client}
      fileId={fileId}
      alt={name || "video"}
      mimeType="video/mp4"
      width={width}
      height={height}
      size={size}
      onOpen={open}
      openLabel={label}
      overlay={
        <>
          <span {...stylex.props(styles.play, size === "thumb" && styles.playThumb)} aria-hidden="true">
            <Icon icon={IconPlay} />
          </span>
          {length && (
            <span {...stylex.props(mediaStyles.cornerLabel, styles.length)} aria-hidden="true">
              {length}
            </span>
          )}
        </>
      }
      fallback={
        <button type="button" {...stylex.props(styles.tile, size === "thumb" && styles.tileThumb)} onClick={open} aria-label={label}>
          <Icon icon={IconVideo} />
          {size !== "thumb" && <span {...stylex.props(styles.tileName)}>{name || t("media.video")}</span>}
          {length && <span {...stylex.props(styles.tileLength)}>{length}</span>}
        </button>
      }
    />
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
  playThumb: {
    width: 28,
    height: 28,
  },
  length: {
    fontVariantNumeric: "tabular-nums",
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
  tileThumb: {
    height: 72,
    marginBlock: 0,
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
